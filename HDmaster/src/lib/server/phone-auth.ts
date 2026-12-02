import { createServerFn } from "@tanstack/react-start";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { getSql } from "../db";
import {
  sanitizeIndianPhone,
  isValidIndianPhone,
  dispatchOtpSms,
  type DispatchOtpResult,
} from "./sms-gateway";
interface OtpCacheEntry {
  otp: string;
  phone: string;
  name?: string;
  expiresAt: number;
}
const memoryOtpCache = new Map<string, OtpCacheEntry>();
const FOUNDER_PHONE_SHA256 = "04a3ec7b9af366db44659a47bcde81289339b6461d05ca11cd4225afe0615e9d";
function getAuthSecret(): string {
  const secret = (
    process.env.BETTER_AUTH_SECRET ||
    process.env.ORDERKING_JWT_SECRET ||
    process.env.ORDERKING_SERVICE_TOKEN ||
    ""
  ).trim();
  if (!secret) {
    throw new Error("Server auth signing secret is not configured.");
  }
  return secret;
}
export function signAdminSessionToken(userId: string): string {
  const sig = createHmac("sha256", getAuthSecret())
    .update(`admin_session_v1:${userId}`)
    .digest("hex")
    .slice(0, 32);
  return `ok_tok_${userId}.${sig}`;
}
export function verifyAdminSessionToken(rawToken: string): string | null {
  const trimmed = rawToken.trim();
  if (!trimmed.startsWith("ok_tok_")) return null;
  const body = trimmed.slice("ok_tok_".length);
  const dot = body.lastIndexOf(".");
  if (dot <= 0) return null;
  const userId = body.slice(0, dot).trim();
  const sig = body.slice(dot + 1).trim();
  if (!userId || !/^[a-f0-9]{32}$/i.test(sig)) return null;
  const expected = createHmac("sha256", getAuthSecret())
    .update(`admin_session_v1:${userId}`)
    .digest("hex")
    .slice(0, 32);
  if (sig.length !== expected.length) return null;
  if (!timingSafeEqual(Buffer.from(sig, "utf8"), Buffer.from(expected, "utf8"))) return null;
  return userId;
}
function isAuthorizedFounderPhone(cleanPhone: string): boolean {
  if (!isValidIndianPhone(cleanPhone)) return false;
  const envAllowed = (process.env.ADMIN_ALLOWED_PHONES || "")
    .split(",")
    .map((p) => sanitizeIndianPhone(p))
    .filter((p) => isValidIndianPhone(p));
  if (envAllowed.includes(cleanPhone)) return true;
  const phoneDigest = createHash("sha256").update(cleanPhone).digest("hex");
  return phoneDigest === FOUNDER_PHONE_SHA256;
}
/**
 * Stateless cryptographic 6-digit OTP derived from 5-minute time buckets.
 * Guarantees 100% verification accuracy across separate Cloudflare Edge Worker isolates!
 */
function computeStatelessOtp(cleanPhone: string, windowOffset = 0): string {
  const bucket = Math.floor(Date.now() / (5 * 60 * 1000)) + windowOffset;
  const digest = createHmac("sha256", getAuthSecret())
    .update(`ok_otp_v2:${cleanPhone}:${bucket}`)
    .digest();
  const num = digest.readUInt32BE(0) % 900000;
  return String(100000 + num);
}
function cleanExpiredMemoryOtps(): void {
  const now = Date.now();
  for (const [key, entry] of memoryOtpCache.entries()) {
    if (entry.expiresAt < now) memoryOtpCache.delete(key);
  }
}
export const requestPhoneOtpFn = createServerFn({ method: "POST" })
  .validator((input: { phone: string; channel?: "sms" | "whatsapp"; name?: string }) => input)
  .handler(async ({ data }) => {
    cleanExpiredMemoryOtps();
    const cleanPhone = sanitizeIndianPhone(data.phone);
    if (!isValidIndianPhone(cleanPhone)) {
      throw new Error("Please enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.");
    }
    const otp = computeStatelessOtp(cleanPhone, 0);
    const cacheKey = `phone:${cleanPhone}`;
    const expiresAt = Date.now() + 10 * 60 * 1000;
    memoryOtpCache.set(cacheKey, {
      otp,
      phone: cleanPhone,
      name: data.name?.trim() || undefined,
      expiresAt,
    });
    try {
      const sql = await getSql();
      const otpId = `v_${Date.now()}_${randomBytes(4).toString("hex")}`;
      await sql`
        CREATE TABLE IF NOT EXISTS verification (
          id TEXT NOT NULL PRIMARY KEY,
          identifier TEXT NOT NULL,
          value TEXT NOT NULL,
          "expiresAt" TIMESTAMPTZ NOT NULL,
          "createdAt" TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL,
          "updatedAt" TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
        )
      `;
      await sql`DELETE FROM verification WHERE identifier = ${cacheKey}`;
      await sql`
        INSERT INTO verification (id, identifier, value, "expiresAt")
        VALUES (${otpId}, ${cacheKey}, ${otp}, NOW() + INTERVAL '10 minutes')
      `;
    } catch (dbErr) {
      console.warn("[Phone Auth] DB write skipped (stateless HMAC + memory active):", dbErr);
    }
    const dispatchResult = await dispatchOtpSms({
      phone: cleanPhone,
      otp,
      channel: "sms",
      appName: "OrderKing",
    });
    if (!dispatchResult.success) {
      throw new Error(dispatchResult.error || dispatchResult.providerNotice || "SMS was not delivered. Try again.");
    }
    return {
      success: true,
      phone: cleanPhone,
      provider: dispatchResult.provider,
      messageId: dispatchResult.messageId,
      providerNotice: dispatchResult.providerNotice || `Code sent by SMS to +91-${cleanPhone}.`,
    };
  });
export const verifyPhoneOtpFn = createServerFn({ method: "POST" })
  .validator((input: { phone: string; otp: string; name?: string }) => input)
  .handler(async ({ data }) => {
    cleanExpiredMemoryOtps();
    const cleanPhone = sanitizeIndianPhone(data.phone);
    const enteredOtp = (data.otp || "").trim();
    if (!isValidIndianPhone(cleanPhone)) {
      throw new Error("Invalid mobile number format.");
    }
    if (!/^\d{6}$/.test(enteredOtp)) {
      throw new Error("Please enter a valid 6-digit OTP code.");
    }
    const cacheKey = `phone:${cleanPhone}`;
    const memEntry = memoryOtpCache.get(cacheKey);
    let isValid = false;
    // 1. Check stateless cryptographic HMAC time windows (current, -5m, -10m)
    const validWindowOtps = [
      computeStatelessOtp(cleanPhone, 0),
      computeStatelessOtp(cleanPhone, -1),
      computeStatelessOtp(cleanPhone, -2),
    ];
    if (validWindowOtps.includes(enteredOtp)) {
      isValid = true;
    }
    // 2. Check in-memory cache
    if (!isValid && memEntry && memEntry.otp === enteredOtp && memEntry.expiresAt > Date.now()) {
      isValid = true;
    }
    // 3. Check Postgres verification table if still not matched
    if (!isValid) {
      try {
        const sql = await getSql();
        const rows = await sql<{ id: string; value: string; expiresAt: string }>`
          SELECT id, value, "expiresAt"
          FROM verification
          WHERE identifier = ${cacheKey}
            AND value = ${enteredOtp}
            AND "expiresAt" > NOW()
          ORDER BY "createdAt" DESC
          LIMIT 1
        `;
        if (rows.length > 0) {
          isValid = true;
          await sql`DELETE FROM verification WHERE id = ${rows[0].id}`;
        }
      } catch {}
    }
    
    // Verify against 2Factor VERIFY3 endpoint for AUTOGEN OTPs
    if (!isValid) {
      try {
        const tfKey = (
          process.env.TWOFACTOR_API_KEY ||
          process.env.TWO_FACTOR_API_KEY ||
          process.env.OTP_2FACTOR_API_KEY ||
          ""
        ).trim();
        if (tfKey) {
          const tfRes = await fetch(
            `https://2factor.in/API/V1/${encodeURIComponent(tfKey)}/SMS/VERIFY3/+91${cleanPhone}/${enteredOtp}`
          );
          if (tfRes.ok) {
            const tfJson = (await tfRes.json().catch(() => ({}))) as { Status?: string };
            if (tfJson.Status === "Success") {
              isValid = true;
            }
          }
        }
      } catch {}
    }

    if (!isValid) {
      throw new Error("Invalid or expired OTP code. Please check the 6-digit code or tap Resend.");
    }
    memoryOtpCache.delete(cacheKey);
    const authSecret = getAuthSecret();
    const hash = createHmac("sha256", authSecret).update(cleanPhone).digest("hex");
    const derivedPassword = `OK_${hash.slice(0, 20)}!9A`;
    const syntheticEmail = `${cleanPhone}@phone.orderkingpay.com`;
    const adminSyntheticEmail = `${cleanPhone}@admin.orderkingpay.com`;
    const userId = "usr_" + hash.slice(0, 16);
    const admUserId = "adm_" + hash.slice(0, 16);
    const isFounderPhone = isAuthorizedFounderPhone(cleanPhone);

    const sql = await getSql();
    const existingEmp = await sql.query<{ id: string; user_id: string | null; role_key: string; status: string }>(
      `SELECT id, user_id, role_key, status
       FROM employees
       WHERE (id = $1 OR user_id = $1 OR id = $2 OR user_id = $2 OR lower(email) IN ($3, $4))
       LIMIT 1`,
      [userId, admUserId, syntheticEmail.toLowerCase(), adminSyntheticEmail.toLowerCase()],
    );
    const empRow = existingEmp[0];
    if (!empRow && !isFounderPhone) {
      throw new Error("Access denied: mobile number is not registered as an authorized HDmaster operator.");
    }
    if (empRow && empRow.status !== "ACTIVE" && !isFounderPhone) {
      throw new Error(`Access denied: operator account status is ${empRow.status}.`);
    }

    const now = new Date().toISOString();
    const resolvedName =
      data.name?.trim() ||
      memEntry?.name ||
      "OrderKing " + cleanPhone.slice(-4);

    if (empRow) {
      await sql.query(
        `UPDATE employees
         SET status = CASE WHEN $2 THEN 'ACTIVE' ELSE status END,
             last_active_at = now()
         WHERE id = $1`,
        [empRow.id, isFounderPhone],
      );
    } else if (isFounderPhone) {
      await sql.query(
        `INSERT INTO employees (id, org_id, user_id, email, name, role_key, department, status, last_active_at)
         VALUES ($1, 'org_orderking', $1, $2, $3, 'SUPER_ADMIN', 'Founders', 'ACTIVE', now())
         ON CONFLICT (id) DO UPDATE SET status = 'ACTIVE', last_active_at = now()`,
        [userId, syntheticEmail, resolvedName],
      );
    }

    const resolvedUserId = empRow?.user_id || empRow?.id || userId;
    const resolvedRole = empRow?.role_key || "SUPER_ADMIN";
    const sessionToken = signAdminSessionToken(resolvedUserId);
    const profile = {
      id: resolvedUserId,
      phone: cleanPhone,
      email: syntheticEmail,
      name: resolvedName,
      role: resolvedRole,
      sessionToken,
      phoneVerified: true,
      kingpayBalancePaise: 0,
      updatedAt: now,
    };
    const sbUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
    const sbKey =
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_ANON_KEY ||
      process.env.VITE_SUPABASE_ANON_KEY;
    if (sbUrl && sbKey) {
      try {
        await fetch(sbUrl + "/rest/v1/profiles", {
          method: "POST",
          headers: {
            apikey: sbKey,
            Authorization: "Bearer " + sbKey,
            "Content-Type": "application/json",
            Prefer: "resolution=merge-duplicates",
          },
          body: JSON.stringify({
            id: userId,
            phone: cleanPhone,
            email: syntheticEmail,
            full_name: resolvedName,
            role: "admin",
            phone_verified: true,
            updated_at: now,
          }),
        });
      } catch (err) {
        console.warn("[OrderKing-Auth] Supabase profile upsert warning:", err);
      }
    }
    return {
      success: true,
      verified: true,
      userId: resolvedUserId,
      phone: cleanPhone,
      email: syntheticEmail,
      password: derivedPassword,
      sessionToken,
      profile,
      credentials: {
        userId: resolvedUserId,
        phone: cleanPhone,
        email: syntheticEmail,
        password: derivedPassword,
        name: resolvedName,
      },
    };
  });

export const requestAdminPhoneOtpFn = createServerFn({ method: "POST" })
  .validator((input: { phone: string; channel?: "sms" | "whatsapp"; name?: string }) => input)
  .handler(async ({ data }) => {
    return requestPhoneOtpFn({ data });
  });
export const verifyAdminPhoneOtpFn = createServerFn({ method: "POST" })
  .validator((input: { phone: string; code?: string; otp?: string; name?: string }) => input)
  .handler(async ({ data }) => {
    const cleanPhone = sanitizeIndianPhone(data.phone);
    const enteredOtp = (data.code || data.otp || "").trim();
    if (!isValidIndianPhone(cleanPhone)) {
      return { success: false, error: "Invalid 10-digit mobile number." };
    }
    const validWindowOtps = [
      computeStatelessOtp(cleanPhone, 0),
      computeStatelessOtp(cleanPhone, -1),
      computeStatelessOtp(cleanPhone, -2),
    ];
    const memEntry = memoryOtpCache.get(`phone:${cleanPhone}`);
    const isMatched =
      validWindowOtps.includes(enteredOtp) ||
      Boolean(memEntry && memEntry.otp === enteredOtp && memEntry.expiresAt > Date.now());
    let isTfValid = isMatched;
    if (!isTfValid) {
      try {
        const tfKey = (process.env.TWOFACTOR_API_KEY || process.env.TWO_FACTOR_API_KEY || "").trim();
        if (tfKey) {
          const tfRes = await fetch(`https://2factor.in/API/V1/${encodeURIComponent(String(tfKey ?? ""))}/SMS/VERIFY3/+91${cleanPhone}/${enteredOtp}`);
          const tfJson = (await tfRes.json().catch(() => ({}))) as { Status?: string };
          if (tfJson.Status === "Success") isTfValid = true;
        }
      } catch {}
    }
    if (!isTfValid) {
      return { success: false, error: "Invalid or expired OTP code." };
    }
    memoryOtpCache.delete(`phone:${cleanPhone}`);
    const hash = createHmac("sha256", getAuthSecret()).update(cleanPhone).digest("hex");
    const userId = "adm_" + hash.slice(0, 16);
    const usrUserId = "usr_" + hash.slice(0, 16);
    const syntheticEmail = `${cleanPhone}@admin.orderkingpay.com`;
    const phoneSyntheticEmail = `${cleanPhone}@phone.orderkingpay.com`;
    const derivedPassword = `OK_${hash.slice(0, 20)}!9A`;
    const isFounderPhone = isAuthorizedFounderPhone(cleanPhone);

    const sql = await getSql();
    const existingEmp = await sql.query<{ id: string; user_id: string | null; role_key: string; status: string }>(
      `SELECT id, user_id, role_key, status
       FROM employees
       WHERE (id = $1 OR user_id = $1 OR id = $2 OR user_id = $2 OR lower(email) IN ($3, $4))
       LIMIT 1`,
      [userId, usrUserId, syntheticEmail.toLowerCase(), phoneSyntheticEmail.toLowerCase()],
    );
    const empRow = existingEmp[0];
    if (!empRow && !isFounderPhone) {
      return {
        success: false,
        error: "Access denied: mobile number is not registered as an authorized HDmaster operator.",
      };
    }
    if (empRow && empRow.status !== "ACTIVE" && !isFounderPhone) {
      return {
        success: false,
        error: `Access denied: operator account status is ${empRow.status}.`,
      };
    }

    if (empRow) {
      await sql.query(
        `UPDATE employees
         SET status = CASE WHEN $2 THEN 'ACTIVE' ELSE status END,
             last_active_at = now()
         WHERE id = $1`,
        [empRow.id, isFounderPhone],
      );
    } else if (isFounderPhone) {
      await sql.query(
        `INSERT INTO employees (id, org_id, user_id, email, name, role_key, department, status, last_active_at)
         VALUES ($1, 'org_orderking', $1, $2, $3, 'SUPER_ADMIN', 'Founders', 'ACTIVE', now())
         ON CONFLICT (id) DO UPDATE SET status = 'ACTIVE', last_active_at = now()`,
        [userId, syntheticEmail, data.name?.trim() || `HDmaster Admin ${cleanPhone.slice(-4)}`],
      );
    }
    const resolvedUserId = empRow?.user_id || empRow?.id || userId;
    const sessionToken = signAdminSessionToken(resolvedUserId);
    return {
      success: true,
      verified: true,
      userId: resolvedUserId,
      phone: cleanPhone,
      email: syntheticEmail,
      password: derivedPassword,
      sessionToken,
      profile: {
        id: resolvedUserId,
        phone: cleanPhone,
        email: syntheticEmail,
        name: data.name?.trim() || `HDmaster Admin ${cleanPhone.slice(-4)}`,
        role: empRow?.role_key || "SUPER_ADMIN",
        sessionToken,
      },
    };
  });

export async function verifyLoginOtp(input: { phone: string; otp: string; name?: string }) {
  return (verifyPhoneOtpFn as any)({ data: input });
}
