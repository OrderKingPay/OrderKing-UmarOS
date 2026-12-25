import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { RiderEngine, rangePreset, enforcePayoutFloor } from "@/lib/rider/engine";
import { FleetSafetyEngine } from "@/lib/fleet/fleet-safety-engine";
import { PgStore } from "@/lib/rider/pg-store";
import { ensureLiveRiderAssigned, transitionLiveOrder, fetchLiveOffers, respondLiveOffer } from "./hdmaster-order-transition";
import {
  issueRiderOtpChallenge,
  verifyRiderOtpChallenge,
  authenticateVerifiedPhoneRider,
} from "./phone-auth";
import {
  sanitizeIndianPhone,
  isValidIndianPhone,
} from "./sms-gateway";
import {
  RiderError,
  type AvailabilityStatus,
  type DispatchOffer,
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

export const getServiceZonesFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => {
    const sql = await getSql();
    const store = new PgStore(sql);
    return store.listServiceZones();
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
      const pgStore = e.getStore() as PgStore;
      if (!home.active && typeof pgStore.syncAssignedOrdersFromPostgres === "function") {
        const synced = await pgStore.syncAssignedOrdersFromPostgres(home.rider);
        if (synced) {
          home = await e.home(context.userId);
        }
      }
      const isSuspended = FleetSafetyEngine.getInstance().isOrderPingsSuspended(home.rider.id);
      if (!isSuspended && home.rider.status === "ONLINE") {
        let candidateOffer: DispatchOffer | null = null;

        if (process.env.HDMASTER_URL && process.env.ORDERKING_SERVICE_TOKEN) {
          try {
            const offers = await fetchLiveOffers(context.userId);
            if (offers && offers.length > 0) {
              const o = offers[0];
              const restLat = Number(o.restaurant_lat ?? o.pickup_lat ?? o.outlet_lat) || 0;
              const restLng = Number(o.restaurant_lng ?? o.pickup_lng ?? o.outlet_lng) || 0;
              const custLat = Number(o.customer_lat ?? o.drop_lat) || 0;
              const custLng = Number(o.customer_lng ?? o.drop_lng) || 0;
              const restAddress = o.restaurant_address || o.pickup_address || o.outlet_address || "";
              const restName = o.restaurant_name || o.outlet_name || "Restaurant";
              const restId = o.restaurant_id || o.outlet_id || "live_restaurant";
              const restPhone = o.restaurant_phone || o.phone_masked || "Masked";
              const orderCode = String(o.order_number || o.order_id);
              const parcelCode =
                (o.pickup_code && String(o.pickup_code).trim().slice(-4)) ||
                orderCode.replace(/\D/g, "").slice(-4) ||
                orderCode.slice(-4).padStart(4, "0");
              const paymentMethod = String(o.payment_method ?? "").toUpperCase();
              const isCod = paymentMethod === "COD" || o.is_cod === true;
              const codAmountPaise = isCod ? Number(o.total_paise ?? o.customer_total_paise ?? 0) || 0 : 0;
              const distKm =
                o.distance_km != null
                  ? Number(o.distance_km) || 0
                  : o.distance_m != null
                    ? Math.round((Number(o.distance_m) / 1000) * 10) / 10
                    : 0;
              const fallbackPayout = e.calculatePayout(distKm > 0 ? distKm : 2);
              const expectedPayoutPaise = enforcePayoutFloor(
                o.expected_payout_paise ?? o.rider_payout_paise ?? o.payout_paise ?? fallbackPayout,
              );

              candidateOffer = {
                id: String(o.id),
                riderId: home.rider.id,
                orderId: String(o.order_id),
                orderCode,
                pickupCode: parcelCode,
                status: "OPEN",
                dataMode: "LIVE",
                approxDistanceKm: distKm,
                estimatedTravelKm: distKm,
                estimatedTotalRouteKm: distKm,
                cod: isCod,
                codAmountPaise,
                packageCount: 1,
                createdAt: o.offered_at || new Date().toISOString(),
                expiresAt: o.expires_at || new Date(Date.now() + 45_000).toISOString(),
                dropArea: o.zone_name ?? "Local",
                expectedPayoutPaise,
                pickupLocation: { lat: restLat, lng: restLng },
                dropLocation: { lat: custLat, lng: custLng },
                restaurant: {
                  id: restId,
                  name: restName,
                  area: o.zone_name ?? "",
                  address: restAddress,
                  location: { lat: restLat, lng: restLng },
                  phoneMasked: restPhone,
                  specialPickupInstructions: null,
                  preparationStatus: "READY",
                },
                customer: {
                  displayName: o.customer_name ?? "Customer",
                  area: o.zone_name ?? "",
                  address: o.customer_address ?? o.zone_name ?? "",
                  contactMasked: null,
                  contactAllowed: false,
                  instructions: null,
                },
              };
            }
          } catch (err) {
            console.warn("HDmaster offer fetch fallback to PostgreSQL:", err);
          }
        }

        // PostgreSQL direct dispatch queue / ready order fallback when HDmaster returns none
        if (!candidateOffer && typeof pgStore.findLiveOffersFromPostgres === "function") {
          const pgOffers = await pgStore.findLiveOffersFromPostgres(home.rider);
          if (pgOffers.length > 0) {
            const { deliveryOtp: _stripOtp, ...safeCandidate } = pgOffers[0];
            candidateOffer = safeCandidate;
          }
        }

        if (candidateOffer) {
          const existingOffer = await e.getStore().getOpenOfferForRider(home.rider.id);
          if (!existingOffer || (existingOffer.orderCode !== candidateOffer.orderCode && existingOffer.orderId !== candidateOffer.orderId)) {
            if (existingOffer) {
              await e.getStore().casOffer(existingOffer.id, home.rider.id, "EXPIRED");
            }
            const alreadyStored = await e.getStore().getOfferById(candidateOffer.id);
            if (!alreadyStored) {
              await e.getStore().insertOffer(candidateOffer, context.userId);
              home = await e.home(context.userId);
            }
          }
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
      const res = await e.respondOffer(
        context.userId,
        data.offerId,
        data.decision,
        data.reason,
        data.idempotencyKey,
      );
      if (
        offer &&
        offer.dataMode === "LIVE" &&
        !data.offerId.startsWith("pg_off_") &&
        process.env.HDMASTER_URL &&
        process.env.ORDERKING_SERVICE_TOKEN
      ) {
        try {
          await respondLiveOffer({
            offerId: data.offerId,
            decision: data.decision,
            reason: data.reason,
            idempotencyKey: data.idempotencyKey,
            riderUserId: context.userId,
          });
        } catch (err) {
          console.warn("[respondOfferFn] HDmaster live respond sync warning:", err);
        }
      }
      return res;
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
      const before = liveSyncAction ? await e.getDelivery(context.userId, id) : null;

      let result:
        | { delivery: Awaited<ReturnType<RiderEngine["getDelivery"]>> }
        | { cash: Awaited<ReturnType<RiderEngine["collectCash"]>> }
        | { pod: Awaited<ReturnType<RiderEngine["addPod"]>> };

      switch (data.action) {
        case "ARRIVING":
          result = { delivery: await e.arriving(context.userId, id, key) };
          break;
        case "ARRIVE_RESTAURANT":
          result = { delivery: await e.arriveRestaurant(context.userId, id, key, data.location) };
          break;
        case "NOT_READY":
          result = {
            delivery: await e.restaurantNotReady(context.userId, id, data.expectedReadyAt ?? null),
          };
          break;
        case "PICKUP":
          result = {
            delivery: await e.pickup(
              context.userId,
              id,
              { method: "ORDER_CODE", code: data.pickupCode },
              key,
            ),
          };
          break;
        case "START":
          result = { delivery: await e.startDelivery(context.userId, id, key) };
          break;
        case "ARRIVE_CUSTOMER":
          result = { delivery: await e.arriveCustomer(context.userId, id, key) };
          break;
        case "COLLECT_CASH":
          result = { cash: await e.collectCash(context.userId, id, key) };
          break;
        case "DELIVER":
          result = { delivery: await e.deliver(context.userId, id, data.otp, key) };
          break;
        case "UNAVAILABLE":
          result = { delivery: await e.customerUnavailable(context.userId, id) };
          break;
        case "CONTACT":
          result = { delivery: await e.contactAttempt(context.userId, id) };
          break;
        case "CANCEL":
          result = {
            delivery: await e.cancelDelivery(
              context.userId,
              id,
              data.reason ?? "",
              Boolean(data.confirmed),
              key,
              Boolean(data.hasVerifiedProof),
            ),
          };
          break;
        case "POD":
          if (!data.pod) throw new RiderError("INVALID", "Photo proof is required", 400);
          result = { pod: await e.addPod(context.userId, id, data.pod) };
          break;
        default:
          throw new RiderError("INVALID", "Unknown action", 400);
      }

      if (
        before &&
        before.dataMode === "LIVE" &&
        process.env.HDMASTER_URL &&
        process.env.ORDERKING_SERVICE_TOKEN
      ) {
        try {
          if (
            data.action === "PICKUP" &&
            ["OFFERED", "ACCEPTED", "ARRIVING_AT_RESTAURANT", "ARRIVED_AT_RESTAURANT"].includes(before.state)
          ) {
            await ensureLiveRiderAssigned({
              orderId: before.orderId,
              riderId: before.riderId,
              riderUserId: context.userId,
              idempotencyKey: `${key}:assign`,
            });
          }
          await transitionLiveOrder({
            orderId: before.orderId,
            riderId: before.riderId,
            riderUserId: context.userId,
            deliveryState: before.state,
            action: data.action,
            idempotencyKey: key,
            reason: data.reason,
          });
        } catch (syncErr) {
          console.warn("[deliveryActionFn] HDmaster live sync warning:", syncErr);
        }
      }

      return result;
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
    const openaiKey = process.env.OPENAI_API_KEY?.trim();
    const geminiKey = process.env.GEMINI_API_KEY?.trim();
    if (!openaiKey && !geminiKey) {
      throw new RiderError("AI_UNAVAILABLE", "AI support is not configured on the rider server (set GEMINI_API_KEY or OPENAI_API_KEY).", 503);
    }
    const message = data.message.trim();
    if (!message) throw new RiderError("INVALID", "Describe the issue first.", 400);

    const systemPrompt = [
      "You are OrderKing Rider AI Support.",
      "Give concise, practical, safety-first guidance for delivery partners.",
      "Never claim money was credited, a call was placed, a rider was reassigned, or an operational action occurred unless a verified tool result confirms it.",
      "For financial, safety, account, KYC, or delivery-state mutations, explain the next verified action and escalate when required.",
      "If the issue requires a platform mutation, direct the rider to the appropriate in-app action or support ticket.",
      `Rider user id: ${context.userId}`,
      `Locale: ${data.locale ?? "en"}`,
      `Delivery id: ${data.deliveryId ?? "none"}`,
    ].join("\n");

    if (geminiKey) {
      const geminiModel = process.env.GEMINI_RIDER_MODEL?.trim() || "gemini-2.5-flash";
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: "user", parts: [{ text: message }] }],
            generationConfig: { temperature: 0.2 },
          }),
        },
      );
      if (!response.ok) {
        const errBody = await response.text();
        if (!openaiKey) {
          throw new RiderError("AI_UNAVAILABLE", `Gemini support request failed (${response.status}). ${errBody.slice(0, 300)}`, 503);
        }
      } else {
        const body = (await response.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("").trim();
        if (text) return { provider: "gemini", model: geminiModel, text };
        if (!openaiKey) throw new RiderError("AI_UNAVAILABLE", "Gemini returned no support response.", 503);
      }
    }

    const openaiModel = process.env.OPENAI_RIDER_MODEL?.trim() || "gpt-4o-mini";
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${openaiKey}` },
      body: JSON.stringify({
        model: openaiModel,
        temperature: 0.2,
        messages: [
          { role: "system", content: systemPrompt },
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
    return { provider: "openai", model: openaiModel, text };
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
// Rider Phone + 6-Digit OTP Authentication (PostgreSQL + Better Auth)
// ---------------------------------------------------------------------------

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

    const channel = data.channel || "sms";
    const { dispatchResult } = await issueRiderOtpChallenge(cleanPhone, channel);

    return {
      ok: true,
      phone: cleanPhone,
      channel: dispatchResult.provider === "whatsapp" ? "whatsapp" : "sms",
      message: `Code sent via ${dispatchResult.provider === "whatsapp" ? "WhatsApp" : "SMS"} to +91 ${cleanPhone}`,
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

    await verifyRiderOtpChallenge(cleanPhone, cleanOtp);
    const authRes = await authenticateVerifiedPhoneRider(cleanPhone);
    const isVerified = authRes.isVerified;

    return {
      ...authRes,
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

    let verifiedName: string | undefined;
    try {
      const tcRes = await fetch("https://profile4.truecaller.com/v1/default", {
        signal: AbortSignal.timeout(3000),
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
      verifiedName = tcData.name;
    } catch (err) {
      if (err instanceof RiderError) throw err;
      throw new RiderError(
        "TRUECALLER_UNAVAILABLE",
        "Truecaller verification service could not be reached. Use mobile OTP login.",
        503,
      );
    }

    const authRes = await authenticateVerifiedPhoneRider(cleanPhone, verifiedName);
    const isVerified = authRes.isVerified;
    return {
      ...authRes,
      destination: isVerified ? "/" : "/onboarding",
    };
  });






export async function assignRiderToOrder(orderId: string, riderId: string, riderUserId?: string) {
  const sql = await getSql();
  await sql`
    UPDATE orders
    SET status = 'RIDER_ASSIGNED',
        state = 'RIDER_ASSIGNED',
        rider_id = ${riderId},
        updated_at = now()
    WHERE id = ${orderId} OR public_id = ${orderId}
  `;
  try {
    await sql`
      INSERT INTO order_events (id, order_id, from_status, to_status, previous_state, new_state, actor_user_id, actor_role, note, created_at, at)
      VALUES (${'oev_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12)}, ${orderId}, 'READY', 'RIDER_ASSIGNED', 'READY', 'RIDER_ASSIGNED', ${riderUserId || 'rider_user'}, 'rider', 'Rider accepted dispatch assignment', now(), now())
    `;
  } catch (evtErr) {
    console.error("[RiderFns] Failed recording RIDER_ASSIGNED order_event:", evtErr);
    throw evtErr;
  }
  return { ok: true, status: 'RIDER_ASSIGNED', riderId };
}

export async function riderDepartRestaurant(orderId: string, riderUserId?: string) {
  const sql = await getSql();
  await sql`
    UPDATE orders
    SET status = 'ON_THE_WAY',
        state = 'ON_THE_WAY',
        updated_at = now()
    WHERE id = ${orderId} OR public_id = ${orderId}
  `;
  try {
    await sql`
      INSERT INTO order_events (id, order_id, from_status, to_status, previous_state, new_state, actor_user_id, actor_role, note, created_at, at)
      VALUES (${'oev_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12)}, ${orderId}, 'RIDER_ASSIGNED', 'ON_THE_WAY', 'RIDER_ASSIGNED', 'ON_THE_WAY', ${riderUserId || 'rider_user'}, 'rider', 'Rider departed restaurant, order on the way', now(), now())
    `;
  } catch (evtErr) {
    console.error("[RiderFns] Failed recording ON_THE_WAY order_event:", evtErr);
    throw evtErr;
  }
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
        state = 'DELIVERED',
        payment_status = CASE WHEN upper(coalesce(payment_method, '')) = 'COD' THEN 'CAPTURED' ELSE payment_status END,
        delivered_at = now(),
        updated_at = now()
    WHERE id = ${orderId} OR public_id = ${orderId}
  `;
  try {
    await sql`
      INSERT INTO order_events (id, order_id, from_status, to_status, previous_state, new_state, actor_user_id, actor_role, note, created_at, at)
      VALUES (${'oev_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12)}, ${rows[0].id}, 'ON_THE_WAY', 'DELIVERED', 'ON_THE_WAY', 'DELIVERED', ${riderUserId || 'rider_user'}, 'rider', 'Rider confirmed delivery with OTP handover', now(), now())
    `;
  } catch (evtErr) {
    console.error("[RiderFns] Failed recording DELIVERED order_event:", evtErr);
    throw evtErr;
  }
  return { ok: true, status: 'DELIVERED' };
}
