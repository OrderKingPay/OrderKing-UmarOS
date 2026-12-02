import { createServerFn } from "@tanstack/react-start";

export const requestPhoneOtpFn = createServerFn({ method: "POST" })
  .validator((input: { phone: string; channel?: "sms" | "whatsapp"; name?: string }) => input)
  .handler(async ({ data }) => {
    const { issueCustomerOtpChallenge } = await import("./phone-auth.server");
    return issueCustomerOtpChallenge(data);
  });

export const verifyPhoneOtpFn = createServerFn({ method: "POST" })
  .validator((input: { phone: string; otp: string; name?: string }) => input)
  .handler(async ({ data }) => {
    const { authenticateVerifiedCustomer } = await import("./phone-auth.server");
    return authenticateVerifiedCustomer(data);
  });
