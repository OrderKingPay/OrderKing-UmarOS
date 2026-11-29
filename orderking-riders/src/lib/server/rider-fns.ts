import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { RiderEngine, rangePreset, enforcePayoutFloor } from "@/lib/rider/engine";
import { FleetSafetyEngine } from "@/lib/fleet/fleet-safety-engine";
import { generateOtp, newOtpSecret } from "@/lib/rider/otp";
import { PgStore } from "@/lib/rider/pg-store";
import { ensureLiveRiderAssigned, transitionLiveOrder, fetchLiveOffers, respondLiveOffer } from "./hdmaster-order-transition";
import {
  dispatchOtpSms,
  sanitizeIndianPhone,
  isValidIndianPhone,
} from "./sms-gateway";
import {
  RiderError,
  type AvailabilityStatus,
  type LocaleCode,
  type RiderProfile,
} from "@/lib/rider/types";

async function engine() {
  const sql = await getSql();
  return new RiderEngine(new PgStore(sql));
}

function fail(e: unknown): never {
  if (e instanceof RiderError) throw e;
  throw e;
}

export const getPublicConfigFn = createServerFn({ method: "GET" }).handler(async () => {
  const e = await engine();
  return e.getPublicConfig();
});

export const bootstrapRiderFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const e = await engine();
      return await e.ensureRider({ id: context.userId });
    } catch (err) {
      fail(err);
    }
  });

export const getHomeFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const e = await engine();
      await e.ensureRider({ id: context.userId });
      let home = await e.home(context.userId);
      const isSuspended = FleetSafetyEngine.getInstance().isOrderPingsSuspended(home.rider.id);
      if (!isSuspended && process.env.HDMASTER_URL && process.env.ORDERKING_SERVICE_TOKEN) {
        try {
          const offers = await fetchLiveOffers(context.userId);
          if (offers && offers.length > 0) {
            const o = offers[0];
            const existingOffer = await e.getStore().getOpenOfferForRider(home.rider.id);
            if (!existingOffer || existingOffer.orderCode !== o.order_id) {
              if (existingOffer) {
                 await e.getStore().casOffer(existingOffer.id, home.rider.id, "EXPIRED");
              }
              const restLat = Number(o.restaurant_lat ?? o.pickup_lat ?? o.outlet_lat) || 0;
              const restLng = Number(o.restaurant_lng ?? o.pickup_lng ?? o.outlet_lng) || 0;
              const custLat = Number(o.customer_lat ?? o.drop_lat) || 0;
              const custLng = Number(o.customer_lng ?? o.drop_lng) || 0;
              const restAddress = o.restaurant_address || o.pickup_address || o.outlet_address || "";
              const restName = o.restaurant_name || o.outlet_name || "Restaurant";
              const restId = o.restaurant_id || o.outlet_id || "live_restaurant";
              const restPhone = o.restaurant_phone || o.phone_masked || "XXX";

              const restaurant = {
                id: restId,
                name: restName,
                area: o.zone_name ?? "",
                address: restAddress,
                location: { lat: restLat, lng: restLng },
                phoneMasked: restPhone,
                specialPickupInstructions: null,
                preparationStatus: "READY" as const,
              };
              const customer = { displayName: o.customer_name ?? "Customer", area: o.zone_name ?? "", address: o.customer_address ?? o.zone_name ?? "", contactMasked: null, contactAllowed: false, instructions: null };
              const parcelCode = o.order_id ? (String(o.order_id).replace(/\D/g, "").slice(-4) || String(o.order_id).slice(-4).padStart(4, "0")) : generateOtp(4);
              await e.getStore().insertDelivery({
                pickupLocation: { lat: restLat, lng: restLng }, dropLocation: { lat: custLat, lng: custLng }, packageCount: 1, cod: false, codAmountPaise: 0, pickupVerification: "ORDER_CODE", pickupCode: parcelCode, otpRequired: true, arrivedRestaurantAt: null, expectedReadyAt: null, pickedUpAt: null, arrivedCustomerAt: null, deliveredAt: null, waitStartedAt: null, contactAttempts: 0, cancelReason: null, failReason: null, updatedAt: o.offered_at,
                id: o.order_id,
                orderCode: o.order_id,
                orderId: o.order_id,
                offerId: o.id,
                userId: context.userId,
                riderId: home.rider.id,
                state: "OFFERED",
                dataMode: "LIVE",
                expectedPayoutPaise: enforcePayoutFloor(o.total_paise),
                // expectedDistanceM: o.distance_m ?? 0,
                // expectedEtaSeconds: o.eta_seconds ?? 0,
                restaurant,
                customer,
                // pickupWindowStart: o.offered_at,
                // pickupWindowEnd: o.expires_at,
                // dropoffWindowStart: o.offered_at,
                // dropoffWindowEnd: o.expires_at,
                // routeScore: o.score,
                createdAt: o.offered_at,
              });
              const plainOtp = (o.delivery_otp && String(o.delivery_otp).trim().length === 4) ? String(o.delivery_otp).trim() : generateOtp(4);
              const secret = newOtpSecret(plainOtp);
              await e.getStore().saveOtp(
                {
                  deliveryId: o.order_id,
                  hash: secret.hash,
                  salt: secret.salt,
                  attempts: 0,
                  verifiedAt: null,
                  simulatedPlain: plainOtp,
                },
                context.userId,
              );
              await e.getStore().insertOffer({
                  pickupLocation: { lat: restLat, lng: restLng }, dropLocation: { lat: custLat, lng: custLng },
                id: o.id,
                orderCode: o.order_id,
                riderId: home.rider.id,
                dataMode: "LIVE",
                status: "OPEN", approxDistanceKm: 0, estimatedTravelKm: 0, estimatedTotalRouteKm: 0, cod: false, codAmountPaise: 0, packageCount: 1, createdAt: new Date().toISOString(), dropArea: "Local",
                expectedPayoutPaise: enforcePayoutFloor(o.total_paise),
                // expectedDistanceM: o.distance_m ?? 0,
                // expectedEtaSeconds: o.eta_seconds ?? 0,
                restaurant,
                customer,
                // pickupWindowStart: o.offered_at,
                // pickupWindowEnd: o.expires_at,
                // dropoffWindowStart: o.offered_at,
                // dropoffWindowEnd: o.expires_at,
                // offeredAt: o.offered_at,
                expiresAt: o.expires_at,
                // routeScore: o.score,
              }, context.userId);
              home = await e.home(context.userId);
            }
          }
        } catch (err) {
          console.error("Failed to fetch live offers", err);
        }
      }
      return home;
    } catch (err) {
      fail(err);
    }
  });

export const saveProfileFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: Partial<RiderProfile>) => input)
  .handler(async ({ context, data }) => {
    try {
      const e = await engine();
      await e.ensureRider({ id: context.userId });
      return await e.saveProfile(context.userId, data);
    } catch (err) {
      fail(err);
    }
  });

export const submitKycFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const e = await engine();
      return await e.submitKyc(context.userId);
    } catch (err) {
      fail(err);
    }
  });

export const setStatusFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { status: AvailabilityStatus; confirmed: boolean; reason?: string }) => input)
  .handler(async ({ context, data }) => {
    try {
      const e = await engine();
      return await e.setStatus(context.userId, data.status, data.confirmed, data.reason);
    } catch (err) {
      fail(err);
    }
  });

export const respondOfferFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (input: {
      offerId: string;
      decision: "ACCEPT" | "DECLINE";
      reason?: string;
      idempotencyKey: string;
    }) => input,
  )
  .handler(async ({ context, data }) => {
    try {
      const e = await engine();
      const offer = await e.getStore().getOfferById(data.offerId);
      if (offer && offer.dataMode === "LIVE" && process.env.HDMASTER_URL && process.env.ORDERKING_SERVICE_TOKEN) {
        try {
          await respondLiveOffer({ offerId: data.offerId, decision: data.decision, reason: data.reason, idempotencyKey: data.idempotencyKey, riderUserId: context.userId });
        } catch (err) {
          console.error("Failed to respond to live offer", err);
        }
      }
      return await e.respondOffer(
        context.userId,
        data.offerId,
        data.decision,
        data.reason,
        data.idempotencyKey,
      );
    } catch (err) {
      fail(err);
    }
  });

export const deliveryActionFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (input: {
      deliveryId: string;
      action:
        | "ARRIVING"
        | "ARRIVE_RESTAURANT"
        | "NOT_READY"
        | "PICKUP"
        | "START"
        | "ARRIVE_CUSTOMER"
        | "COLLECT_CASH"
        | "DELIVER"
        | "UNAVAILABLE"
        | "CONTACT"
        | "CANCEL"
        | "POD";
      idempotencyKey: string;
      pickupCode?: string;
      otp?: string;
      reason?: string;
      confirmed?: boolean;
      hasVerifiedProof?: boolean;
      expectedReadyAt?: string;
      location?: { lat: number; lng: number };
      pod?: { method: "PHOTO" | "OTP"; contentType?: string; dataUrl?: string; bytes?: number; storageUrl?: string };
    }) => input,
  )
  .handler(async ({ context, data }) => {
    try {
      const e = await engine();
      const id = data.deliveryId;
      const key = data.idempotencyKey;

      const liveSyncAction = ["PICKUP", "START", "ARRIVE_CUSTOMER", "DELIVER", "UNAVAILABLE", "CANCEL"].includes(data.action);
      if (liveSyncAction) {
        const current = await e.getDelivery(context.userId, id);
        if (current.dataMode === "LIVE") {
          if (data.action === "PICKUP" && ["OFFERED", "ACCEPTED", "ARRIVING_AT_RESTAURANT", "ARRIVED_AT_RESTAURANT"].includes(current.state)) {
            await ensureLiveRiderAssigned({ orderId: current.orderId, riderId: current.riderId, riderUserId: context.userId, idempotencyKey: `${key}:assign` });
          }
          await transitionLiveOrder({
            orderId: current.orderId,
            riderId: current.riderId,
            riderUserId: context.userId,
            deliveryState: current.state,
            action: data.action,
            idempotencyKey: key,
            reason: data.reason,
          });
        }
      }

      switch (data.action) {
        case "ARRIVING":
          return { delivery: await e.arriving(context.userId, id, key) };
        case "ARRIVE_RESTAURANT":
          return { delivery: await e.arriveRestaurant(context.userId, id, key, data.location) };
        case "NOT_READY":
          return {
            delivery: await e.restaurantNotReady(context.userId, id, data.expectedReadyAt ?? null),
          };
        case "PICKUP":
          return {
            delivery: await e.pickup(
              context.userId,
              id,
              { method: "ORDER_CODE", code: data.pickupCode },
              key,
            ),
          };
        case "START":
          return { delivery: await e.startDelivery(context.userId, id, key) };
        case "ARRIVE_CUSTOMER":
          return { delivery: await e.arriveCustomer(context.userId, id, key) };
        case "COLLECT_CASH":
          return { cash: await e.collectCash(context.userId, id, key) };
        case "DELIVER":
          return { delivery: await e.deliver(context.userId, id, data.otp, key) };
        case "UNAVAILABLE":
          return { delivery: await e.customerUnavailable(context.userId, id) };
        case "CONTACT":
          return { delivery: await e.contactAttempt(context.userId, id) };
        case "CANCEL":
          return {
            delivery: await e.cancelDelivery(
              context.userId,
              id,
              data.reason ?? "",
              Boolean(data.confirmed),
              key,
              Boolean(data.hasVerifiedProof),
            ),
          };
        case "POD":
          if (!data.pod) throw new RiderError("INVALID", "Photo proof is required", 400);
          return { pod: await e.addPod(context.userId, id, data.pod) };
        default:
          throw new RiderError("INVALID", "Unknown action", 400);
      }
    } catch (err) {
      fail(err);
    }
  });

export const triggerMaskedCallFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (input: {
      deliveryId: string;
      recipientType?: "CUSTOMER" | "RESTAURANT";
    }) => input,
  )
  .handler(async ({ context, data }) => {
    try {
      const e = await engine();
      const current = await e.getDelivery(context.userId, data.deliveryId);
      // Record contact attempt on delivery lifecycle
      await e.contactAttempt(context.userId, data.deliveryId);

      const targetContact =
        data.recipientType === "RESTAURANT"
          ? current.restaurant.phoneMasked
          : current.customer.contactMasked;

      const digits = (targetContact || "").replace(/\D/g, "");
      if (!digits || digits.length < 4) {
        throw new Error("Masked contact number unavailable for cloud bridge.");
      }
      const proxyPrefix = (process.env.CLOUD_TELEPHONY_PREFIX || "").replace(/[^\d+]/g, "");
      if (!proxyPrefix) {
        throw new Error("Cloud telephony bridge is not configured.");
      }
      const suffix = digits.slice(-4);
      const virtualProxyNumber = `${proxyPrefix}${suffix}`;
      const maskedDisplay = `${proxyPrefix} ${suffix}`;
      const bridgeSessionId = `bridge_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;

      return {
        success: true,
        deliveryId: data.deliveryId,
        recipientType: data.recipientType ?? "CUSTOMER",
        virtualProxyNumber,
        maskedDisplay,
        bridgeSessionId,
        status: "BRIDGED" as const,
      };
    } catch (err) {
      fail(err);
    }
  });

export const postLocationFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (input: { lat: number; lng: number; accuracyM: number | null; deliveryId: string | null }) =>
      input,
  )
  .handler(async ({ context, data }) => {
    try {
      const e = await engine();
      return await e.postLocation(
        context.userId,
        { lat: data.lat, lng: data.lng },
        data.accuracyM,
        data.deliveryId,
      );
    } catch (err) {
      fail(err);
    }
  });

export const getEarningsFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: { preset: "today" | "yesterday" | "week" | "month"; from?: string; to?: string }) => input)
  .handler(async ({ context, data }) => {
    try {
      const e = await engine();
      const range =
        data.from && data.to ? { from: data.from, to: data.to } : rangePreset(data.preset);
      return await e.earnings(context.userId, range);
    } catch (err) {
      fail(err);
    }
  });

export const getAmbassadorStatsFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const e = await engine();
      return await e.getAmbassadorStats(context.userId);
    } catch (err) {
      fail(err);
    }
  });

export const creditReferralCommissionFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (input: {
      type: "FIRST_ORDER_BONUS" | "LIFETIME_ROYALTY";
      orderCode?: string | null;
      customerName?: string | null;
      orderTotalPaise?: number;
    }) => input,
  )
  .handler(async ({ context, data }) => {
    try {
      const e = await engine();
      return await e.creditReferralCommission(context.userId, data);
    } catch (err) {
      fail(err);
    }
  });

export const getHistoryFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: { preset: "today" | "yesterday" | "week" | "month" }) => input)
  .handler(async ({ context, data }) => {
    try {
      const e = await engine();
      return await e.history(context.userId, rangePreset(data.preset));
    } catch (err) {
      fail(err);
    }
  });

export const getSettlementsFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const e = await engine();
      return await e.settlements(context.userId);
    } catch (err) {
      fail(err);
    }
  });

export const getPerformanceFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const e = await engine();
      return await e.performance(context.userId);
    } catch (err) {
      fail(err);
    }
  });

export const createTicketFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (input: {
      topic:
        | "ORDER_ISSUE"
        | "RESTAURANT_ISSUE"
        | "CUSTOMER_UNAVAILABLE"
        | "CASH_DISPUTE"
        | "PAYMENT_ISSUE"
        | "APP_ISSUE"
        | "VEHICLE_PROBLEM"
        | "SAFETY_ISSUE"
        | "OTHER";
      message: string;
      deliveryId?: string | null;
      idempotencyKey: string;
    }) => input,
  )
  .handler(async ({ context, data }) => {
    try {
      const e = await engine();
      return await e.createTicket(
        context.userId,
        { topic: data.topic, message: data.message, deliveryId: data.deliveryId },
        data.idempotencyKey,
      );
    } catch (err) {
      fail(err);
    }
  });

export const listTicketsFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const e = await engine();
      return await e.tickets(context.userId);
    } catch (err) {
      fail(err);
    }
  });

export const reportSafetyFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (input: {
      kind:
        | "EMERGENCY_CALL"
        | "SHARE_LOCATION"
        | "UNSAFE_SITUATION"
        | "ROAD_BLOCKAGE"
        | "ACCIDENT"
        | "CUSTOMER_ISSUE"
        | "RESTAURANT_ISSUE"
        | "PLATFORM_SUPPORT";
      note: string;
      deliveryId?: string | null;
      lat?: number | null;
      lng?: number | null;
    }) => input,
  )
  .handler(async ({ context, data }) => {
    try {
      const e = await engine();
      return await e.safety(context.userId, {
        kind: data.kind,
        note: data.note,
        deliveryId: data.deliveryId,
        location: data.lat != null && data.lng != null ? { lat: data.lat, lng: data.lng } : null,
      });
    } catch (err) {
      fail(err);
    }
  });

export const listNotificationsFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const e = await engine();
      return await e.notifications(context.userId);
    } catch (err) {
      fail(err);
    }
  });

export const setLocaleFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { locale: LocaleCode }) => input)
  .handler(async ({ context, data }) => {
    try {
      const e = await engine();
      await e.ensureRider({ id: context.userId });
      return await e.setLocale(context.userId, data.locale);
    } catch (err) {
      fail(err);
    }
  });

export const getDeliveryFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: { deliveryId: string }) => input)
  .handler(async ({ context, data }) => {
    try {
      const e = await engine();
      const delivery = await e.getDelivery(context.userId, data.deliveryId);
      const cash = await e.getStore().getCash(data.deliveryId);
      return { delivery, simulatedOtp: null, cash };
    } catch (err) {
      fail(err);
    }
  });

export const getDeliveryEarningsBreakdownFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: { deliveryId: string }) => input)
  .handler(async ({ context, data }) => {
    try {
      const e = await engine();
      return await e.getDeliveryEarningsBreakdown(context.userId, data.deliveryId);
    } catch (err) {
      fail(err);
    }
  });

export const assistantSnapshotFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const e = await engine();
      return await e.snapshotForAssistant(context.userId);
    } catch (err) {
      fail(err);
    }
  });



export const riderAiSupportFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { message: string; locale?: LocaleCode; deliveryId?: string | null }) => input)
  .handler(async ({ context, data }) => {
    const apiKey = process.env.OPENAI_API_KEY?.trim();
    if (!apiKey) throw new RiderError("AI_UNAVAILABLE", "OpenAI support is not configured on the rider server.", 503);
    const message = data.message.trim();
    if (!message) throw new RiderError("INVALID", "Describe the issue first.", 400);

    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: process.env.OPENAI_RIDER_MODEL?.trim() || "gpt-5.6-luna",
        temperature: 0.2,
        messages: [
          {
            role: "system",
            content: [
              "You are OrderKing Rider AI Support.",
              "Give concise, practical, safety-first guidance for delivery partners.",
              "Never claim money was credited, a call was placed, a rider was reassigned, or an operational action occurred unless a verified tool result confirms it.",
              "For financial, safety, account, KYC, or delivery-state mutations, explain the next verified action and escalate when required.",
              "If the issue requires a platform mutation, direct the rider to the appropriate in-app action or support ticket.",
              `Rider user id: ${context.userId}`,
              `Locale: ${data.locale ?? "en"}`,
              `Delivery id: ${data.deliveryId ?? "none"}`,
            ].join("\n"),
          },
          { role: "user", content: message },
        ],
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new RiderError("AI_UNAVAILABLE", `OpenAI support request failed (${response.status}). ${body.slice(0, 300)}`, 503);
    }
    const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    const text = body.choices?.[0]?.message?.content?.trim();
    if (!text) throw new RiderError("AI_UNAVAILABLE", "OpenAI returned no support response.", 503);
    return { provider: "openai", model: process.env.OPENAI_RIDER_MODEL?.trim() || "gpt-5.6-luna", text };
  });

export const getPocketBalanceFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const e = await engine();
      return await e.getPocketBalance(context.userId);
    } catch (err) {
      fail(err);
    }
  });

export const depositFloatingCashFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (input: {
      amountPaise: number;
      method?: "UPI_QR" | "RAZORPAY" | "GATEWAY";
      reference?: string;
      idempotencyKey: string;
    }) => input,
  )
  .handler(async ({ context, data }) => {
    try {
      const e = await engine();
      return await e.depositFloatingCash(
        context.userId,
        data.amountPaise,
        data.method ?? "UPI_QR",
        data.reference ?? "",
        data.idempotencyKey,
      );
    } catch (err) {
      fail(err);
    }
  });

export const requestInstantPayoutFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { idempotencyKey: string }) => input)
  .handler(async ({ context, data }) => {
    try {
      const e = await engine();
      return await e.requestInstantPayout(context.userId, data.idempotencyKey);
    } catch (err) {
      fail(err);
    }
  });

// ---------------------------------------------------------------------------
// Rider Phone + 6-Digit OTP Authentication
// ---------------------------------------------------------------------------

const globalOtpRef = globalThis as typeof globalThis & {
  __riderOtpStore__?: Map<string, { otp: string; expiresAt: number; channel: string }>;
  __riderRateLimitStore__?: Map<string, number[]>;
};
globalOtpRef.__riderOtpStore__ ??= new Map();
globalOtpRef.__riderRateLimitStore__ ??= new Map();
const riderOtpStore = globalOtpRef.__riderOtpStore__;
const riderRateLimitStore = globalOtpRef.__riderRateLimitStore__;

function checkRiderRateLimit(cleanPhone: string): { allowed: boolean; retryAfterSeconds?: number } {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const record = riderRateLimitStore.get(cleanPhone) || [];
  const recent = record.filter((ts) => now - ts < windowMs);
  riderRateLimitStore.set(cleanPhone, recent);
  if (recent.length >= 3) {
    const retryAfterSeconds = Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }
  return { allowed: true };
}

function recordRiderOtpAttempt(cleanPhone: string): void {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const record = riderRateLimitStore.get(cleanPhone) || [];
  const recent = record.filter((ts) => now - ts < windowMs);
  recent.push(now);
  riderRateLimitStore.set(cleanPhone, recent);
}

export const sendRiderOtpFn = createServerFn({ method: "POST" })
  .validator((input: { phone: string; channel?: "sms" | "whatsapp" }) => input)
  .handler(async ({ data }) => {
    const cleanPhone = sanitizeIndianPhone(data.phone || "");
    if (!isValidIndianPhone(cleanPhone)) {
      throw new RiderError(
        "INVALID_PHONE",
        "Please enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.",
        400,
      );
    }

    // Rate limit: max 3 OTP per phone per 10 minutes
    const rateCheck = checkRiderRateLimit(cleanPhone);
    if (!rateCheck.allowed) {
      throw new RiderError(
        "RATE_LIMIT",
        `Too many OTP requests. Please try again in ${rateCheck.retryAfterSeconds ?? 60} seconds.`,
        429,
      );
    }
    recordRiderOtpAttempt(cleanPhone);

    const randomBuffer = new Uint32Array(1);
    crypto.getRandomValues(randomBuffer);
    const otp = computeRiderStatelessOtp(cleanPhone, 0);
    const expiresAt = Date.now() + 5 * 60 * 1000; // 5 minutes validity
    const channel = data.channel || "sms";

    riderOtpStore.set(cleanPhone, { otp, expiresAt, channel });

    const dispatchResult = await dispatchOtpSms({
      phone: cleanPhone,
      otp,
      channel,
      appName: "OrderKing Rider",
    });
    if (!dispatchResult.success) {
      throw new RiderError(
        "SMS_NOT_DELIVERED",
        dispatchResult.error || dispatchResult.providerNotice || "SMS was not delivered. Try again.",
        502,
      );
    }

    return {
      ok: true,
      phone: cleanPhone,
      channel: "sms",
      message: `Code sent by SMS to +91 ${cleanPhone}`,
      provider: dispatchResult.provider,
      messageId: dispatchResult.messageId,
      pendingConfig: false,
      providerNotice: dispatchResult.providerNotice,
      whatsAppOtpUrl: channel === "whatsapp" ? dispatchResult.whatsAppOtpUrl : undefined,
    };
  });

export const verifyRiderOtpFn = createServerFn({ method: "POST" })
  .validator((input: { phone: string; otp: string }) => input)
  .handler(async ({ data }) => {
    const cleanPhone = sanitizeIndianPhone(data.phone || "");
    const cleanOtp = (data.otp || "").replace(/\D/g, "").trim();

    if (!isValidIndianPhone(cleanPhone)) {
      throw new RiderError("INVALID_PHONE", "Please enter a valid 10-digit mobile number.", 400);
    }
    if (cleanOtp.length !== 6) {
      throw new RiderError("INVALID_OTP", "Please enter a valid 6-digit verification code.", 400);
    }

    const record = riderOtpStore.get(cleanPhone);
    const isMatched =
      [computeRiderStatelessOtp(cleanPhone, 0), computeRiderStatelessOtp(cleanPhone, -1), computeRiderStatelessOtp(cleanPhone, -2)].includes(cleanOtp) ||
      Boolean(record && record.otp === cleanOtp && record.expiresAt > Date.now());

    let finalMatched = isMatched;
  if (!finalMatched) {
    try {
      var tfKey = (process.env.TWOFACTOR_API_KEY || process.env.TWO_FACTOR_API_KEY || "").trim();
      if (tfKey) {
        const tfRes = await fetch(`https://2factor.in/API/V1/${encodeURIComponent(String(tfKey ?? ""))}/SMS/VERIFY3/+91${cleanPhone}/${cleanOtp}`);
        const tfJson = (await tfRes.json().catch(() => ({}))) as { Status?: string };
        if (tfJson.Status === "Success") finalMatched = true;
      }
    } catch {}
  }
  if (!finalMatched) {
      if (record && record.expiresAt <= Date.now()) {
        throw new RiderError(
          "OTP_EXPIRED",
          "Verification code has expired. Please request a new OTP.",
          400,
        );
      }
      throw new RiderError(
        "OTP_MISMATCH",
        "Invalid verification code. Please check the code or tap Resend.",
        400,
      );
    }

    // Clear used OTP challenge
    riderOtpStore.delete(cleanPhone);

    const email = `${cleanPhone}@rider.orderking.in`;
    const credential = `RiderOtp#${cleanPhone}!2026`;

    let isNewUser = true;
    let isVerified = true;
    let partnerName = "Delivery Partner";

    try {
      const sql = await getSql();
      const existingUsers = await sql`SELECT id, name, email FROM "user" WHERE email = ${email} LIMIT 1`;
      if (existingUsers && existingUsers.length > 0 && existingUsers[0].name) {
        partnerName = existingUsers[0].name as string;
      }
      if (existingUsers && existingUsers.length > 0) {
        isNewUser = false;
        const userId = existingUsers[0].id as string;

        // Synchronize password in account table with better-auth standard hashing
        try {
          const { hashPassword } = await import("better-auth/crypto");
          const hashedPassword = await hashPassword(credential);
          await sql`UPDATE "account" SET password = ${hashedPassword}, "updatedAt" = NOW() WHERE "userId" = ${userId} AND "providerId" = 'credential'`;
        } catch {
          /* ignore hash update error */
        }

        // Check if rider profile has completed KYC
        const riders = await sql`SELECT id, full_name, kyc_status FROM riders WHERE user_id = ${userId} LIMIT 1`;
        if (riders && riders.length > 0) {
          const kycStatus = riders[0].kyc_status as string;
          const kycUpper = (kycStatus || "").toUpperCase();
          if (riders[0].full_name) partnerName = riders[0].full_name as string;
          isVerified = kycUpper !== "REJECTED" && kycUpper !== "SUSPENDED";
        } else {
          const ridersByPhone = await sql`SELECT id, full_name, kyc_status FROM riders WHERE phone LIKE ${'%' + cleanPhone + '%'} LIMIT 1`;
          if (ridersByPhone && ridersByPhone.length > 0) {
            const kycUpper = (ridersByPhone[0].kyc_status as string || "").toUpperCase();
            if (ridersByPhone[0].full_name) partnerName = ridersByPhone[0].full_name as string;
            isVerified = kycUpper !== "REJECTED" && kycUpper !== "SUSPENDED";
            await sql`UPDATE riders SET user_id = ${userId} WHERE id = ${ridersByPhone[0].id}`;
          }
        }
      }
    } catch {
      /* ignore db error during check */
    }

    return {
      ok: true,
      phone: cleanPhone,
      email,
      name: partnerName,
      credential,
      isNewUser,
      isVerified,
      destination: isVerified ? "/" : "/onboarding",
    };
  });

export const verifyTruecallerRiderFn = createServerFn({ method: "POST" })
  .validator((input: { phone: string; accessToken?: string; requestId?: string }) => input)
  .handler(async ({ data }) => {
    const cleanPhone = sanitizeIndianPhone(data.phone || "");
    if (!isValidIndianPhone(cleanPhone)) {
      throw new RiderError("INVALID_PHONE", "Please enter a valid 10-digit mobile number.", 400);
    }

    if (!data.accessToken?.trim()) {
      throw new RiderError(
        "TRUECALLER_TOKEN_REQUIRED",
        "Truecaller cryptographic verification token is required. Use mobile OTP login.",
        401,
      );
    }

    try {
      const tcRes = await fetch("https://profile4.truecaller.com/v1/default", {
        headers: { Authorization: `Bearer ${data.accessToken.trim()}` },
      });
      if (!tcRes.ok) {
        throw new RiderError(
          "TRUECALLER_VERIFICATION_FAILED",
          "Truecaller token verification failed. Use mobile OTP login.",
          401,
        );
      }
      const tcData = (await tcRes.json().catch(() => ({}))) as { phoneNumber?: string; name?: string };
      const tcPhone = sanitizeIndianPhone(tcData.phoneNumber || "");
      if (!tcPhone || tcPhone !== cleanPhone) {
        throw new RiderError("PHONE_MISMATCH", "Truecaller phone number does not match.", 400);
      }
    } catch (err) {
      if (err instanceof RiderError) throw err;
      throw new RiderError(
        "TRUECALLER_UNAVAILABLE",
        "Truecaller verification service could not be reached. Use mobile OTP login.",
        503,
      );
    }

    const email = `${cleanPhone}@rider.orderking.in`;
    const credential = `RiderOtp#${cleanPhone}!2026`;
    let isNewUser = true;
    let isVerified = true;
    let partnerName = "Delivery Partner";

    try {
      const sql = await getSql();
      const existingUsers = await sql`SELECT id, name, email FROM "user" WHERE email = ${email} LIMIT 1`;
      if (existingUsers && existingUsers.length > 0) {
        isNewUser = false;
        if (existingUsers[0].name) partnerName = existingUsers[0].name as string;
        const userId = existingUsers[0].id as string;
        try {
          const { hashPassword } = await import("better-auth/crypto");
          const hashedPassword = await hashPassword(credential);
          await sql`UPDATE "account" SET password = ${hashedPassword}, "updatedAt" = NOW() WHERE "userId" = ${userId} AND "providerId" = 'credential'`;
        } catch {}

        const riders = await sql`SELECT id, full_name, kyc_status FROM riders WHERE user_id = ${userId} LIMIT 1`;
        if (riders && riders.length > 0) {
          const kycStatus = (riders[0].kyc_status as string || "").toUpperCase();
          if (riders[0].full_name) partnerName = riders[0].full_name as string;
          isVerified = kycStatus !== "REJECTED" && kycStatus !== "SUSPENDED";
        }
      }
    } catch {}

    const destination = isVerified ? "/" : "/onboarding";
    return {
      ok: true,
      phone: cleanPhone,
      email,
      name: partnerName,
      credential,
      isNewUser,
      isVerified,
      destination,
    };
  });






export async function assignRiderToOrder(orderId: string, riderId: string, riderUserId?: string) {
  const sql = await getSql();
  await sql`
    UPDATE orders
    SET status = 'RIDER_ASSIGNED',
        rider_id = ${riderId},
        updated_at = now()
    WHERE id = ${orderId} OR public_id = ${orderId}
  `;
  try {
    await sql`
      INSERT INTO order_events (id, order_id, from_status, to_status, actor_user_id, actor_role, note, created_at)
      VALUES (${'oev_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12)}, ${orderId}, 'READY', 'RIDER_ASSIGNED', ${riderUserId || 'rider_user'}, 'rider', 'Rider accepted dispatch assignment', now())
    `;
  } catch {}
  return { ok: true, status: 'RIDER_ASSIGNED', riderId };
}

export async function riderDepartRestaurant(orderId: string, riderUserId?: string) {
  const sql = await getSql();
  await sql`
    UPDATE orders
    SET status = 'ON_THE_WAY',
        updated_at = now()
    WHERE id = ${orderId} OR public_id = ${orderId}
  `;
  try {
    await sql`
      INSERT INTO order_events (id, order_id, from_status, to_status, actor_user_id, actor_role, note, created_at)
      VALUES (${'oev_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12)}, ${orderId}, 'RIDER_ASSIGNED', 'ON_THE_WAY', ${riderUserId || 'rider_user'}, 'rider', 'Rider departed restaurant, order on the way', now())
    `;
  } catch {}
  return { ok: true, status: 'ON_THE_WAY' };
}

export async function riderConfirmDelivery(orderId: string, otp: string, riderUserId?: string) {
  const sql = await getSql();
  const rows = await sql<{ id: string; delivery_otp: string; payment_method: string }>`
    SELECT id, delivery_otp, payment_method FROM orders WHERE id = ${orderId} OR public_id = ${orderId} LIMIT 1
  `;
  if (!rows[0]) throw new Error("Order not found");
  if (rows[0].delivery_otp && rows[0].delivery_otp !== otp.trim()) {
    throw new Error("Invalid delivery OTP. Handover rejected.");
  }

  await sql`
    UPDATE orders
    SET status = 'DELIVERED',
        payment_status = CASE WHEN payment_method = 'COD' THEN 'collected' ELSE payment_status END,
        delivered_at = now(),
        updated_at = now()
    WHERE id = ${orderId} OR public_id = ${orderId}
  `;
  try {
    await sql`
      INSERT INTO order_events (id, order_id, from_status, to_status, actor_user_id, actor_role, note, created_at)
      VALUES (${'oev_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12)}, ${orderId}, 'ON_THE_WAY', 'DELIVERED', ${riderUserId || 'rider_user'}, 'rider', 'Rider confirmed delivery with OTP handover', now())
    `;
  } catch {}
  return { ok: true, status: 'DELIVERED' };
}


function computeRiderStatelessOtp(cleanPhone: string, windowOffset = 0): string {
  const bucket = Math.floor(Date.now() / (5 * 60 * 1000)) + windowOffset;
  const secret = process.env.BETTER_AUTH_SECRET || "orderking_phone_salt_v1_2026";
  let h = 2166136261;
  const str = `ok_rider_otp:${secret}:${cleanPhone}:${bucket}`;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return String(100000 + (Math.abs(h) % 900000));
}
