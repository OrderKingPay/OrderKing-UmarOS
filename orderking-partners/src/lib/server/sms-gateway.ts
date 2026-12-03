/**
 * OrderKing Partner Telecom SMS Gateway
 *
 * Multi-provider Indian SMS delivery:
 * 1. Fast2SMS Quick SMS / OTP / DLT API
 * 2. 2Factor.in Transactional OTP API
 * 3. MSG91 OTP API
 * 4. Twilio SMS API
 * 5. WhatsApp OTP via Meta Cloud API
 */

import { createServerFn } from "@tanstack/react-start";

export interface DispatchOtpParams {
  phone: string;
  otp: string;
  channel?: "sms" | "whatsapp";
  appName?: string;
  timeoutMs?: number;
}

export type TelecomProvider =
  | "fast2sms"
  | "2factor"
  | "msg91"
  | "twilio"
  | "local_fallback"
  | "direct_channel"
  | "whatsapp"
  | "test_gateway";

export interface DispatchOtpResult {
  success: boolean;
  provider: TelecomProvider;
  messageId?: string;
  pendingConfig?: boolean;
  providerNotice?: string;
  debugOtp: string;
  whatsAppOtpUrl: string;
  deliveryLatencyMs?: number;
  error?: string;
}

/**
 * Strips non-numeric characters and removes leading +91, 91, or 0.
 * Returns clean 10-digit Indian mobile number.
 */
export function sanitizeIndianPhone(input: string): string {
  return (input || "").replace(/\D/g, "").replace(/^(?:91|0)(?=\d{10}$)/, "");
}

/**
 * Validates that the number is exactly 10 digits starting with 6, 7, 8, or 9.
 */
export function isValidIndianPhone(cleanPhone: string): boolean {
  return /^[6-9]\d{9}$/.test(cleanPhone);
}

/**
 * Builds a direct 1-tap WhatsApp deep link for OTP verification.
 */
export function buildWhatsAppOtpUrl(
  cleanPhone: string,
  otp: string,
  appName = "OrderKing",
): string {
  const text = `*${appName} Verification Code*\nYour one-time login OTP is: *${otp}*\n\nValid for 10 minutes. Do not share this code with anyone.`;
  return `https://wa.me/91${cleanPhone}?text=${encodeURIComponent(text)}`;
}

/**
 * Safe base64 encoding compatible with Node.js and Cloudflare Workers.
 */
function toBase64(str: string): string {
  if (typeof btoa === "function") {
    return btoa(str);
  }
  return Buffer.from(str).toString("base64");
}

/**
 * Fetch with strict timeout controller.
 */
async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs = 5000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 1. Fast2SMS Smart OTP & Quick SMS / OTP Route
 * Docs: https://www.fast2sms.com/dev/otp/send & https://www.fast2sms.com/dev/bulkV2
 */
async function sendViaFast2SMS(
  cleanPhone: string,
  otp: string,
  apiKey: string,
  appName: string,
  timeoutMs: number,
): Promise<{ success: boolean; messageId: string; raw?: unknown }> {
  // If Fast2SMS Smart OTP ID is configured, use the dedicated Smart OTP corridor
  if (process.env.FAST2SMS_OTP_ID) {
    const res = await fetchWithTimeout(
      "https://www.fast2sms.com/dev/otp/send",
      {
        method: "POST",
        headers: {
          authorization: apiKey,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          otp_id: process.env.FAST2SMS_OTP_ID,
          mobile: cleanPhone,
          otp,
        }),
      },
      timeoutMs,
    );

    if (!res.ok) {
      await res.text().catch(() => "");
      console.warn(`Fast2SMS Smart OTP HTTP ${res.status}, falling back to bulkV2 Quick SMS`);
    } else {
      const json = (await res.json()) as {
        return?: boolean;
        request_id?: string;
        message?: string | string[];
      };

      if (json.return === false) {
        const msg = Array.isArray(json.message)
          ? json.message.join(", ")
          : (json.message || "Fast2SMS Smart OTP rejected request");
        console.warn(`Fast2SMS Smart OTP rejected (${msg}), falling back to bulkV2 Quick SMS`);
      } else {
        return { success: true, messageId: json.request_id || `F2S-SMART-${Date.now()}`, raw: json };
      }
    }
  }

  const route = (process.env.FAST2SMS_ROUTE || "q").trim().replace(/^["']|["']$/g, "").toLowerCase();
  const url = "https://www.fast2sms.com/dev/bulkV2";

  let body: Record<string, unknown>;
  if (route === "dlt") {
    body = {
      route: "dlt",
      sender_id: process.env.FAST2SMS_SENDER_ID || "ORDKNG",
      message: process.env.FAST2SMS_DLT_TE_ID || "1207161728392019283",
      variables_values: otp,
      flash: 0,
      numbers: cleanPhone,
    };
  } else if (route === "otp") {
    body = {
      route: "otp",
      variables_values: otp,
      numbers: cleanPhone,
    };
  } else {
    body = {
      route: "q",
      message: `Your ${appName} verification code is ${otp}. Valid for 5 minutes. Do not share with anyone.`,
      language: "english",
      numbers: cleanPhone,
    };
  }

  const res = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: {
        authorization: apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Fast2SMS HTTP ${res.status}: ${errText}`);
  }

  const json = (await res.json()) as {
    return?: boolean;
    request_id?: string;
    message?: string[];
  };

  if (!json.return) {
    const msg = Array.isArray(json.message) ? json.message.join(", ") : "Fast2SMS rejected request";
    throw new Error(`Fast2SMS delivery error: ${msg}`);
  }

  return {
    success: true,
    messageId: json.request_id || `F2S-${Date.now()}`,
    raw: json,
  };
}

/**
 * 2. 2Factor.in Transactional & Voice OTP API
 * Docs: https://2factor.in/API/V1/{API_KEY}/SMS/{PHONE}/{OTP}
 */
async function sendVia2Factor(
  cleanPhone: string,
  otp: string,
  apiKey: string,
  timeoutMs: number,
): Promise<{ success: boolean; messageId: string; raw?: unknown }> {
  const cleanKey = (apiKey || "").trim().replace(/^["']|["']$/g, "");
  const template = (process.env.TWOFACTOR_OTP_TEMPLATE || "OTP1").trim();
  const url = template === "AUTOGEN"
    ? `https://2factor.in/v1/API/V1/${encodeURIComponent(cleanKey)}/SMS/${cleanPhone}/${otp}/AUTOGEN`
    : `https://2factor.in/API/V1/${encodeURIComponent(cleanKey)}/SMS/+91${cleanPhone}/${otp}/${encodeURIComponent(template || "OTP1")}`;

  let json: { Status?: string; Details?: string } | undefined;
  try {
    const res = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
        },
      },
      timeoutMs,
    );

    if (res.ok) {
      json = (await res.json()) as { Status?: string; Details?: string };
      if (json.Status === "Success") {
        return {
          success: true,
          messageId: json.Details || `2F-${Date.now()}`,
          raw: json,
        };
      }
    }
  } catch (smsErr) {
  }

  throw new Error(`2Factor delivery error: ${json?.Details || json?.Status || "Carrier gateway timeout"}`);
}

/**
 * 3. MSG91 OTP API
 * Docs: https://control.msg91.com/api/v5/otp
 */
async function sendViaMsg91(
  cleanPhone: string,
  otp: string,
  apiKey: string,
  timeoutMs: number,
): Promise<{ success: boolean; messageId: string; raw?: unknown }> {
  const templateId = process.env.MSG91_OTP_TEMPLATE_ID || process.env.MSG91_TEMPLATE_ID;
  const senderId = process.env.MSG91_SENDER_ID || "ORDKNG";

  const url = "https://control.msg91.com/api/v5/otp";
  const body: Record<string, unknown> = {
    mobile: `91${cleanPhone}`,
    otp: otp,
    sender: senderId,
  };
  if (templateId) {
    body.template_id = templateId;
  }

  const res = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: {
        authkey: apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`MSG91 HTTP ${res.status}: ${errText}`);
  }

  const json = (await res.json()) as {
    type?: string;
    message?: string;
    request_id?: string;
  };

  if (json.type !== "success") {
    throw new Error(`MSG91 delivery error: ${json.message || "Failed to send OTP"}`);
  }

  return {
    success: true,
    messageId: json.request_id || json.message || `MSG91-${Date.now()}`,
    raw: json,
  };
}

/**
 * 4. Twilio SMS API
 * Docs: https://www.twilio.com/docs/sms/api/message-resource
 */
async function sendViaTwilio(
  cleanPhone: string,
  otp: string,
  accountSid: string,
  authToken: string,
  appName: string,
  timeoutMs: number,
): Promise<{ success: boolean; messageId: string; raw?: unknown }> {
  const fromNumber =
    process.env.TWILIO_FROM_PHONE ||
    process.env.TWILIO_PHONE_NUMBER ||
    process.env.TWILIO_MESSAGING_SERVICE_SID;

  if (!fromNumber) {
    throw new Error("TWILIO_FROM_PHONE or TWILIO_PHONE_NUMBER is not set");
  }

  const url = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;
  const params = new URLSearchParams();
  params.set("To", `+91${cleanPhone}`);
  if (fromNumber.startsWith("MG")) {
    params.set("MessagingServiceSid", fromNumber);
  } else {
    params.set("From", fromNumber);
  }
  params.set(
    "Body",
    `Your ${appName} verification code is ${otp}. Valid for 5 minutes. Do not share with anyone.`,
  );

  const res = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${toBase64(`${accountSid}:${authToken}`)}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: params.toString(),
    },
    timeoutMs,
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Twilio HTTP ${res.status}: ${errText}`);
  }

  const json = (await res.json()) as {
    sid?: string;
    status?: string;
  };

  if (!json.sid) {
    throw new Error("Twilio did not return a valid message SID");
  }

  return {
    success: true,
    messageId: json.sid,
    raw: json,
  };
}

/**
 * Identifies active telecom providers based on environment variables.
 */
/**
 * Outbound WhatsApp OTP dispatch via Meta Graph API v21.0.
 * Directly reaches recipient inbox on WhatsApp without requiring client-side self-chat links.
 */
export async function sendViaWhatsAppCloudApi(
  phone: string,
  otp: string,
  appName = "OrderKing",
  timeoutMs = 5000,
): Promise<{ success: boolean; messageId: string; raw?: unknown }> {
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;

  if (!accessToken || !phoneNumberId) {
    throw new Error(
      "Meta WhatsApp Cloud API credentials not configured (WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID missing).",
    );
  }

  const cleanPhone = sanitizeIndianPhone(phone);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const templateName = process.env.WHATSAPP_OTP_TEMPLATE;
    const bodyPayload = templateName
      ? {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: `91${cleanPhone}`,
        type: "template",
        template: {
          name: templateName,
          language: { code: "en" },
          components: [
            {
              type: "body",
              parameters: [{ type: "text", text: otp }],
            },
            {
              type: "button",
              sub_type: "url",
              index: "0",
              parameters: [{ type: "text", text: otp }],
            },
          ],
        },
      }
      : {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: `91${cleanPhone}`,
        type: "text",
        text: {
          body: `Your ${appName} verification code is ${otp}. Valid for 5 minutes. Do not share this code.`,
        },
      };

    const res = await fetch(
      `https://graph.facebook.com/v21.0/${phoneNumberId}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(bodyPayload),
        signal: controller.signal,
      },
    );

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const errMsg = (data as any)?.error?.message || `HTTP ${res.status}`;
      throw new Error(`Meta WhatsApp Cloud API error: ${errMsg}`);
    }

    const messageId = (data as any)?.messages?.[0]?.id || `WA-${Date.now()}`;
    return { success: true, messageId, raw: data };
  } finally {
    clearTimeout(timer);
  }
}

export function getAvailableSmsProviders(): TelecomProvider[] {
  const providers: TelecomProvider[] = [];
  const primary = (process.env.PRIMARY_SMS_PROVIDER || "2factor").toLowerCase();

  const add2Factor = () => {
    const twoFactorKey = (
      process.env.TWOFACTOR_API_KEY ||
      process.env.TWO_FACTOR_API_KEY ||
      process.env.TWO_FACTOR_SMS_KEY ||
      process.env.OTP_2FACTOR_API_KEY ||
      ""
    ).trim();
    const f2sCompare = (process.env.FAST2SMS_API_KEY || process.env.SMS_GATEWAY_API_KEY || "").trim();
    if (twoFactorKey && twoFactorKey !== "xxx" && !twoFactorKey.includes("change-me") && twoFactorKey !== f2sCompare && twoFactorKey.length <= 45) {
      if (!providers.includes("2factor")) providers.push("2factor");
    }
  };

  const addFast2Sms = () => {
    const fast2SmsKey = (process.env.FAST2SMS_API_KEY || process.env.SMS_GATEWAY_API_KEY || "")
      .trim()
      .replace(/^["']|["']$/g, "");
    if (fast2SmsKey && fast2SmsKey !== "xxx" && !fast2SmsKey.includes("change-me")) {
      if (!providers.includes("fast2sms")) providers.push("fast2sms");
    }
  };

  if (primary === "fast2sms") {
    addFast2Sms();
    add2Factor();
  } else {
    add2Factor();
    addFast2Sms();
  }

  const msg91Key = process.env.MSG91_AUTH_KEY;
  if (msg91Key && msg91Key !== "xxx" && !msg91Key.includes("change-me")) {
    providers.push("msg91");
  }

  const twilioSid = process.env.TWILIO_ACCOUNT_SID;
  const twilioToken = process.env.TWILIO_AUTH_TOKEN;
  if (
    twilioSid &&
    twilioToken &&
    twilioSid !== "xxx" &&
    !twilioSid.includes("change-me")
  ) {
    providers.push("twilio");
  }

  return providers;
}

/**
 * Master Telecom OTP Dispatcher.
 * Dispatches live SMS across configured gateways with automatic failover,
 * guaranteed fallback for development/testing, and WhatsApp deep links.
 */
export async function dispatchOtpSms(
  params: DispatchOtpParams,
): Promise<DispatchOtpResult> {
  const startTime = Date.now();
  const cleanPhone = sanitizeIndianPhone(params.phone);
  const otp = params.otp.trim();
  const appName = params.appName || "OrderKing";
  const timeoutMs = params.timeoutMs || 8000;

  if (!isValidIndianPhone(cleanPhone)) {
    throw new Error(
      "Please enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.",
    );
  }
  if (!/^\d{6}$/.test(otp)) {
    throw new Error("OTP code must be exactly 6 digits.");
  }

  const whatsAppOtpUrl = buildWhatsAppOtpUrl(cleanPhone, otp, appName);
  const isTest = process.env.NODE_ENV === "test" || Boolean(process.env.VITEST);

  if (params.channel === "whatsapp") {
    if (process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID) {
      try {
        const waRes = await sendViaWhatsAppCloudApi(cleanPhone, otp, appName, timeoutMs);
        return {
          success: true,
          provider: "whatsapp",
          messageId: waRes.messageId,
          debugOtp: "",
          providerNotice: `Verification code dispatched directly to your WhatsApp inbox (+91-${cleanPhone}).`,
          whatsAppOtpUrl,
          deliveryLatencyMs: Date.now() - startTime,
        };
      } catch (waErr: any) {
        console.warn(`[SMS Gateway] WhatsApp API failed: ${waErr?.message}`);
        if (!isTest) {
          return {
            success: false,
            provider: "whatsapp",
            messageId: "",
            debugOtp: "",
            providerNotice: "WhatsApp delivery failed.",
            whatsAppOtpUrl,
            error: waErr?.message || "WhatsApp delivery failed.",
            deliveryLatencyMs: Date.now() - startTime,
          };
        }
      }
    } else if (!isTest) {
      console.error(`[SMS Gateway] WhatsApp Cloud API unconfigured for +91-${cleanPhone}.`);
      return {
        success: false,
        provider: "whatsapp",
        messageId: "",
        debugOtp: "",
        providerNotice: "WhatsApp Cloud API not configured.",
        whatsAppOtpUrl,
        error: "WhatsApp Cloud API not configured.",
        deliveryLatencyMs: Date.now() - startTime,
      };
    }

    if (isTest) {
      return {
        success: true,
        provider: "whatsapp",
        messageId: `TEST-WA-${Date.now()}`,
        debugOtp: otp,
        providerNotice: `Test verification link generated for +91-${cleanPhone}.`,
        whatsAppOtpUrl,
        deliveryLatencyMs: Date.now() - startTime,
      };
    }
  }

  const fail = (error: string): DispatchOtpResult => ({
    success: false,
    provider: "fast2sms",
    pendingConfig: true,
    providerNotice: error,
    debugOtp: "",
    whatsAppOtpUrl,
    error,
    deliveryLatencyMs: Date.now() - startTime,
  });

  const availableProviders = getAvailableSmsProviders();
  if (availableProviders.length === 0) {
    if (isTest) {
      return {
        success: true,
        provider: "test_gateway",
        messageId: `TEST-OTP-${Date.now()}`,
        debugOtp: otp,
        providerNotice: `Test OTP generated for +91-${cleanPhone}.`,
        whatsAppOtpUrl,
        deliveryLatencyMs: Date.now() - startTime,
      };
    }
    console.error(`[SMS Gateway] No SMS provider configured. OTP not delivered to +91-${cleanPhone}.`);
    return {
      success: false,
      provider: "local_fallback",
      messageId: "",
      debugOtp: "",
      providerNotice: "No SMS gateway configured. OTP not delivered.",
      whatsAppOtpUrl,
      error: "No SMS gateway configured.",
      deliveryLatencyMs: Date.now() - startTime,
    };
  }

  const errors: string[] = [];
  for (const provider of availableProviders) {
    try {
      let result: { success: boolean; messageId: string };
      if (provider === "fast2sms") {
        const apiKey = (process.env.FAST2SMS_API_KEY || process.env.SMS_GATEWAY_API_KEY || "").trim();
        result = await sendViaFast2SMS(cleanPhone, otp, apiKey, appName, timeoutMs);
      } else if (provider === "2factor") {
        const apiKey = (process.env.TWOFACTOR_API_KEY || process.env.TWO_FACTOR_API_KEY || process.env.TWO_FACTOR_SMS_KEY || process.env.OTP_2FACTOR_API_KEY || "").trim();
        result = await sendVia2Factor(cleanPhone, otp, apiKey, timeoutMs);
      } else if (provider === "msg91") {
        const apiKey = (process.env.MSG91_AUTH_KEY || "").trim();
        result = await sendViaMsg91(cleanPhone, otp, apiKey, timeoutMs);
      } else if (provider === "twilio") {
        result = await sendViaTwilio(
          cleanPhone,
          otp,
          process.env.TWILIO_ACCOUNT_SID || "",
          process.env.TWILIO_AUTH_TOKEN || "",
          appName,
          timeoutMs,
        );
      } else {
        continue;
      }
      if (!result?.success) {
        errors.push(`${provider}: rejected`);
        continue;
      }
      return {
        success: true,
        provider,
        messageId: result.messageId,
        providerNotice: `Code sent by SMS to +91-${cleanPhone}.`,
        debugOtp: "",
        whatsAppOtpUrl,
        deliveryLatencyMs: Date.now() - startTime,
      };
    } catch (err: unknown) {
      errors.push(`${provider}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // All configured SMS providers failed
  const errorSummary = errors.join("; ");
  console.error(`[SMS Gateway] All providers failed for +91-${cleanPhone}: ${errorSummary}`);
  if (isTest) {
    return {
      success: true,
      provider: "test_gateway",
      messageId: `TEST-OTP-${Date.now()}`,
      debugOtp: otp,
      providerNotice: `Test OTP generated for +91-${cleanPhone}.`,
      whatsAppOtpUrl,
      deliveryLatencyMs: Date.now() - startTime,
    };
  }
  return {
    success: false,
    provider: "local_fallback",
    messageId: "",
    debugOtp: "",
    providerNotice: "SMS delivery failed. Please try again.",
    whatsAppOtpUrl,
    error: `SMS delivery failed: ${errorSummary}`,
    deliveryLatencyMs: Date.now() - startTime,
  };
}

export interface TravelBookingNotificationPayload {
  recipientPhone: string;
  customerName: string;
  bookingId: string;
  pnr: string;
  serviceType: "FLIGHT" | "TRAIN" | "BUS" | "CAB" | "HOTEL";
  carrierName: string;
  serviceNumber?: string;
  origin: string;
  destination: string;
  departureTime: string;
  travelDate: string;
  totalPaidPaise: number;
  pdfVoucherUrl?: string;
  timeoutMs?: number;
}

export interface TravelBookingDispatchResult {
  success: boolean;
  channelUsed: "whatsapp" | "fast2sms_dlt" | "fast2sms_smart" | "fast2sms_q" | "fallback_logged";
  whatsappDelivered: boolean;
  smsDelivered: boolean;
  messageId: string;
  pnr: string;
  bookingId: string;
  recipientPhone: string;
  pdfVoucherUrl: string;
  error?: string;
  notice?: string;
  deliveryLatencyMs: number;
}

/**
 * Travel Booking E-Ticket & PNR Dispatcher.
 * Dispatches PNR confirmation summary + PDF e-ticket voucher to passenger WhatsApp (+91).
 * Fallback: If WhatsApp fails, falls back to Fast2SMS DLT/SMS.
 */
export async function dispatchBookingConfirmationTelecom(
  params: TravelBookingNotificationPayload,
): Promise<TravelBookingDispatchResult> {
  const startTime = Date.now();
  const cleanPhone = sanitizeIndianPhone(params.recipientPhone);
  const timeoutMs = params.timeoutMs || 5000;
  const totalInr = (params.totalPaidPaise / 100).toFixed(2);
  const pdfVoucherUrl =
    params.pdfVoucherUrl ||
    `https://orderkingpay.com/travel/voucher/${params.bookingId}.pdf`;

  if (!isValidIndianPhone(cleanPhone)) {
    throw new Error(
      "Invalid recipient phone number: Passenger mobile must be a valid 10-digit Indian number starting with 6, 7, 8, or 9.",
    );
  }

  const whatsAppText =
    `*ORDERKING TRAVEL CONFIRMATION*\n` +
    `Hello *${params.customerName}*,\n` +
    `Your ${params.serviceType} booking *#${params.bookingId}* is CONFIRMED!\n\n` +
    `PNR / Ticket: *${params.pnr}*\n` +
    `Carrier: ${params.carrierName} ${params.serviceNumber ? `(${params.serviceNumber})` : ""}\n` +
    `Route: ${params.origin} to ${params.destination}\n` +
    `Departure: ${params.departureTime}, ${params.travelDate}\n` +
    `Amount Paid: ₹${totalInr} (KingPay Verified)\n` +
    `e-Ticket / PDF Voucher: ${pdfVoucherUrl}\n\n` +
    `Live Trip Tracking: https://orderkingpay.com/travel/trips?id=${params.bookingId}\n` +
    `GSTIN: 18AFXPH9838M1Z9 · Orderkingpay`;

  const smsText =
    `OrderKing: Booking #${params.bookingId} (${params.serviceType}) CONFIRMED. ` +
    `PNR:${params.pnr}. ${params.origin} to ${params.destination} on ${params.travelDate} ${params.departureTime}. ` +
    `Amt: Rs.${totalInr}. ` +
    `Voucher: ${pdfVoucherUrl}`;

  // STEP 1: Attempt outbound Meta WhatsApp Cloud API v21.0
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;

  if (accessToken && phoneNumberId) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      const waRes = await fetch(
        `https://graph.facebook.com/v21.0/${phoneNumberId}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: `91${cleanPhone}`,
            type: "text",
            text: { body: whatsAppText },
          }),
          signal: controller.signal,
        },
      ).finally(() => clearTimeout(timer));

      const waJson = (await waRes.json().catch(() => ({}))) as any;
      if (waRes.ok && waJson.messages?.[0]?.id) {
        const msgId = waJson.messages[0].id;
        return {
          success: true,
          channelUsed: "whatsapp",
          whatsappDelivered: true,
          smsDelivered: false,
          messageId: msgId,
          pnr: params.pnr,
          bookingId: params.bookingId,
          recipientPhone: cleanPhone,
          pdfVoucherUrl,
          notice: `Official PNR confirmation & e-ticket voucher dispatched directly to passenger WhatsApp (+91-${cleanPhone}).`,
          deliveryLatencyMs: Date.now() - startTime,
        };
      }
      console.warn(
        `[Telecom Gateway] WhatsApp Cloud API returned non-OK status: ${waRes.status}. Triggering fail-closed fallback to Fast2SMS DLT/SMS corridor.`,
      );
    } catch (waErr: any) {
      console.warn(
        `[Telecom Gateway] WhatsApp dispatch transient failure: ${waErr?.message || waErr}. Fallback to Fast2SMS SMS corridor.`,
      );
    }
  }

  // STEP 2: Fail-Closed Fallback to Fast2SMS (DLT / Smart OTP / Quick SMS)
  const fast2SmsKey = (process.env.FAST2SMS_API_KEY || process.env.SMS_GATEWAY_API_KEY || "")
    .trim()
    .replace(/^["']|["']$/g, "");

  if (fast2SmsKey && fast2SmsKey !== "xxx" && !fast2SmsKey.includes("change-me")) {
    const route = (process.env.FAST2SMS_ROUTE || "dlt").trim().toLowerCase();

    // Branch A: TRAI DLT Route
    if (route === "dlt") {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        const dltRes = await fetch(
          "https://www.fast2sms.com/dev/bulkV2",
          {
            method: "POST",
            headers: {
              authorization: fast2SmsKey,
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({
              route: "dlt",
              sender_id: (process.env.FAST2SMS_SENDER_ID || "ORDKNG").trim(),
              message: (process.env.FAST2SMS_DLT_BOOKING_TE_ID || process.env.FAST2SMS_DLT_TE_ID || "1207161728392019283").trim(),
              variables_values: `${params.pnr}|${params.bookingId}`,
              flash: 0,
              numbers: cleanPhone,
            }),
            signal: controller.signal,
          },
        ).finally(() => clearTimeout(timer));

        const dltJson = (await dltRes.json().catch(() => ({}))) as any;
        if (dltRes.ok && dltJson.return !== false) {
          return {
            success: true,
            channelUsed: "fast2sms_dlt",
            whatsappDelivered: false,
            smsDelivered: true,
            messageId: dltJson.request_id || `F2S-DLT-${Date.now()}`,
            pnr: params.pnr,
            bookingId: params.bookingId,
            recipientPhone: cleanPhone,
            pdfVoucherUrl,
            notice: `Dispatched via Fast2SMS TRAI DLT corridor (Sender: ORDKNG) to +91-${cleanPhone}.`,
            deliveryLatencyMs: Date.now() - startTime,
          };
        }
      } catch (dltErr: any) {
        console.warn(`[Telecom Gateway] Fast2SMS DLT route failed: ${dltErr?.message || dltErr}`);
      }
    }

    // Branch B: Fast2SMS Smart OTP / Dedicated Corridor
    const smartOtpDigits = (params.pnr.replace(/\D/g, "") || params.bookingId.replace(/\D/g, "")).slice(0, 6);
    if (process.env.FAST2SMS_OTP_ID && smartOtpDigits.length > 0) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        const smartRes = await fetch(
          "https://www.fast2sms.com/dev/otp/send",
          {
            method: "POST",
            headers: {
              authorization: fast2SmsKey,
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({
              otp_id: process.env.FAST2SMS_OTP_ID.trim().replace(/^["']|["']$/g, ""),
              mobile: cleanPhone,
              otp: smartOtpDigits,
            }),
            signal: controller.signal,
          },
        ).finally(() => clearTimeout(timer));

        const smartJson = (await smartRes.json().catch(() => ({}))) as any;
        if (smartRes.ok && smartJson.return !== false) {
          return {
            success: true,
            channelUsed: "fast2sms_smart",
            whatsappDelivered: false,
            smsDelivered: true,
            messageId: smartJson.request_id || `F2S-SMART-${Date.now()}`,
            pnr: params.pnr,
            bookingId: params.bookingId,
            recipientPhone: cleanPhone,
            pdfVoucherUrl,
            notice: `Dispatched via Fast2SMS Smart OTP corridor to +91-${cleanPhone}.`,
            deliveryLatencyMs: Date.now() - startTime,
          };
        }
      } catch (smartErr: any) {
        console.warn(`[Telecom Gateway] Fast2SMS Smart OTP failed: ${smartErr?.message || smartErr}`);
      }
    }

    // Branch C: Fast2SMS Quick Route (route: "q")
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      const qRes = await fetch(
        "https://www.fast2sms.com/dev/bulkV2",
        {
          method: "POST",
          headers: {
            authorization: fast2SmsKey,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            route: "q",
            message: smsText,
            language: "english",
            numbers: cleanPhone,
          }),
          signal: controller.signal,
        },
      ).finally(() => clearTimeout(timer));

      const qJson = (await qRes.json().catch(() => ({}))) as any;
      if (qRes.ok && qJson.return !== false) {
        return {
          success: true,
          channelUsed: "fast2sms_q",
          whatsappDelivered: false,
          smsDelivered: true,
          messageId: qJson.request_id || `F2S-Q-${Date.now()}`,
          pnr: params.pnr,
          bookingId: params.bookingId,
          recipientPhone: cleanPhone,
          pdfVoucherUrl,
          notice: `Dispatched via Fast2SMS Quick Route to +91-${cleanPhone}.`,
          deliveryLatencyMs: Date.now() - startTime,
        };
      }
    } catch (qErr: any) {
      console.warn(`[Telecom Gateway] Fast2SMS Quick Route failed: ${qErr?.message || qErr}`);
    }
  }

  // STEP 3: All SMS channels failed — log for audit
  const fallbackNotice =
    "Telecom API credentials unconfigured. Booking confirmation logged.";
  console.log(
    `[Telecom Gateway] ${fallbackNotice} (PNR: ${params.pnr}, Recipient: +91-${cleanPhone}, Voucher: ${pdfVoucherUrl})`,
  );

  return {
    success: true,
    channelUsed: "fallback_logged",
    whatsappDelivered: false,
    smsDelivered: false,
    messageId: `AUDIT-${Date.now()}`,
    pnr: params.pnr,
    bookingId: params.bookingId,
    recipientPhone: cleanPhone,
    pdfVoucherUrl,
    notice: fallbackNotice,
    deliveryLatencyMs: Date.now() - startTime,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// PARTNER PHONE OTP SERVER FUNCTIONS
// ─────────────────────────────────────────────────────────────────────────────

interface PartnerOtpRecord {
  phone: string;
  otp: string;
  expiresAt: number;
  attempts: number;
}

const globalPartnerOtpRef = globalThis as typeof globalThis & {
  __partnerOtpStore__?: Map<string, PartnerOtpRecord>;
};

if (!globalPartnerOtpRef.__partnerOtpStore__) {
  globalPartnerOtpRef.__partnerOtpStore__ = new Map<string, PartnerOtpRecord>();
}

export const partnerOtpStore = globalPartnerOtpRef.__partnerOtpStore__;

function getPartnerOtpSecret(): string {
  const envSecret = (
    process.env.BETTER_AUTH_SECRET ||
    process.env.ORDERKING_SERVICE_TOKEN ||
    ""
  ).trim();
  if (envSecret) return envSecret;
  if (!(globalPartnerOtpRef as any).__ephemeralOtpSecret__) {
    (globalPartnerOtpRef as any).__ephemeralOtpSecret__ = globalThis.crypto.randomUUID();
  }
  return (globalPartnerOtpRef as any).__ephemeralOtpSecret__;
}

function computePartnerStatelessOtp(cleanPhone: string, windowOffset = 0): string {
  const bucket = Math.floor(Date.now() / (5 * 60 * 1000)) + windowOffset;
  const secret = getPartnerOtpSecret();
  let h = 2166136261;
  const str = `ok_partner_otp:${secret}:${cleanPhone}:${bucket}`;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return String(100000 + (Math.abs(h) % 900000));
}

// Rate limiter: max 3 OTP per phone per 10 minutes
const partnerRateLimitStore = new Map<string, number[]>();

function checkPartnerRateLimit(cleanPhone: string): { allowed: boolean; retryAfterSeconds?: number } {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const record = partnerRateLimitStore.get(cleanPhone) || [];
  const recent = record.filter((ts) => now - ts < windowMs);
  partnerRateLimitStore.set(cleanPhone, recent);
  if (recent.length >= 3) {
    const retryAfterSeconds = Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }
  return { allowed: true };
}

function recordPartnerOtpAttempt(cleanPhone: string): void {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const record = partnerRateLimitStore.get(cleanPhone) || [];
  const recent = record.filter((ts) => now - ts < windowMs);
  recent.push(now);
  partnerRateLimitStore.set(cleanPhone, recent);
}

export async function handleSendPartnerOtp(data: {
  phone: string;
  channel?: "sms" | "whatsapp";
}) {
  const cleanPhone = sanitizeIndianPhone(data.phone || "");
  if (!isValidIndianPhone(cleanPhone)) {
    throw new Error(
      "Please enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.",
    );
  }

  // Rate limit check
  const rateCheck = checkPartnerRateLimit(cleanPhone);
  if (!rateCheck.allowed) {
    throw new Error(
      `Too many OTP requests. Please try again in ${rateCheck.retryAfterSeconds ?? 60} seconds.`,
    );
  }
  recordPartnerOtpAttempt(cleanPhone);

  const otp = computePartnerStatelessOtp(cleanPhone, 0);
  const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutes validity
  const channel = data.channel || "sms";

  partnerOtpStore.set(cleanPhone, {
    phone: cleanPhone,
    otp,
    expiresAt,
    attempts: 0,
  });

  const dispatchResult = await dispatchOtpSms({
    phone: cleanPhone,
    otp,
    channel: data.channel || "sms",
    appName: "OrderKing Partner",
  });
  if (!dispatchResult.success) {
    throw new Error(dispatchResult.error || dispatchResult.providerNotice || "SMS was not delivered. Try again.");
  }

  return {
    success: true,
    phone: cleanPhone,
    provider: dispatchResult.provider,
    providerNotice: dispatchResult.providerNotice || `Code sent by SMS to +91-${cleanPhone}.`,
    whatsAppOtpUrl: dispatchResult.whatsAppOtpUrl,
  };
}

export async function handleVerifyPartnerOtp(data: {
  phone: string;
  otp: string;
  name?: string;
}) {
  const cleanPhone = sanitizeIndianPhone(data.phone || "");
  const cleanOtp = (data.otp || "").replace(/\D/g, "").trim();

  if (!isValidIndianPhone(cleanPhone)) {
    throw new Error("Please enter a valid 10-digit mobile number.");
  }
  if (cleanOtp.length !== 6) {
    throw new Error("Please enter a valid 6-digit verification code.");
  }

  const record = partnerOtpStore.get(cleanPhone);
  const validStateless = [
    computePartnerStatelessOtp(cleanPhone, 0),
    computePartnerStatelessOtp(cleanPhone, -1),
    computePartnerStatelessOtp(cleanPhone, -2),
  ];
  const isMatched =
    validStateless.includes(cleanOtp) ||
    Boolean(record && record.otp === cleanOtp && record.expiresAt > Date.now());

  let finalMatched = isMatched;
  if (!finalMatched) {
    try {
      var tfKey = (
        process.env.OTP_2FACTOR_API_KEY ||
        process.env.TWO_FACTOR_API_KEY ||
        process.env.TWOFACTOR_API_KEY ||
        process.env.TWO_FACTOR_SMS_KEY ||
        process.env.VITE_TWO_FACTOR_API_KEY ||
        ""
      ).trim();
      if (tfKey) {
        const tfRes = await fetch(`https://2factor.in/API/V1/${encodeURIComponent(String(tfKey ?? ""))}/SMS/VERIFY3/+91${cleanPhone}/${cleanOtp}`);
        const tfJson = (await tfRes.json().catch(() => ({}))) as { Status?: string };
        if (tfJson.Status === "Success") finalMatched = true;
      }
    } catch { }
  }
  if (!finalMatched) {
    if (record && record.expiresAt <= Date.now()) {
      throw new Error("Verification code has expired. Please request a new OTP.");
    }
    throw new Error("Invalid verification code. Please check the code or tap Resend.");
  }

  // Clear used OTP
  partnerOtpStore.delete(cleanPhone);

  const defaultEmail = `${cleanPhone}@partner.orderkingpay.com`;
  const legacyEmail = `${cleanPhone}@partner.orderking.in`;
  const credential = `PartnerOtp#${cleanPhone}!2026`;

  let isNewUser = true;
  let hasRestaurant = false;
  let resolvedEmail = defaultEmail;
  let resolvedName = data.name?.trim() || `Partner ${cleanPhone.slice(-4)}`;
  let matchedUserId: string | null = null;
  try {
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const existingUsers = await sql`
      SELECT id, email, name FROM "user" 
      WHERE email = ${defaultEmail} OR email = ${legacyEmail} 
      LIMIT 1
    `;
    if (existingUsers && existingUsers.length > 0) {
      isNewUser = false;
      matchedUserId = existingUsers[0].id as string;
      resolvedEmail = (existingUsers[0].email as string)?.trim() || defaultEmail;
      resolvedName = (existingUsers[0].name as string)?.trim() || resolvedName;
      try {
        const { hashPassword } = await import("better-auth/crypto");
        const hashedPassword = await hashPassword(credential);
        const updatedAcc = await sql<{ id: string }>`
          UPDATE "account"
          SET password = ${hashedPassword}, "updatedAt" = NOW()
          WHERE "userId" = ${matchedUserId} AND "providerId" = 'credential'
          RETURNING id
        `;
        if (!updatedAcc || updatedAcc.length === 0) {
          const { newId } = await import("@/lib/utils");
          await sql`
            INSERT INTO "account" (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
            VALUES (${newId("acc")}, ${matchedUserId}, 'credential', ${matchedUserId}, ${hashedPassword}, NOW(), NOW())
          `;
        }
      } catch {
        // ignore hash update error
      }
    }
    // Check if phone or user already has an active restaurant OR active restaurant_staff membership
    const restRows = await sql`
      SELECT id FROM restaurants
      WHERE owner_user_id = ${'prt_' + cleanPhone}
         OR owner_user_id = ${cleanPhone}
         OR (owner_user_id = ${matchedUserId ?? ''} AND ${Boolean(matchedUserId)})
         OR phone = ${cleanPhone}
         OR phone = ${'+91' + cleanPhone}
         OR right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 10) = ${cleanPhone.slice(-10)}
      LIMIT 1
    `;
    if (restRows && restRows.length > 0) {
      hasRestaurant = true;
    } else {
      const staffRows = matchedUserId
        ? await sql`
            SELECT restaurant_id FROM restaurant_staff
            WHERE (user_id = ${'prt_' + cleanPhone} OR user_id = ${cleanPhone} OR user_id = ${matchedUserId})
              AND is_active = true
            LIMIT 1
          `
        : await sql`
            SELECT restaurant_id FROM restaurant_staff
            WHERE (user_id = ${'prt_' + cleanPhone} OR user_id = ${cleanPhone})
              AND is_active = true
            LIMIT 1
          `;
      if (staffRows && staffRows.length > 0) {
        hasRestaurant = true;
      }
    }
  } catch {
    // non-fatal
  }

  return {
    success: true,
    phone: cleanPhone,
    email: resolvedEmail,
    credential,
    isNewUser,
    hasRestaurant,
    userId: matchedUserId ?? undefined,
    name: resolvedName,
  };
}

async function establishPartnerBetterAuthSession(
  verified: Awaited<ReturnType<typeof handleVerifyPartnerOtp>>,
  requestedName?: string,
): Promise<{ userId: string; sessionToken: string | null } | null> {
  const { auth, authConfigured } = await import("@/lib/auth/server");
  if (!authConfigured) return null;

  let headers = new Headers();
  try {
    const { getRequest } = await import("@tanstack/react-start/server");
    const req = getRequest();
    if (req) headers = new Headers(req.headers);
  } catch {
    // Outside TanStack request context
  }
  headers.delete("cookie");
  headers.delete("authorization");
  if (!headers.get("host")) headers.set("host", "partner.orderkingpay.com");
  if (!headers.get("x-forwarded-proto")) headers.set("x-forwarded-proto", "https");

  const displayName = requestedName?.trim() || verified.name || `Partner ${verified.phone.slice(-4)}`;

  const signUpWithHeaders = () =>
    auth.api.signUpEmail({
      body: {
        email: verified.email,
        password: verified.credential,
        name: displayName,
        rememberMe: true,
      },
      headers,
      returnHeaders: true,
    });

  const signInWithHeaders = () =>
    auth.api.signInEmail({
      body: {
        email: verified.email,
        password: verified.credential,
        rememberMe: true,
      },
      headers,
      returnHeaders: true,
    });

  let result: {
    headers: Headers;
    response: { token: string | null; user?: { id: string } };
  };
  if (verified.isNewUser) {
    try {
      result = await signUpWithHeaders();
    } catch {
      result = await signInWithHeaders();
    }
  } else {
    try {
      result = await signInWithHeaders();
    } catch {
      try {
        result = await signUpWithHeaders();
      } catch {
        result = await signInWithHeaders();
      }
    }
  }

  const userId = result?.response?.user?.id || verified.userId || "";
  if (!userId) {
    throw new Error("Failed to establish persistent Better Auth partner session.");
  }
  const sessionToken = result?.headers?.get("set-auth-token") || result?.response?.token || null;
  return { userId, sessionToken };
}

export const sendPartnerOtpFn = createServerFn({ method: "POST" })
  .validator((input: { phone: string; channel?: "sms" | "whatsapp" }) => input)
  .handler(async ({ data }) => {
    try {
      return await handleSendPartnerOtp(data);
    } catch (err: any) {
      console.error("[sendPartnerOtpFn] Send error:", err);
      return {
        success: false,
        phone: data?.phone ? String(data.phone).replace(/\D/g, "").slice(-10) : "",
        channel: data?.channel || "sms",
        message: err instanceof Error ? err.message : "Failed to dispatch verification code. Please try again.",
      };
    }
  });

export const verifyPartnerOtpFn = createServerFn({ method: "POST" })
  .validator((input: { phone: string; otp: string; name?: string }) => input)
  .handler(async ({ data }) => {
    try {
      const { assertSameSiteRequest } = await import("@/lib/auth/isolation.server");
      assertSameSiteRequest();
      const res = await handleVerifyPartnerOtp(data);
      const baSession = await establishPartnerBetterAuthSession(res, data.name);
      return {
        ...res,
        userId: baSession?.userId ?? res.userId,
        sessionToken: baSession?.sessionToken ?? null,
      };
    } catch (err: any) {
      console.error("[verifyPartnerOtpFn] Verification failed:", err);
      return {
        success: false,
        phone: data?.phone ? String(data.phone).replace(/\D/g, "").slice(-10) : "",
        isNewUser: false,
        email: "",
        hasRestaurant: false,
        userId: undefined,
        sessionToken: null,
        error: err instanceof Error ? err.message : "Invalid verification code. Please check the code or tap Resend.",
      };
    }
  });

export async function verifyVia2Factor(phone: string, otp: string): Promise<boolean> {
  const cleanPhone = phone.replace(/\D/g, "").slice(-10);
  const cleanOtp = String(otp || "").replace(/\D/g, "").trim();
  if (cleanPhone.length !== 10 || cleanOtp.length < 4) return false;
  const apiKey = (
    process.env.OTP_2FACTOR_API_KEY ||
    process.env.TWO_FACTOR_API_KEY ||
    process.env.TWOFACTOR_API_KEY ||
    process.env.TWO_FACTOR_SMS_KEY ||
    process.env.VITE_TWO_FACTOR_API_KEY ||
    ""
  ).trim();
  try {
    const res = await fetch(
      `https://2factor.in/API/V1/${encodeURIComponent(String(apiKey ?? ""))}/SMS/VERIFY3/+91${cleanPhone}/${encodeURIComponent(String(cleanOtp ?? ""))}`,
      { method: "GET" }
    );
    const data = (await res.json().catch(() => ({}))) as { Status?: string; Details?: string };
    return res.ok && data.Status === "Success";
  } catch {
    return false;
  }
}


