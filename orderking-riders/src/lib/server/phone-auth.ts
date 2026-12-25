import { randomBytes } from "node:crypto";
import { getRequest } from "@tanstack/react-start/server";
import { hashPassword } from "better-auth/crypto";
import { getSql } from "@/lib/db";
import { auth } from "@/lib/auth/server";
import { generateOtp, newOtpSecret, verifyOtpHash } from "@/lib/rider/otp";
import { RiderError } from "@/lib/rider/types";
import { dispatchOtpSms, type DispatchOtpResult } from "./sms-gateway";

const OTP_TTL_MS = 5 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const MAX_OTP_REQUESTS_PER_WINDOW = 3;
const MAX_VERIFY_ATTEMPTS = 5;

type MemoryOtpChallenge = {
  id: string;
  phone: string;
  codeHash: string;
  attempts: number;
  maxAttempts: number;
  expiresAt: number;
  consumedAt: number | null;
  createdAt: number;
  isAutogen: boolean;
};

const globalPhoneAuth = globalThis as typeof globalThis & {
  __okOtpChallenges__?: Map<string, MemoryOtpChallenge>;
  __okOtpRateLimits__?: Map<string, number[]>;
};
globalPhoneAuth.__okOtpChallenges__ ??= new Map();
globalPhoneAuth.__okOtpRateLimits__ ??= new Map();

function buildSafeAuthHeaders(): Headers {
  let reqHeaders: Headers | undefined;
  try {
    reqHeaders = getRequest()?.headers;
  } catch {
    reqHeaders = undefined;
  }
  const headers = new Headers(reqHeaders);
  const host = headers.get("x-forwarded-host") || headers.get("host") || "rider.orderkingpay.com";
  if (!headers.get("host")) headers.set("host", host);
  if (!headers.get("x-forwarded-proto")) {
    headers.set("x-forwarded-proto", host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https");
  }
  return headers;
}

async function checkAndRecordRateLimit(cleanPhone: string): Promise<void> {
  const now = Date.now();
  const windowCutoff = new Date(now - RATE_LIMIT_WINDOW_MS).toISOString();

  try {
    const sql = await getSql();
    const rows = await sql<{ created_at: string }>`
      SELECT created_at::text AS created_at
      FROM otp_challenges
      WHERE phone = ${cleanPhone}
        AND purpose = 'rider_login'
        AND created_at >= ${windowCutoff}::timestamptz
      ORDER BY created_at ASC
    `;
    if (rows.length >= MAX_OTP_REQUESTS_PER_WINDOW) {
      const oldestMs = new Date(rows[0].created_at).getTime();
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestMs + RATE_LIMIT_WINDOW_MS - now) / 1000));
      throw new RiderError(
        "RATE_LIMIT",
        `Too many OTP requests. Please try again in ${retryAfterSeconds} seconds.`,
        429,
      );
    }
    return;
  } catch (err) {
    if (err instanceof RiderError) throw err;
  }

  // Fallback rate-limit tracking only when otp_challenges table is absent
  const recent = (globalPhoneAuth.__okOtpRateLimits__!.get(cleanPhone) || []).filter(
    (ts) => now - ts < RATE_LIMIT_WINDOW_MS,
  );
  if (recent.length >= MAX_OTP_REQUESTS_PER_WINDOW) {
    const retryAfterSeconds = Math.max(1, Math.ceil((recent[0] + RATE_LIMIT_WINDOW_MS - now) / 1000));
    throw new RiderError(
      "RATE_LIMIT",
      `Too many OTP requests. Please try again in ${retryAfterSeconds} seconds.`,
      429,
    );
  }
  recent.push(now);
  globalPhoneAuth.__okOtpRateLimits__!.set(cleanPhone, recent);
}

export async function issueRiderOtpChallenge(
  cleanPhone: string,
  channel: "sms" | "whatsapp",
): Promise<{ dispatchResult: DispatchOtpResult; challengeId: string }> {
  await checkAndRecordRateLimit(cleanPhone);

  const otp = generateOtp(6);
  const { salt, hash } = newOtpSecret(otp);
  const codeHash = `${salt}:${hash}`;
  const challengeId = `otpc_${randomBytes(12).toString("hex")}`;
  const expiresAtIso = new Date(Date.now() + OTP_TTL_MS).toISOString();
  const isAutogen =
    Boolean((process.env.TWOFACTOR_API_KEY || process.env.TWO_FACTOR_API_KEY || "").trim()) &&
    (!process.env.TWOFACTOR_OTP_TEMPLATE?.trim() || process.env.TWOFACTOR_OTP_TEMPLATE.trim() === "AUTOGEN");

  let storedInDb = false;
  try {
    const sql = await getSql();
    await sql`
      UPDATE otp_challenges
      SET consumed_at = COALESCE(consumed_at, NOW())
      WHERE phone = ${cleanPhone}
        AND purpose = 'rider_login'
        AND consumed_at IS NULL
    `;
    await sql`
      INSERT INTO otp_challenges (id, phone, purpose, code_hash, attempts, max_attempts, expires_at, created_at)
      VALUES (${challengeId}, ${cleanPhone}, 'rider_login', ${codeHash}, 0, ${MAX_VERIFY_ATTEMPTS}, ${expiresAtIso}::timestamptz, NOW())
    `;
    storedInDb = true;
  } catch {
    globalPhoneAuth.__okOtpChallenges__!.set(cleanPhone, {
      id: challengeId,
      phone: cleanPhone,
      codeHash,
      attempts: 0,
      maxAttempts: MAX_VERIFY_ATTEMPTS,
      expiresAt: Date.now() + OTP_TTL_MS,
      consumedAt: null,
      createdAt: Date.now(),
      isAutogen,
    });
  }

  const effectiveChannel: "sms" | "whatsapp" =
    channel === "whatsapp" &&
    (!process.env.WHATSAPP_ACCESS_TOKEN?.trim() || !process.env.WHATSAPP_PHONE_NUMBER_ID?.trim())
      ? "sms"
      : channel;

  const dispatchResult = await dispatchOtpSms({
    phone: cleanPhone,
    otp,
    channel: effectiveChannel,
    appName: "OrderKing Rider",
  });

  if (!dispatchResult.success) {
    if (storedInDb) {
      try {
        const sql = await getSql();
        await sql`DELETE FROM otp_challenges WHERE id = ${challengeId}`;
      } catch {
        /* ignore cleanup failure */
      }
    } else {
      globalPhoneAuth.__okOtpChallenges__!.delete(cleanPhone);
    }
    throw new RiderError(
      "SMS_NOT_DELIVERED",
      dispatchResult.error || dispatchResult.providerNotice || "SMS was not delivered. Try again.",
      502,
    );
  }

  return {
    dispatchResult: {
      ...dispatchResult,
      // Never leak plaintext OTP via wa.me URL back to client API responses
      whatsAppOtpUrl: "",
    },
    challengeId,
  };
}

export async function verifyRiderOtpChallenge(cleanPhone: string, cleanOtp: string): Promise<void> {
  const now = Date.now();
  let matched = false;

  try {
    const sql = await getSql();
    const rows = await sql<{
      id: string;
      code_hash: string;
      attempts: number;
      max_attempts: number;
      expires_at: string;
      consumed_at: string | null;
    }>`
      SELECT id, code_hash, attempts, max_attempts, expires_at::text AS expires_at, consumed_at::text AS consumed_at
      FROM otp_challenges
      WHERE phone = ${cleanPhone}
        AND purpose = 'rider_login'
      ORDER BY created_at DESC
      LIMIT 1
    `;

    if (rows.length > 0) {
      const challenge = rows[0];
      if (challenge.consumed_at) {
        throw new RiderError("OTP_USED", "Verification code has already been used. Please request a new OTP.", 400);
      }
      if (new Date(challenge.expires_at).getTime() <= now) {
        throw new RiderError("OTP_EXPIRED", "Verification code has expired. Please request a new OTP.", 400);
      }
      if (Number(challenge.attempts) >= Number(challenge.max_attempts || MAX_VERIFY_ATTEMPTS)) {
        throw new RiderError("OTP_LOCKED", "Too many invalid OTP attempts. Please request a new OTP.", 429);
      }

      await sql`
        UPDATE otp_challenges
        SET attempts = attempts + 1
        WHERE id = ${challenge.id}
      `;

      const sep = challenge.code_hash.indexOf(":");
      if (sep > 0) {
        const salt = challenge.code_hash.slice(0, sep);
        const expectedHash = challenge.code_hash.slice(sep + 1);
        matched = verifyOtpHash(cleanOtp, salt, expectedHash);
      }

      if (!matched) {
        matched = await tryVerify2FactorAutogen(cleanPhone, cleanOtp);
      }

      if (!matched) {
        throw new RiderError("OTP_MISMATCH", "Invalid verification code. Please check the code or tap Resend.", 400);
      }

      const consumed = await sql<{ id: string }>`
        UPDATE otp_challenges
        SET consumed_at = NOW()
        WHERE id = ${challenge.id}
          AND consumed_at IS NULL
        RETURNING id
      `;
      if (consumed.length === 0) {
        throw new RiderError("OTP_USED", "Verification code has already been used. Please request a new OTP.", 400);
      }
      return;
    }
  } catch (err) {
    if (err instanceof RiderError) throw err;
  }

  // Fallback verification only when otp_challenges table does not contain an active DB record (e.g. unit tests)
  const mem = globalPhoneAuth.__okOtpChallenges__!.get(cleanPhone);
  if (!mem) {
    throw new RiderError("OTP_NOT_FOUND", "No active verification request found. Please request a new OTP.", 400);
  }
  if (mem.consumedAt !== null) {
    throw new RiderError("OTP_USED", "Verification code has already been used. Please request a new OTP.", 400);
  }
  if (mem.expiresAt <= now) {
    throw new RiderError("OTP_EXPIRED", "Verification code has expired. Please request a new OTP.", 400);
  }
  if (mem.attempts >= mem.maxAttempts) {
    throw new RiderError("OTP_LOCKED", "Too many invalid OTP attempts. Please request a new OTP.", 429);
  }

  mem.attempts += 1;
  const sep = mem.codeHash.indexOf(":");
  if (sep > 0) {
    matched = verifyOtpHash(cleanOtp, mem.codeHash.slice(0, sep), mem.codeHash.slice(sep + 1));
  }
  if (!matched && mem.isAutogen) {
    matched = await tryVerify2FactorAutogen(cleanPhone, cleanOtp);
  }
  if (!matched) {
    throw new RiderError("OTP_MISMATCH", "Invalid verification code. Please check the code or tap Resend.", 400);
  }
  mem.consumedAt = now;
}

async function tryVerify2FactorAutogen(cleanPhone: string, cleanOtp: string): Promise<boolean> {
  const tfKey = (process.env.TWOFACTOR_API_KEY || process.env.TWO_FACTOR_API_KEY || "").trim();
  const template = (process.env.TWOFACTOR_OTP_TEMPLATE || "").trim();
  if (!tfKey || (template && template !== "AUTOGEN")) return false;
  try {
    const tfRes = await fetch(
      `https://2factor.in/API/V1/${encodeURIComponent(tfKey)}/SMS/VERIFY3/+91${cleanPhone}/${cleanOtp}`,
    );
    const tfJson = (await tfRes.json().catch(() => ({}))) as { Status?: string };
    return tfJson.Status === "Success";
  } catch {
    return false;
  }
}

export type VerifiedPhoneAuthResult = {
  ok: true;
  userId: string;
  phone: string;
  email: string;
  name: string;
  credential: string;
  bearerToken: string | null;
  isNewUser: boolean;
  isVerified: boolean;
  destination: "/" | "/onboarding";
};

export async function authenticateVerifiedPhoneRider(
  cleanPhone: string,
  preferredName?: string,
): Promise<VerifiedPhoneAuthResult> {
  const defaultEmail = `${cleanPhone}@rider.orderking.in`;
  const oneTimeSecret = randomBytes(24).toString("hex");
  const sql = await getSql();

  let userId = "";
  let authEmail = defaultEmail;
  let partnerName = preferredName?.trim() || "Delivery Partner";
  let isNewUser = true;
  let isVerified = false;

  // 1. Resolve canonical Better Auth user row by rider email or linked rider phone
  const existingUsers = await sql<{ id: string; name: string | null; email: string }>`
    SELECT id, name, email
    FROM "user"
    WHERE email = ${defaultEmail}
    LIMIT 1
  `;

  if (existingUsers.length > 0) {
    isNewUser = false;
    userId = existingUsers[0].id;
    authEmail = existingUsers[0].email;
    if (existingUsers[0].name?.trim()) partnerName = existingUsers[0].name.trim();
  } else {
    const linkedFromRider = await sql<{
      user_id: string;
      user_name: string | null;
      user_email: string;
      full_name: string | null;
    }>`
      SELECT u.id AS user_id, u.name AS user_name, u.email AS user_email, r.full_name
      FROM riders r
      JOIN "user" u ON u.id = r.user_id
      WHERE r.phone IN (${cleanPhone}, ${`+91${cleanPhone}`}, ${`91${cleanPhone}`})
      ORDER BY r.updated_at DESC
      LIMIT 1
    `;
    if (linkedFromRider.length > 0) {
      isNewUser = false;
      userId = linkedFromRider[0].user_id;
      authEmail = linkedFromRider[0].user_email;
      partnerName =
        linkedFromRider[0].full_name?.trim() ||
        linkedFromRider[0].user_name?.trim() ||
        partnerName;
    } else {
      userId = `usr_${randomBytes(12).toString("hex")}`;
      await sql`
        INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
        VALUES (${userId}, ${partnerName}, ${authEmail}, true, NOW(), NOW())
      `;
    }
  }

  // 2. Upsert Better Auth credential account with single-use CSPRNG secret
  const hashedPassword = await hashPassword(oneTimeSecret);
  const updatedAcc = await sql<{ id: string }>`
    UPDATE "account"
    SET "password" = ${hashedPassword},
        "accountId" = ${userId},
        "updatedAt" = NOW()
    WHERE "userId" = ${userId}
      AND "providerId" = 'credential'
    RETURNING "id"
  `;
  if (updatedAcc.length === 0) {
    await sql`
      INSERT INTO "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
      VALUES (${`acc_${randomBytes(12).toString("hex")}`}, ${userId}, 'credential', ${userId}, ${hashedPassword}, NOW(), NOW())
    `;
  }

  // 3. Reconcile canonical rider record and KYC routing state
  const ridersByUser = await sql<{ id: string; full_name: string | null; kyc_status: string | null }>`
    SELECT id, full_name, kyc_status
    FROM riders
    WHERE user_id = ${userId}
    LIMIT 1
  `;

  if (ridersByUser.length > 0) {
    const row = ridersByUser[0];
    if (row.full_name?.trim()) partnerName = row.full_name.trim();
    const kycUpper = (row.kyc_status || "").toUpperCase();
    isVerified = kycUpper === "VERIFIED" || kycUpper === "APPROVED" || kycUpper === "ACTIVE";
  } else {
    const ridersByPhone = await sql<{
      id: string;
      user_id: string;
      full_name: string | null;
      kyc_status: string | null;
    }>`
      SELECT id, user_id, full_name, kyc_status
      FROM riders
      WHERE phone IN (${cleanPhone}, ${`+91${cleanPhone}`}, ${`91${cleanPhone}`})
      ORDER BY updated_at DESC
      LIMIT 1
    `;
    if (ridersByPhone.length > 0) {
      const row = ridersByPhone[0];
      if (row.full_name?.trim()) partnerName = row.full_name.trim();
      const kycUpper = (row.kyc_status || "").toUpperCase();
      isVerified = kycUpper === "VERIFIED" || kycUpper === "APPROVED" || kycUpper === "ACTIVE";
      if (row.user_id !== userId) {
        await sql`UPDATE riders SET user_id = ${userId}, updated_at = NOW() WHERE id = ${row.id}`.catch((linkErr) => {
          console.warn(`[RiderPhoneAuth] Failed linking rider ${row.id} user_id:`, linkErr);
        });
      }
    }
  }

  // 4. Issue genuine Better Auth session + HttpOnly cookies via tanstackStartCookies()
  let bearerToken: string | null = null;
  try {
    const signInResult = await auth.api.signInEmail({
      body: { email: authEmail, password: oneTimeSecret },
      headers: buildSafeAuthHeaders(),
    });
    if (signInResult && typeof signInResult === "object" && "token" in signInResult) {
      bearerToken = typeof signInResult.token === "string" ? signInResult.token : null;
    }
  } catch (err) {
    throw new RiderError(
      "AUTH_SESSION_FAILED",
      err instanceof Error ? err.message : "Failed to establish authenticated rider session.",
      500,
    );
  }

  return {
    ok: true,
    userId,
    phone: cleanPhone,
    email: authEmail,
    name: partnerName,
    credential: oneTimeSecret,
    bearerToken,
    isNewUser,
    isVerified,
    destination: isVerified ? "/" : "/onboarding",
  };
}
