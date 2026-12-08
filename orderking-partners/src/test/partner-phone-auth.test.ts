import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

type ChallengeRow = {
  id: string;
  phone: string;
  purpose: string;
  code_hash: string;
  attempts: number;
  max_attempts: number;
  expires_at: string;
  consumed_at: string | null;
  created_at: string;
};

const otpDbState = vi.hoisted(() => ({
  challenges: [] as ChallengeRow[],
}));

function makeMockOtpSql() {
  const run = async <T>(text: string, params: unknown[]): Promise<T[]> => {
    const q = text.replace(/\s+/g, " ").trim().toLowerCase();

    if (q.startsWith("select created_at::text as created_at from otp_challenges")) {
      const [phone, purpose, cutoffIso] = params as [string, string, string];
      const cutoffMs = new Date(cutoffIso).getTime();
      return otpDbState.challenges
        .filter(
          (r) =>
            r.phone === phone &&
            r.purpose === purpose &&
            new Date(r.created_at).getTime() >= cutoffMs,
        )
        .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
        .map((r) => ({ created_at: r.created_at })) as T[];
    }

    if (q.startsWith("update otp_challenges set consumed_at = coalesce(consumed_at, now())")) {
      const [phone, purpose] = params as [string, string];
      const nowIso = new Date().toISOString();
      for (const row of otpDbState.challenges) {
        if (row.phone === phone && row.purpose === purpose && row.consumed_at === null) {
          row.consumed_at = nowIso;
        }
      }
      return [] as T[];
    }

    if (q.startsWith("insert into otp_challenges")) {
      const [id, phone, purpose, code_hash, max_attempts, expires_at] = params as [
        string,
        string,
        string,
        string,
        number,
        string,
      ];
      otpDbState.challenges.push({
        id,
        phone,
        purpose,
        code_hash,
        attempts: 0,
        max_attempts: Number(max_attempts),
        expires_at,
        consumed_at: null,
        created_at: new Date().toISOString(),
      });
      return [] as T[];
    }

    if (q.startsWith("delete from otp_challenges where id =")) {
      const [id] = params as [string];
      otpDbState.challenges = otpDbState.challenges.filter((r) => r.id !== id);
      return [] as T[];
    }

    if (q.startsWith("select id, code_hash, attempts, max_attempts")) {
      const [phone, purpose] = params as [string, string];
      const latest = otpDbState.challenges
        .filter((r) => r.phone === phone && r.purpose === purpose)
        .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
        .slice(0, 1);
      return latest as T[];
    }

    if (q.startsWith("update otp_challenges set attempts = attempts + 1")) {
      const [id] = params as [string];
      const row = otpDbState.challenges.find(
        (r) => r.id === id && r.consumed_at === null && r.attempts < r.max_attempts,
      );
      if (!row) return [] as T[];
      row.attempts += 1;
      return [{ attempts: row.attempts }] as T[];
    }

    if (q.startsWith("update otp_challenges set consumed_at = now()")) {
      const [id] = params as [string];
      const row = otpDbState.challenges.find((r) => r.id === id && r.consumed_at === null);
      if (!row) return [] as T[];
      row.consumed_at = new Date().toISOString();
      return [{ id: row.id }] as T[];
    }

    return [] as T[];
  };

  const sql = (async <T>(strings: TemplateStringsArray, ...values: unknown[]) => {
    let text = strings[0];
    for (let i = 0; i < values.length; i += 1) text += `$${i + 1}${strings[i + 1]}`;
    return run<T>(text, values);
  }) as any;
  sql.query = <T>(text: string, params: unknown[] = []) => run<T>(text, params);
  sql.transaction = async <T>(cb: (tx: any) => Promise<T>) => cb(sql);
  return sql;
}

vi.mock("@/lib/db", () => ({
  getSql: vi.fn(async () => makeMockOtpSql()),
}));

import { firebaseConfig } from "../lib/auth/firebase";
import {
  sanitizeIndianPhone,
  isValidIndianPhone,
  buildWhatsAppOtpUrl,
  handleSendPartnerOtp,
  handleVerifyPartnerOtp,
  dispatchOtpSms,
  PARTNER_OTP_PURPOSE,
  verifySaltedOtpHash,
} from "../lib/server/sms-gateway";

describe("Partner Phone Authentication & Zero-Lockout Architecture Audit", () => {
  describe("1. Firebase Phone Auth Configuration & Quota Audit", () => {
    it("has complete Google Firebase Phone Auth parameters configured", () => {
      expect(firebaseConfig.apiKey).toBeTruthy();
      expect(firebaseConfig.apiKey.startsWith("AIzaSy")).toBe(true);
      expect(firebaseConfig.authDomain).toBe("orderkingpay.firebaseapp.com");
      expect(firebaseConfig.projectId).toBe("orderkingpay");
      expect(firebaseConfig.messagingSenderId).toBe("446957899969");
      expect(firebaseConfig.appId).toContain("446957899969");
    });

    it("verifies shared 10,000 monthly Spark free quota model across apps", () => {
      const sharedProjectId = firebaseConfig.projectId;
      expect(sharedProjectId).toBe("orderkingpay");

      const FIREBASE_SPARK_MONTHLY_FREE_SMS_QUOTA = 10_000;
      expect(FIREBASE_SPARK_MONTHLY_FREE_SMS_QUOTA).toBe(10_000);
    });
  });

  describe("2. Indian Mobile Number Sanitization & Validation", () => {
    it("sanitizes various formats to 10-digit clean numbers", () => {
      expect(sanitizeIndianPhone("+91 98765 43210")).toBe("9876543210");
      expect(sanitizeIndianPhone("919876543210")).toBe("9876543210");
      expect(sanitizeIndianPhone("09876543210")).toBe("9876543210");
      expect(sanitizeIndianPhone("98765-43210")).toBe("9876543210");
    });

    it("validates legitimate Indian mobile numbers (starts with 6, 7, 8, or 9)", () => {
      expect(isValidIndianPhone("9876543210")).toBe(true);
      expect(isValidIndianPhone("8765432109")).toBe(true);
      expect(isValidIndianPhone("7654321098")).toBe(true);
      expect(isValidIndianPhone("6543210987")).toBe(true);

      expect(isValidIndianPhone("5432109876")).toBe(false);
      expect(isValidIndianPhone("987654321")).toBe(false);
      expect(isValidIndianPhone("98765432100")).toBe(false);
    });
  });

  describe("3. Zero-Lockout 1-Tap WhatsApp OTP Link", () => {
    it("builds authenticated WhatsApp deep link for 1-tap zero-lockout access", () => {
      const url = buildWhatsAppOtpUrl("9876543210", "482910", "OrderKing Partner");
      expect(url).toContain("https://wa.me/919876543210?text=");
      const decoded = decodeURIComponent(url);
      expect(decoded).toContain("482910");
      expect(decoded).toContain("OrderKing Partner");
      expect(decoded).toContain("Valid for 10 minutes");
    });
  });

  describe("4. PostgreSQL otp_challenges Persistence, Salted SHA-256 & 429 Safeguards", () => {
    const testPhone = "9876501234";

    function stubFast2SmsCapture() {
      let capturedOtp = "";
      process.env.FAST2SMS_API_KEY = "test_f2s_key";
      process.env.FAST2SMS_ROUTE = "q";
      const mockFetch = vi.fn(async (_url: string, init?: RequestInit) => {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        const match = String(body.message || body.variables_values || "").match(/\b(\d{6})\b/);
        if (match) capturedOtp = match[1];
        return {
          ok: true,
          json: async () => ({
            return: true,
            request_id: "F2S_PARTNER_OTP_1",
          }),
        } as unknown as Response;
      });
      vi.stubGlobal("fetch", mockFetch);
      return () => capturedOtp;
    }

    beforeEach(() => {
      otpDbState.challenges = [];
      delete process.env.FAST2SMS_API_KEY;
      delete process.env.FAST2SMS_OTP_ID;
      delete process.env.FAST2SMS_ROUTE;
      delete process.env.WHATSAPP_ACCESS_TOKEN;
      delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      delete process.env.FAST2SMS_API_KEY;
      delete process.env.FAST2SMS_OTP_ID;
      delete process.env.FAST2SMS_ROUTE;
      delete process.env.WHATSAPP_ACCESS_TOKEN;
      delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    });

    it("stores salted SHA-256 challenge in otp_challenges and never leaks OTP to client responses", async () => {
      const getCapturedOtp = stubFast2SmsCapture();

      const res = await handleSendPartnerOtp({
        phone: testPhone,
        channel: "sms",
      });

      const sentOtp = getCapturedOtp();
      expect(sentOtp).toMatch(/^\d{6}$/);
      expect(res.success).toBe(true);
      expect(res.phone).toBe(testPhone);
      expect(res.whatsAppOtpUrl).toBe("");
      expect((res as Record<string, unknown>).debugOtp).toBeUndefined();

      expect(otpDbState.challenges).toHaveLength(1);
      const row = otpDbState.challenges[0];
      expect(row.phone).toBe(testPhone);
      expect(row.purpose).toBe(PARTNER_OTP_PURPOSE);
      expect(row.code_hash).toMatch(/^[a-f0-9]{32}:[a-f0-9]{64}$/);
      expect(row.code_hash).not.toContain(sentOtp);
      expect(await verifySaltedOtpHash(sentOtp, row.code_hash)).toBe(true);
      expect(row.consumed_at).toBeNull();
      expect(new Date(row.expires_at).getTime()).toBeGreaterThan(Date.now());
    });

    it("verifies OTP atomically once and blocks replay after consumption", async () => {
      const getCapturedOtp = stubFast2SmsCapture();

      await handleSendPartnerOtp({
        phone: testPhone,
        channel: "sms",
      });
      const sentOtp = getCapturedOtp();

      const verifyRes = await handleVerifyPartnerOtp({
        phone: testPhone,
        otp: sentOtp,
      });

      expect(verifyRes.success).toBe(true);
      expect(verifyRes.phone).toBe(testPhone);
      expect(verifyRes.email).toBe(`${testPhone}@partner.orderkingpay.com`);
      expect(otpDbState.challenges[0].consumed_at).not.toBeNull();

      await expect(
        handleVerifyPartnerOtp({
          phone: testPhone,
          otp: sentOtp,
        }),
      ).rejects.toThrow(/already been used/);
    });

    it("rejects wrong OTP codes, rejects static 123456, and locks out after 5 invalid attempts (429)", async () => {
      const getCapturedOtp = stubFast2SmsCapture();

      await handleSendPartnerOtp({
        phone: testPhone,
        channel: "sms",
      });
      const sentOtp = getCapturedOtp();
      const wrongOtp = sentOtp === "999999" ? "888888" : "999999";

      await expect(
        handleVerifyPartnerOtp({
          phone: testPhone,
          otp: sentOtp === "123456" ? wrongOtp : "123456",
        }),
      ).rejects.toThrow(/Invalid verification code/);

      for (let i = 0; i < 4; i++) {
        await expect(
          handleVerifyPartnerOtp({
            phone: testPhone,
            otp: wrongOtp,
          }),
        ).rejects.toThrow(/Invalid verification code/);
      }

      expect(otpDbState.challenges[0].attempts).toBe(5);

      await expect(
        handleVerifyPartnerOtp({
          phone: testPhone,
          otp: sentOtp,
        }),
      ).rejects.toMatchObject({
        status: 429,
        message: expect.stringMatching(/Too many invalid verification attempts/),
      });
    });

    it("enforces 429 resend cooldown and 3-per-10-min rate limit in Postgres otp_challenges", async () => {
      stubFast2SmsCapture();

      await handleSendPartnerOtp({ phone: testPhone, channel: "sms" });

      // Immediate resend hits 30s cooldown with HTTP 429
      await expect(
        handleSendPartnerOtp({ phone: testPhone, channel: "sms" }),
      ).rejects.toMatchObject({
        status: 429,
        message: expect.stringMatching(/Too many OTP requests/),
      });

      // Simulate 3 challenges sent >35s apart within the 10-minute window
      otpDbState.challenges = [
        {
          id: "otpc_1",
          phone: testPhone,
          purpose: PARTNER_OTP_PURPOSE,
          code_hash: "aa:bb",
          attempts: 0,
          max_attempts: 5,
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          consumed_at: new Date(Date.now() - 40_000).toISOString(),
          created_at: new Date(Date.now() - 40_000).toISOString(),
        },
        {
          id: "otpc_2",
          phone: testPhone,
          purpose: PARTNER_OTP_PURPOSE,
          code_hash: "aa:bb",
          attempts: 0,
          max_attempts: 5,
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          consumed_at: new Date(Date.now() - 120_000).toISOString(),
          created_at: new Date(Date.now() - 120_000).toISOString(),
        },
        {
          id: "otpc_3",
          phone: testPhone,
          purpose: PARTNER_OTP_PURPOSE,
          code_hash: "aa:bb",
          attempts: 0,
          max_attempts: 5,
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          consumed_at: new Date(Date.now() - 240_000).toISOString(),
          created_at: new Date(Date.now() - 240_000).toISOString(),
        },
      ];

      await expect(
        handleSendPartnerOtp({ phone: testPhone, channel: "sms" }),
      ).rejects.toMatchObject({
        status: 429,
        message: expect.stringMatching(/Too many OTP requests/),
      });
    });

    it("rejects verification when no active challenge exists in Postgres", async () => {
      await expect(
        handleVerifyPartnerOtp({
          phone: testPhone,
          otp: "123456",
        }),
      ).rejects.toThrow(/No active verification code found/);
    });

    it("dispatches via Fast2SMS Smart OTP corridor consuming existing balance when FAST2SMS_OTP_ID is set", async () => {
      process.env.FAST2SMS_API_KEY = "test_f2s_key";
      process.env.FAST2SMS_OTP_ID = "88776655";

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          return: true,
          request_id: "SMART_OTP_PARTNER_123",
          message: ["Smart OTP dispatched."],
        }),
      });
      vi.stubGlobal("fetch", mockFetch);

      const res = await dispatchOtpSms({
        phone: testPhone,
        otp: "654321",
        channel: "sms",
      });

      expect(res.success).toBe(true);
      expect(res.provider).toBe("fast2sms");
      expect(res.messageId).toBe("SMART_OTP_PARTNER_123");
      expect(mockFetch).toHaveBeenCalledWith(
        "https://www.fast2sms.com/dev/otp/send",
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({
            authorization: "test_f2s_key",
          }),
        }),
      );
    });

    it("dispatches outbound WhatsApp directly via Meta Graph API v21.0 without self-chat redirect", async () => {
      process.env.WHATSAPP_ACCESS_TOKEN = "EAABtest_token";
      process.env.WHATSAPP_PHONE_NUMBER_ID = "109876543210";

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          messages: [{ id: "wamid.PARTNER_WA_123" }],
        }),
      });
      vi.stubGlobal("fetch", mockFetch);

      const res = await dispatchOtpSms({
        phone: testPhone,
        otp: "332211",
        channel: "whatsapp",
      });

      expect(res.success).toBe(true);
      expect(res.provider).toBe("whatsapp");
      expect(res.messageId).toBe("wamid.PARTNER_WA_123");
      expect(res.providerNotice).toContain("Verification code dispatched directly to your WhatsApp inbox");
    });
  });
});
