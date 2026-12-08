import { platformConfig } from "@/lib/platform-config";
import type { NotificationPayload } from "@/lib/contracts";
import { formatINR } from "@/lib/money";

export type ChannelStatus = {
  channel: "in_app" | "push" | "sms" | "whatsapp" | "email";
  connected: boolean;
  provider: string;
};

export function notificationChannelStatus(): ChannelStatus[] {
  const hasWhatsapp = Boolean(
    process.env.WHATSAPP_ACCESS_TOKEN?.trim() && process.env.WHATSAPP_PHONE_NUMBER_ID?.trim()
  );
  const hasSms = Boolean(
    process.env.FAST2SMS_API_KEY?.trim() ||
      process.env.TWOFACTOR_API_KEY?.trim() ||
      process.env.OTP_2FACTOR_API_KEY?.trim()
  );
  const hasEmail = Boolean(
    process.env.RESEND_API_KEY?.trim() || process.env.SMTP_HOST?.trim()
  );
  return [
    { channel: "in_app", connected: true, provider: "platform" },
    {
      channel: "whatsapp",
      connected: hasWhatsapp,
      provider:
        platformConfig.notifications.whatsappProvider || (hasWhatsapp ? "whatsapp_cloud" : "unconfigured"),
    },
    {
      channel: "sms",
      connected: hasSms,
      provider:
        platformConfig.notifications.smsProvider || (hasSms ? "sms_gateway" : "unconfigured"),
    },
    {
      channel: "email",
      connected: hasEmail,
      provider: hasEmail
        ? process.env.RESEND_API_KEY?.trim()
          ? "resend"
          : "smtp"
        : "unconfigured",
    },
    {
      channel: "push",
      connected: false,
      provider: platformConfig.notifications.pushProvider || "unconfigured",
    },
  ];
}

/**
 * King AI Communications Engine: WhatsApp Shift Report Payload
 * Contains Daily P&L, 9(5) GST remitted, Net Payout, Order Count.
 */
export type WhatsappShiftReportPayload = {
  restaurantId: string;
  restaurantName: string;
  destinationPhone: string;
  date: string;
  orderCount: number;
  grossSalesPaise: number;
  netPayoutPaise: number;
  gst95Paise: number;
  commissionPaise: number;
};

/**
 * King AI Communications Engine: SMS Kitchen Emergency Alert Payload
 * Contains kitchen throttle alerts, critical stockout, and surge pauses.
 */
export type SmsKitchenEmergencyPayload = {
  restaurantId: string;
  restaurantName: string;
  destinationPhone: string;
  alertType: "KITCHEN_THROTTLE" | "CRITICAL_STOCKOUT" | "SURGE_PAUSE" | "SLA_BREACH";
  details: string;
};

/**
 * King AI Communications Engine: Email Tax Document Payload
 * Delivers monthly GST Tax Invoices and quarterly Form 16A TDS certificates.
 */
export type EmailTaxDocumentPayload = {
  restaurantId: string;
  restaurantName: string;
  destinationEmail: string;
  documentType: "TAX_INVOICE" | "FORM_16A" | "MONTHLY_STATEMENT";
  period: string;
  gstin?: string;
  pan?: string;
  totalGrossPaise?: number;
  netPayablePaise?: number;
  tdsPaise?: number;
  tcsPaise?: number;
  downloadUrl?: string;
};

export function buildWhatsappShiftReportMessage(data: WhatsappShiftReportPayload): string {
  const gross = formatINR(data.grossSalesPaise);
  const net = formatINR(data.netPayoutPaise);
  const gst = formatINR(data.gst95Paise);
  const comm = formatINR(data.commissionPaise);

  return [
    `*[King AI Shift Report]* ${data.restaurantName}`,
    `Shift Date: ${data.date}`,
    `────────────────────`,
    `Orders Delivered: ${data.orderCount} orders`,
    `Daily Gross Sales: ${gross}`,
    `Food GST Remitted (Sec 9(5)): ${gst} (5%)`,
    `Order King Commission: ${comm}`,
    `Accrued Net Payout: ${net}`,
    `────────────────────`,
    `Shift closed. Net payout scheduled for direct NEFT/IMPS bank transfer.`,
  ].join("\n");
}

export function buildSmsKitchenEmergencyMessage(data: SmsKitchenEmergencyPayload): string {
  return `[URGENT KITCHEN ALERT - King AI] ${data.restaurantName}: ${data.alertType} - ${data.details}. Immediate chef/manager action required. View live KDS: https://${platformConfig.brand.domain}/orders`;
}

export function buildEmailTaxInvoiceMessage(data: EmailTaxDocumentPayload): { subject: string; body: string } {
  const docTitle =
    data.documentType === "TAX_INVOICE"
      ? "Monthly GST Tax Invoice & Sec 9(5) Statement"
      : data.documentType === "FORM_16A"
        ? "Quarterly TDS Certificate (Form 16A - Sec 194-O)"
        : "Monthly Settlement & Reconciliation Statement";

  const gross = formatINR(data.totalGrossPaise ?? 0);
  const net = formatINR(data.netPayablePaise ?? 0);
  const tds = formatINR(data.tdsPaise ?? 0);
  const tcs = formatINR(data.tcsPaise ?? 0);

  const subject = `[Order King Finance] ${docTitle} - ${data.restaurantName} (${data.period})`;
  const body = [
    `Dear ${data.restaurantName} Hospitality & Accounts Team,`,
    ``,
    `Your ${docTitle} for the period ${data.period} is ready.`,
    ``,
    `Restaurant: ${data.restaurantName}`,
    `PAN: ${data.pan ?? "Recorded on file"}`,
    `GSTIN: ${data.gstin ?? "Recorded on file (optional for turnover < ₹20L)"}`,
    `Period: ${data.period}`,
    `Gross Order Value: ${gross}`,
    `TDS Deducted (Sec 194-O): ${tds}`,
    `TCS Collected (Sec 52): ${tcs}`,
    `Net Disbursed Payable: ${net}`,
    ``,
    `This is a digitally signed computer-generated document under Section 9(5) CGST Act, 2017 and Section 194-O of the Income Tax Act, 1961.`,
    ``,
    `View and download your official statement: https://${platformConfig.brand.domain}/settlements`,
    ``,
    `Warm regards,`,
    `Order King Finance & Partner Relations`,
  ].join("\n");

  return { subject, body };
}

/**
 * Dispatch an automated WhatsApp Shift Report via King AI Communications Engine.
 */
export async function dispatchKingAiWhatsappShiftReport(
  payload: WhatsappShiftReportPayload,
): Promise<{ success: boolean; channel: "whatsapp"; summary: string }> {
  const message = buildWhatsappShiftReportMessage(payload);
  const token = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  if (!token || !phoneNumberId) {
    return {
      success: false,
      channel: "whatsapp",
      summary: `WhatsApp Cloud API is not configured. Shift summary for ${payload.destinationPhone} (${payload.orderCount} orders, Net ${formatINR(payload.netPayoutPaise)}) was recorded in the in-app notification feed only.`,
    };
  }
  const cleanDigits = payload.destinationPhone.replace(/\D/g, "");
  const to = cleanDigits.length === 10 ? `91${cleanDigits}` : cleanDigits;
  const res = await fetch(`https://graph.facebook.com/v20.0/${phoneNumberId}/messages`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: { body: message },
    }),
  });
  if (!res.ok) {
    return {
      success: false,
      channel: "whatsapp",
      summary: `WhatsApp delivery failed (HTTP ${res.status}) for ${payload.destinationPhone}.`,
    };
  }
  return {
    success: true,
    channel: "whatsapp",
    summary: `King AI WhatsApp shift report sent to ${payload.destinationPhone} (${payload.orderCount} orders, Net ${formatINR(payload.netPayoutPaise)}).`,
  };
}
export const dispatchUmarOsWhatsappShiftReport = dispatchKingAiWhatsappShiftReport;

/**
 * Dispatch an urgent SMS Kitchen Emergency Alert via King AI priority gateway.
 */
export async function dispatchKingAiSmsEmergency(
  payload: SmsKitchenEmergencyPayload,
): Promise<{ success: boolean; channel: "sms"; summary: string }> {
  const message = buildSmsKitchenEmergencyMessage(payload);
  const fast2smsKey = process.env.FAST2SMS_API_KEY?.trim();
  if (!fast2smsKey) {
    return {
      success: false,
      channel: "sms",
      summary: `SMS gateway key not configured. Alert (${payload.alertType}) logged to in-app feed only for ${payload.destinationPhone}.`,
    };
  }
  const cleanPhone = payload.destinationPhone.replace(/\D/g, "").slice(-10);
  const res = await fetch("https://www.fast2sms.com/dev/bulkV2", {
    method: "POST",
    headers: {
      authorization: fast2smsKey,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      route: "q",
      message,
      language: "english",
      flash: 0,
      numbers: cleanPhone,
    }),
  });
  if (!res.ok) {
    return {
      success: false,
      channel: "sms",
      summary: `SMS gateway HTTP ${res.status} while alerting ${payload.destinationPhone}.`,
    };
  }
  return {
    success: true,
    channel: "sms",
    summary: `King AI SMS emergency alert dispatched to ${payload.destinationPhone} (${payload.alertType}).`,
  };
}
export const dispatchUmarOsSmsEmergency = dispatchKingAiSmsEmergency;

/**
 * Dispatch an Email Tax Invoice or Form 16A Statement via King AI mailer.
 */
export async function dispatchKingAiEmailTaxDocument(
  payload: EmailTaxDocumentPayload,
): Promise<{ success: boolean; channel: "email"; summary: string }> {
  const { subject, body } = buildEmailTaxInvoiceMessage(payload);
  const resendKey = process.env.RESEND_API_KEY?.trim();
  if (!resendKey) {
    return {
      success: false,
      channel: "email",
      summary: `Email transport not configured. ${payload.documentType === "TAX_INVOICE" ? "Tax invoice" : payload.documentType === "FORM_16A" ? "Form 16A TDS certificate" : "Monthly statement"} for ${payload.period} logged to in-app feed for ${payload.destinationEmail}.`,
    };
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: `Bearer ${resendKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      from: process.env.MAIL_FROM || `Order King Finance <finance@${platformConfig.brand.domain}>`,
      to: [payload.destinationEmail],
      subject,
      text: body,
    }),
  });
  if (!res.ok) {
    return {
      success: false,
      channel: "email",
      summary: `Email dispatch failed (HTTP ${res.status}) for ${payload.destinationEmail}.`,
    };
  }
  return {
    success: true,
    channel: "email",
    summary: `${payload.documentType === "TAX_INVOICE" ? "Tax invoice" : payload.documentType === "FORM_16A" ? "Form 16A TDS certificate" : "Monthly statement"} emailed to ${payload.destinationEmail} for period ${payload.period}.`,
  };
}
export const dispatchUmarOsEmailTaxDocument = dispatchKingAiEmailTaxDocument;

/**
 * Deliver a notification across configured King AI channels.
 */
export async function deliverNotification(
  insertInApp: (payload: NotificationPayload) => Promise<void>,
  payload: NotificationPayload,
): Promise<{ delivered: string[]; skipped: ChannelStatus[] }> {
  const status = notificationChannelStatus();
  const delivered: string[] = [];
  const skipped: ChannelStatus[] = [];

  for (const ch of payload.channels) {
    const st = status.find((s) => s.channel === ch);
    if (!st || !st.connected) {
      if (st) skipped.push(st);
      continue;
    }
    if (ch === "in_app") {
      await insertInApp(payload);
      delivered.push(ch);
    } else {
      // External channels require a destination contact and explicit provider dispatch call;
      // never mark them delivered without executing an actual API request.
      skipped.push({
        channel: ch,
        connected: false,
        provider: `${st.provider}:not_dispatched`,
      });
    }
  }
  return { delivered, skipped };
}
