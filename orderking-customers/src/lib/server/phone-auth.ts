import { createServerFn } from "@tanstack/react-start";

function toPlainErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err.trim()) return err;
  return fallback;
}

export const requestPhoneOtpFn = createServerFn({ method: "POST" })
  .validator((input: { phone: string; channel?: "sms" | "whatsapp"; name?: string }) =>
    input && typeof input === "object" ? input : { phone: "" },
  )
  .handler(async ({ data }) => {
    try {
      const { issueCustomerOtpChallenge } = await import("./phone-auth.server");
      return await issueCustomerOtpChallenge(data);
    } catch (err) {
      throw new Error(toPlainErrorMessage(err, "Unable to send verification code."));
    }
  });

export const verifyPhoneOtpFn = createServerFn({ method: "POST" })
  .validator((input: { phone: string; otp: string; name?: string }) =>
    input && typeof input === "object" ? input : { phone: "", otp: "" },
  )
  .handler(async ({ data }) => {
    try {
      const { authenticateVerifiedCustomer } = await import("./phone-auth.server");
      return await authenticateVerifiedCustomer(data);
    } catch (err) {
      throw new Error(toPlainErrorMessage(err, "OTP verification failed. Please try again."));
    }
  });
