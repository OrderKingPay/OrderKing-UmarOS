import { getRequest } from "@tanstack/react-start/server";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { auth } from "@/lib/auth/server";
import { getSql } from "../db";
import { timingSafeHexCompare } from "../security/crypto-safe";
import {
  sanitizeIndianPhone,
  isValidIndianPhone,
  dispatchOtpSms,
} from "./sms-gateway";

const OTP_TTL_MS = 5 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const MAX_OTP_REQUESTS_PER_WINDOW = 5;
const MAX_VERIFY_ATTEMPTS = 5;
const OTP_PURPOSE = "customer_login";

interface OtpChallengeEntry {
  id: string;
  phone: string;
  codeHash: string;
  name?: string;
  attempts: number;
  maxAttempts: number;
  expiresAt: number;
  consumedAt: number | null;
  createdAt: number;
  isAutogen: boolean;
}

const globalCustomerAuth = globalThis as typeof globalThis & {
  __okCustomerOtpChallenges__?: Map<string, OtpChallengeEntry>;
  __okCustomerOtpRateLimits__?: Map<string, number[]>;
};
globalCustomerAuth.__okCustomerOtpChallenges__ ??= new Map();
globalCustomerAuth.__okCustomerOtpRateLimits__ ??= new Map();

function buildSafeAuthHeaders(): Headers {
  let reqHeaders: Headers | undefined;
  try {
    reqHeaders = getRequest()?.headers;
  } catch {
    reqHeaders = undefined;
  }
  const headers = new Headers();
  const safeForwardKeys = [
    "host",
    "x-forwarded-host",
    "x-forwarded-proto",
    "origin",
    "referer",
    "user-agent",
    "x-forwarded-for",
    "cf-connecting-ip",
  ];
  if (reqHeaders) {
    for (const key of safeForwardKeys) {
      const val = reqHeaders.get(key);
      if (val) headers.set(key, val);
    }
  }
  const host = headers.get("x-forwarded-host") || headers.get("host") || "orderkingpay.com";
  if (!headers.get("host")) headers.set("host", host);
  if (!headers.get("x-forwarded-proto")) {
    headers.set(
      "x-forwarded-proto",
      host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https",
    );
  }
  return headers;
}

function generateSixDigitOtp(): string {
  return String(randomInt(100000, 1000000));
}

function hashOtpWithSalt(otp: string, salt: string): string {
  return createHash("sha256").update(`${salt}:${otp}`).digest("hex");
}

function createSaltedOtpHash(otp: string): string {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${hashOtpWithSalt(otp, salt)}`;
}

function verifySaltedOtpHash(otp: string, storedCodeHash: string): boolean {
  const sep = storedCodeHash.indexOf(":");
  if (sep <= 0) return false;
  const salt = storedCodeHash.slice(0, sep);
  const expectedHash = storedCodeHash.slice(sep + 1);
  const actualHash = hashOtpWithSalt(otp.trim(), salt);
  return timingSafeHexCompare(expectedHash, actualHash);
}

async function checkRateLimit(cleanPhone: string): Promise<void> {
  const now = Date.now();
  const windowCutoff = new Date(now - RATE_LIMIT_WINDOW_MS).toISOString();

  try {
    const sql = await getSql();
    const rows = await sql<{ created_at: string }>`
      SELECT created_at::text AS created_at
      FROM otp_challenges
      WHERE phone = ${cleanPhone}
        AND purpose = ${OTP_PURPOSE}
        AND created_at >= ${windowCutoff}::timestamptz
      ORDER BY created_at ASC
    `;
    if (rows.length >= MAX_OTP_REQUESTS_PER_WINDOW) {
      const oldestMs = new Date(rows[0].created_at).getTime();
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldestMs + RATE_LIMIT_WINDOW_MS - now) / 1000),
      );
      throw new Error(
        `Too many OTP requests. Please try again in ${retryAfterSeconds} seconds.`,
      );
    }
    return;
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Too many OTP requests")) {
      throw err;
    }
  }

  const recent = (globalCustomerAuth.__okCustomerOtpRateLimits__!.get(cleanPhone) || []).filter(
    (ts) => now - ts < RATE_LIMIT_WINDOW_MS,
  );
  if (recent.length >= MAX_OTP_REQUESTS_PER_WINDOW) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((recent[0] + RATE_LIMIT_WINDOW_MS - now) / 1000),
    );
    throw new Error(
      `Too many OTP requests. Please try again in ${retryAfterSeconds} seconds.`,
    );
  }
  recent.push(now);
  globalCustomerAuth.__okCustomerOtpRateLimits__!.set(cleanPhone, recent);
}

async function tryVerify2FactorAutogen(cleanPhone: string, enteredOtp: string): Promise<boolean> {
  const tfKey = (
    process.env.TWOFACTOR_API_KEY ||
    process.env.TWO_FACTOR_API_KEY ||
    process.env.OTP_2FACTOR_API_KEY ||
    ""
  ).trim();
  const template = (process.env.TWOFACTOR_OTP_TEMPLATE || "").trim();
  if (!tfKey || (template && template !== "AUTOGEN")) return false;
  try {
    const tfRes = await fetch(
      `https://2factor.in/API/V1/${encodeURIComponent(tfKey)}/SMS/VERIFY3/+91${cleanPhone}/${enteredOtp}`,
    );
    if (!tfRes.ok) return false;
    const tfJson = (await tfRes.json().catch(() => ({}))) as { Status?: string };
    return tfJson.Status === "Success";
  } catch {
    return false;
  }
}

export async function issueCustomerOtpChallenge(params: {
  phone: string;
  channel?: "sms" | "whatsapp";
  name?: string;
}) {
  const cleanPhone = sanitizeIndianPhone(params.phone);
  if (!isValidIndianPhone(cleanPhone)) {
    throw new Error(
      "Please enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.",
    );
  }

  await checkRateLimit(cleanPhone);

  const otp = generateSixDigitOtp();
  const codeHash = createSaltedOtpHash(otp);
  const challengeId = `otpc_${randomBytes(12).toString("hex")}`;
  const expiresAtIso = new Date(Date.now() + OTP_TTL_MS).toISOString();
  const isAutogen =
    Boolean(
      (
        process.env.TWOFACTOR_API_KEY ||
        process.env.TWO_FACTOR_API_KEY ||
        process.env.OTP_2FACTOR_API_KEY ||
        ""
      ).trim(),
    ) &&
    (!process.env.TWOFACTOR_OTP_TEMPLATE?.trim() ||
      process.env.TWOFACTOR_OTP_TEMPLATE.trim() === "AUTOGEN");

  let storedInDb = false;
  try {
    const sql = await getSql();
    const persistChallenge = async () => {
      await sql`
        UPDATE otp_challenges
        SET consumed_at = COALESCE(consumed_at, NOW())
        WHERE phone = ${cleanPhone}
          AND purpose = ${OTP_PURPOSE}
          AND consumed_at IS NULL
      `;
      await sql`
        INSERT INTO otp_challenges (
          id, phone, purpose, code_hash, attempts, max_attempts, expires_at, created_at
        )
        VALUES (
          ${challengeId}, ${cleanPhone}, ${OTP_PURPOSE}, ${codeHash}, 0, ${MAX_VERIFY_ATTEMPTS}, ${expiresAtIso}::timestamptz, NOW()
        )
      `;
    };
    try {
      await persistChallenge();
    } catch (insertErr: any) {
      if (insertErr?.code === "42P01" || String(insertErr?.message || "").includes("otp_challenges")) {
        await sql`
          CREATE TABLE IF NOT EXISTS otp_challenges (
            id TEXT PRIMARY KEY,
            phone TEXT NOT NULL,
            purpose TEXT NOT NULL,
            code_hash TEXT NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            max_attempts INTEGER NOT NULL DEFAULT 5,
            expires_at TIMESTAMPTZ NOT NULL,
            consumed_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `;
        await persistChallenge();
      } else {
        throw insertErr;
      }
    }
    storedInDb = true;
  } catch (dbErr) {
    console.warn("[Phone Auth] Falling back to in-memory challenge store:", dbErr);
    globalCustomerAuth.__okCustomerOtpChallenges__!.set(cleanPhone, {
      id: challengeId,
      phone: cleanPhone,
      codeHash,
      name: params.name?.trim() || undefined,
      attempts: 0,
      maxAttempts: MAX_VERIFY_ATTEMPTS,
      expiresAt: Date.now() + OTP_TTL_MS,
      consumedAt: null,
      createdAt: Date.now(),
      isAutogen,
    });
  }

  const effectiveChannel: "sms" | "whatsapp" =
    params.channel === "whatsapp" &&
    Boolean(process.env.WHATSAPP_ACCESS_TOKEN?.trim() && process.env.WHATSAPP_PHONE_NUMBER_ID?.trim())
      ? "whatsapp"
      : "sms";

  const dispatchResult = await dispatchOtpSms({
    phone: cleanPhone,
    otp,
    channel: effectiveChannel,
    appName: "OrderKing",
  });

  if (!dispatchResult.success || dispatchResult.provider === "resilient_fallback") {
    if (storedInDb) {
      try {
        const sql = await getSql();
        await sql`DELETE FROM otp_challenges WHERE id = ${challengeId}`;
      } catch {
        // Ignore cleanup failure
      }
    } else {
      globalCustomerAuth.__okCustomerOtpChallenges__!.delete(cleanPhone);
    }
    throw new Error(
      dispatchResult.error ||
        "SMS OTP delivery is unavailable until SMS provider credentials are configured.",
    );
  }

  // Never leak plaintext OTP or wa.me OTP URL to client responses
  return {
    success: true,
    phone: cleanPhone,
    provider: dispatchResult.provider,
    messageId: dispatchResult.messageId,
    providerNotice: dispatchResult.providerNotice || `Code sent by SMS to +91-${cleanPhone}.`,
  };
}

export async function verifyCustomerOtpChallenge(
  cleanPhone: string,
  enteredOtp: string,
): Promise<{ nameFromChallenge?: string }> {
  const now = Date.now();
  let matched = false;
  let checkedDb = false;

  try {
    const sql = await getSql();
    const rows = await sql<{
      id: string;
      code_hash: string;
      attempts: number;
      max_attempts: number;
      is_expired: boolean;
      consumed_at: string | null;
    }>`
      SELECT id, code_hash, attempts, max_attempts, (expires_at <= NOW()) AS is_expired, consumed_at::text AS consumed_at
      FROM otp_challenges
      WHERE phone = ${cleanPhone}
        AND purpose = ${OTP_PURPOSE}
      ORDER BY created_at DESC
      LIMIT 1
    `;

    if (rows.length > 0) {
      checkedDb = true;
      const challenge = rows[0];
      if (challenge.consumed_at) {
        throw new Error("Verification code has already been used. Please request a new OTP.");
      }
      if (challenge.is_expired) {
        throw new Error("Verification code has expired. Please request a new OTP.");
      }
      if (Number(challenge.attempts) >= Number(challenge.max_attempts || MAX_VERIFY_ATTEMPTS)) {
        throw new Error("Too many invalid OTP attempts. Please request a new OTP.");
      }

      await sql`
        UPDATE otp_challenges
        SET attempts = attempts + 1
        WHERE id = ${challenge.id}
      `;

      matched = verifySaltedOtpHash(enteredOtp, challenge.code_hash);
      if (!matched) {
        matched = await tryVerify2FactorAutogen(cleanPhone, enteredOtp);
      }

      if (!matched) {
        throw new Error("Invalid or expired OTP code. Please check the 6-digit code or tap Resend.");
      }

      const consumed = await sql<{ id: string }>`
        UPDATE otp_challenges
        SET consumed_at = NOW()
        WHERE id = ${challenge.id}
          AND consumed_at IS NULL
        RETURNING id
      `;
      if (consumed.length === 0) {
        throw new Error("Verification code has already been used. Please request a new OTP.");
      }
      return {};
    }
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message.includes("Verification code") ||
        err.message.includes("Too many invalid") ||
        err.message.includes("Invalid or expired OTP"))
    ) {
      throw err;
    }
  }

  const mem = globalCustomerAuth.__okCustomerOtpChallenges__!.get(cleanPhone);
  if (!mem) {
    throw new Error(
      checkedDb
        ? "No active verification request found. Please request a new OTP."
        : "Invalid or expired OTP code. Please check the 6-digit code or tap Resend.",
    );
  }
  if (mem.consumedAt !== null) {
    throw new Error("Verification code has already been used. Please request a new OTP.");
  }
  if (mem.expiresAt <= now) {
    throw new Error("Verification code has expired. Please request a new OTP.");
  }
  if (mem.attempts >= mem.maxAttempts) {
    throw new Error("Too many invalid OTP attempts. Please request a new OTP.");
  }

  mem.attempts += 1;
  matched = verifySaltedOtpHash(enteredOtp, mem.codeHash);
  if (!matched && mem.isAutogen) {
    matched = await tryVerify2FactorAutogen(cleanPhone, enteredOtp);
  }
  if (!matched) {
    throw new Error("Invalid or expired OTP code. Please check the 6-digit code or tap Resend.");
  }
  mem.consumedAt = now;
  return { nameFromChallenge: mem.name };
}

export async function authenticateVerifiedCustomer(params: {
  phone: string;
  otp: string;
  name?: string;
}) {
  const cleanPhone = sanitizeIndianPhone(params.phone);
  const enteredOtp = (params.otp || "").trim();

  if (!isValidIndianPhone(cleanPhone)) {
    throw new Error("Invalid mobile number format.");
  }
  if (!/^\d{6}$/.test(enteredOtp)) {
    throw new Error("Please enter a valid 6-digit OTP code.");
  }

  const { nameFromChallenge } = await verifyCustomerOtpChallenge(cleanPhone, enteredOtp);

  const sql = await getSql();
  const defaultEmail = `${cleanPhone}@phone.orderkingpay.com`;
  const oneTimeSecret = randomBytes(24).toString("hex");
  const preferredName = params.name?.trim() || nameFromChallenge;
  let resolvedName = preferredName || `OrderKing ${cleanPhone.slice(-4)}`;
  let userId = "";
  let authEmail = defaultEmail;

  // 1. Resolve canonical Better Auth user row by synthetic phone email or linked profiles.phone
  const existingUsers = await sql<{ id: string; name: string | null; email: string }>`
    SELECT id, name, email
    FROM "user"
    WHERE email = ${defaultEmail}
    LIMIT 1
  `;

  if (existingUsers.length > 0) {
    userId = existingUsers[0].id;
    authEmail = existingUsers[0].email;
    if (preferredName) {
      resolvedName = preferredName;
      await sql`
        UPDATE "user"
        SET name = ${resolvedName}, "emailVerified" = true, "updatedAt" = NOW()
        WHERE id = ${userId}
      `;
    } else if (existingUsers[0].name?.trim()) {
      resolvedName = existingUsers[0].name.trim();
    }
  } else {
    const linkedFromProfile = await sql<{
      user_id: string;
      user_name: string | null;
      user_email: string;
      first_name: string | null;
    }>`
      SELECT u.id AS user_id, u.name AS user_name, u.email AS user_email, p.first_name
      FROM profiles p
      JOIN "user" u ON u.id = COALESCE(p.user_id, p.id)
      WHERE p.phone IN (${cleanPhone}, ${`+91${cleanPhone}`}, ${`91${cleanPhone}`})
      ORDER BY p.updated_at DESC
      LIMIT 1
    `;
    if (linkedFromProfile.length > 0) {
      userId = linkedFromProfile[0].user_id;
      authEmail = linkedFromProfile[0].user_email;
      resolvedName =
        preferredName ||
        linkedFromProfile[0].first_name?.trim() ||
        linkedFromProfile[0].user_name?.trim() ||
        resolvedName;
      if (preferredName) {
        await sql`
          UPDATE "user"
          SET name = ${resolvedName}, "updatedAt" = NOW()
          WHERE id = ${userId}
        `;
      }
    } else {
      userId = `usr_${randomBytes(12).toString("hex")}`;
      await sql`
        INSERT INTO "user" ("id", "name", "email", "emailVerified", "image", "createdAt", "updatedAt")
        VALUES (${userId}, ${resolvedName}, ${authEmail}, true, null, NOW(), NOW())
      `;
    }
  }

  // 2. Upsert Better Auth credential account with single-use CSPRNG secret
  const hashedPassword = await hashPassword(oneTimeSecret);
  const updatedAccount = await sql<{ id: string }>`
    UPDATE "account"
    SET "password" = ${hashedPassword},
        "accountId" = ${userId},
        "updatedAt" = NOW()
    WHERE "userId" = ${userId}
      AND "providerId" = 'credential'
    RETURNING "id"
  `;
  if (updatedAccount.length === 0) {
    await sql`
      INSERT INTO "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
      VALUES (${`acc_${randomBytes(12).toString("hex")}`}, ${userId}, 'credential', ${userId}, ${hashedPassword}, NOW(), NOW())
    `;
  }

  // 3. Upsert customer profile & KingPay wallet
  await sql`
    INSERT INTO profiles (id, user_id, first_name, email, phone, created_at, updated_at)
    VALUES (${userId}, ${userId}, ${resolvedName}, ${authEmail}, ${cleanPhone}, NOW(), NOW())
    ON CONFLICT (id) DO UPDATE SET
      user_id = COALESCE(profiles.user_id, EXCLUDED.user_id),
      first_name = EXCLUDED.first_name,
      email = EXCLUDED.email,
      phone = EXCLUDED.phone,
      updated_at = NOW()
  `;
  try {
    await sql`
      INSERT INTO kingpay_wallets (user_id, balance_paise)
      VALUES (${userId}, 0)
      ON CONFLICT (user_id) DO NOTHING
    `;
  } catch (walletErr: any) {
    if (walletErr?.code === "42P01" || String(walletErr?.message || "").includes("kingpay_wallets")) {
      await sql`
        CREATE TABLE IF NOT EXISTS kingpay_wallets (
          user_id TEXT PRIMARY KEY,
          balance_paise BIGINT DEFAULT 0,
          king_coins BIGINT DEFAULT 0,
          created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        )
      `;
      await sql`
        INSERT INTO kingpay_wallets (user_id, balance_paise)
        VALUES (${userId}, 0)
        ON CONFLICT (user_id) DO NOTHING
      `;
    } else {
      throw walletErr;
    }
  }

  // 4. Issue genuine Better Auth session + signed HttpOnly cookie via tanstackStartCookies()
  //    AND explicitly forward Set-Cookie onto TanStack Start response headers for Workers reliability
  let bearerToken: string | null = null;
  try {
    const signInResult = await auth.api.signInEmail({
      body: { email: authEmail, password: oneTimeSecret },
      headers: buildSafeAuthHeaders(),
      returnHeaders: true,
    });
    const signInPayload =
      signInResult && typeof signInResult === "object" && "response" in signInResult
        ? (signInResult as { response?: { token?: string } }).response
        : (signInResult as { token?: string } | null);
    const signInHeaders =
      signInResult && typeof signInResult === "object" && "headers" in signInResult
        ? (signInResult as { headers?: Headers }).headers
        : undefined;

    const headerToken = signInHeaders?.get?.("set-auth-token");
    if (typeof headerToken === "string" && headerToken) {
      bearerToken = headerToken;
    } else if (signInPayload && typeof signInPayload === "object" && typeof signInPayload.token === "string") {
      bearerToken = signInPayload.token;
    }

    const setCookies: string[] = [];
    if (signInHeaders) {
      if (typeof (signInHeaders as Headers & { getSetCookie?: () => string[] }).getSetCookie === "function") {
        setCookies.push(...(signInHeaders as Headers & { getSetCookie: () => string[] }).getSetCookie());
      } else {
        const rawSetCookie = signInHeaders.get?.("set-cookie");
        if (rawSetCookie) setCookies.push(rawSetCookie);
      }
    }

    if (setCookies.length > 0) {
      try {
        const startServer = await import("@tanstack/react-start/server");
        const respHeaders =
          typeof startServer.getResponseHeaders === "function" ? startServer.getResponseHeaders() : null;
        const existingSetCookie =
          respHeaders && typeof (respHeaders as Headers & { getSetCookie?: () => string[] }).getSetCookie === "function"
            ? (respHeaders as Headers & { getSetCookie: () => string[] }).getSetCookie().join(";")
            : respHeaders?.get?.("set-cookie") || "";
        for (const cookieStr of setCookies) {
          const cookieName = cookieStr.split("=")[0]?.trim() || "";
          if (cookieStr && cookieName && !existingSetCookie.includes(`${cookieName}=`)) {
            if (respHeaders && typeof respHeaders.append === "function") {
              respHeaders.append("set-cookie", cookieStr);
            } else if (typeof startServer.setResponseHeader === "function") {
              startServer.setResponseHeader("set-cookie", cookieStr);
            }
          }
        }
      } catch {
        // Safe no-op outside active HTTP request scope (e.g. direct unit tests)
      }
    }
  } catch (err) {
    throw new Error(
      err instanceof Error ? err.message : "Failed to establish authenticated customer session.",
    );
  }

  const now = new Date().toISOString();
  const profile = {
    id: userId,
    phone: cleanPhone,
    email: authEmail,
    name: resolvedName,
    role: "customer",
    phoneVerified: true,
    kingpayBalancePaise: 0,
    updatedAt: now,
  };

  return {
    success: true,
    verified: true,
    userId,
    phone: cleanPhone,
    email: authEmail,
    password: oneTimeSecret,
    bearerToken,
    profile,
    credentials: {
      userId,
      phone: cleanPhone,
      email: authEmail,
      password: oneTimeSecret,
      name: resolvedName,
    },
  };
}
