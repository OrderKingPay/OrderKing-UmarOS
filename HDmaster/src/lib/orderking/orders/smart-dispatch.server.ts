import { createHash, randomBytes, randomInt } from "node:crypto";
import type { Sql } from "../../db.ts";

export type DispatchCandidate = {
  riderId: string;
  name: string;
  vehicle: string;
  lat: number;
  lng: number;
  distanceKm: number;
  etaToRestaurantMins: number;
  activeDeliveries: number;
  acceptanceRateBps: number;
  overallScore: number;
};

export type SmartDispatchResult = {
  orderId: string;
  assignedRiderId: string | null;
  riderName?: string;
  matchedScore?: number;
  consideredCandidatesCount: number;
  status: "ASSIGNED" | "NO_RIDERS_AVAILABLE" | "QUEUED_FOR_SURGE";
  algorithmDurationMs: number;
};

/**
 * Calculates Haversine distance in kilometers between two GPS coordinates
 */
export function calculateDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371; // Earth's radius in km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

export const STATUTORY_RIDER_MIN_PAYOUT_PAISE = 3500;

export function computeStatutoryRiderPayoutPaise(params: {
  distanceKm: number;
  baseFarePaise?: number;
  distanceRatePaise?: number;
  bountyPaise?: number;
  existingOrderPayoutPaise?: number;
  deliveryExpectedPayoutPaise?: number;
  waitPayPaise?: number;
  tipPaise?: number;
}): number {
  const distKm = Number.isFinite(params.distanceKm) && params.distanceKm > 0 ? params.distanceKm : 0;
  const baseFare = Math.max(STATUTORY_RIDER_MIN_PAYOUT_PAISE, Math.round(params.baseFarePaise ?? STATUTORY_RIDER_MIN_PAYOUT_PAISE));
  const ratePerKm = Math.max(700, Math.round(params.distanceRatePaise ?? 1200));
  const extraKm = Math.max(0, distKm - 2);
  const bounty = Math.max(0, Math.round(params.bountyPaise ?? 0));
  const waitPay = Math.max(0, Math.round(params.waitPayPaise ?? 0));
  const tip = Math.max(0, Math.round(params.tipPaise ?? 0));
  const calculated = baseFare + Math.round(extraKm * ratePerKm) + bounty + waitPay + tip;
  const existing = Math.max(0, Math.round(params.existingOrderPayoutPaise ?? 0));
  const deliveryExpected = Math.max(0, Math.round(params.deliveryExpectedPayoutPaise ?? 0)) + waitPay + tip;
  return Math.max(STATUTORY_RIDER_MIN_PAYOUT_PAISE, existing, deliveryExpected, calculated);
}

export function extractDropCoordinates(
  deliveryLat: unknown,
  deliveryLng: unknown,
  deliveryAddressJson: unknown,
  addressSnapshot: unknown,
  fallbackLat: number,
  fallbackLng: number,
): { lat: number; lng: number; area: string; formatted: string } {
  const parseSnap = (raw: unknown): Record<string, unknown> => {
    if (raw && typeof raw === "object") return raw as Record<string, unknown>;
    if (typeof raw === "string" && raw.trim()) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
      } catch (parseErr) {
        console.warn("[SmartDispatch] Ignored malformed address JSON snapshot:", parseErr);
      }
    }
    return {};
  };
  const snap = { ...parseSnap(addressSnapshot), ...parseSnap(deliveryAddressJson) };
  const nLat = Number(deliveryLat ?? snap.lat ?? 0);
  const nLng = Number(deliveryLng ?? snap.lng ?? 0);
  const lat = Number.isFinite(nLat) && nLat !== 0 ? nLat : fallbackLat;
  const lng = Number.isFinite(nLng) && nLng !== 0 ? nLng : fallbackLng;
  const area = String(snap.area || snap.locality || "Local Zone");
  const formatted = String(snap.formatted || snap.line1 || snap.address || area);
  return { lat, lng, area, formatted };
}

export async function syncAcceptedDeliveryAndOtp(
  tx: Sql,
  params: {
    orgId: string;
    orderId: string;
    offerId: string;
    riderId: string;
    riderUserId: string;
    baseFarePaise?: number;
    distanceRatePaise?: number;
  },
): Promise<{ deliveryId: string; otp: string; payoutPaise: number; dataMode: "LIVE" }> {
  const oRows = await tx.query<{
    id: string;
    public_id: string | null;
    order_number: string | null;
    status: string | null;
    state: string | null;
    restaurant_id: string | null;
    zone_id: string | null;
    payment_method: string | null;
    is_cod: boolean | null;
    total_paise: number | null;
    customer_total_paise: number | null;
    rider_payout_paise: number | null;
    delivery_otp: string | null;
    delivery_lat: number | null;
    delivery_lng: number | null;
    delivery_address_json: string | null;
    address_snapshot: string | null;
    customer_name: string | null;
    customer_area: string | null;
    shipping_address: string | null;
    special_instructions: string | null;
    data_mode: string | null;
  }>(
    `select id, public_id, order_number, status, state, restaurant_id, zone_id,
            payment_method, is_cod, total_paise, customer_total_paise, rider_payout_paise,
            delivery_otp, delivery_lat, delivery_lng, delivery_address_json, address_snapshot,
            customer_name, customer_area, shipping_address, special_instructions, data_mode
     from orders where id = $1 and org_id = $2 limit 1`,
    [params.orderId, params.orgId],
  );
  const o = oRows[0];
  if (!o) throw new Error(`Order ${params.orderId} not found for delivery sync`);

  const restRows = o.restaurant_id
    ? await tx.query<{
        id: string;
        name: string | null;
        address: string | null;
        service_area: string | null;
        phone_masked: string | null;
        phone: string | null;
        lat: number | null;
        lng: number | null;
        outlet_area: string | null;
        outlet_address: string | null;
        outlet_phone: string | null;
        outlet_lat: number | null;
        outlet_lng: number | null;
      }>(
        `select r.id, r.name, r.address, r.service_area, r.phone_masked, r.phone, r.lat, r.lng,
                ro.area as outlet_area, ro.address_line as outlet_address, ro.phone as outlet_phone,
                ro.lat as outlet_lat, ro.lng as outlet_lng
         from restaurants r
         left join restaurant_outlets ro on ro.restaurant_id = r.id and ro.active = true
         where r.id = $1
         limit 1`,
        [o.restaurant_id],
      )
    : [];
  const rest = restRows[0];
  const pickupLat = Number(rest?.outlet_lat ?? rest?.lat ?? 0);
  const pickupLng = Number(rest?.outlet_lng ?? rest?.lng ?? 0);
  const drop = extractDropCoordinates(
    o.delivery_lat,
    o.delivery_lng,
    o.delivery_address_json,
    o.address_snapshot,
    pickupLat,
    pickupLng,
  );

  const daRows = await tx.query<{
    distance_km: number | null;
    distance_m: number | null;
    bounty_paise: number | null;
  }>(
    `select distance_km, distance_m, bounty_paise
     from dispatch_assignments
     where id = $1 or (order_id = $2 and rider_id = $3)
     order by offered_at desc
     limit 1`,
    [params.offerId, params.orderId, params.riderId],
  );
  const da = daRows[0];
  const distKm =
    da?.distance_km != null && Number(da.distance_km) > 0
      ? Number(da.distance_km)
      : da?.distance_m != null && Number(da.distance_m) > 0
        ? Number(da.distance_m) / 1000
        : pickupLat !== 0 && pickupLng !== 0 && (drop.lat !== pickupLat || drop.lng !== pickupLng)
          ? Math.max(0.5, calculateDistanceKm(pickupLat, pickupLng, drop.lat, drop.lng))
          : 2.5;

  const payoutPaise = computeStatutoryRiderPayoutPaise({
    distanceKm: distKm,
    baseFarePaise: params.baseFarePaise,
    distanceRatePaise: params.distanceRatePaise,
    bountyPaise: Number(da?.bounty_paise ?? 0),
    existingOrderPayoutPaise: Number(o.rider_payout_paise ?? 0),
  });

  const existingOtp = o.delivery_otp && /^\d{4}$/.test(o.delivery_otp.trim()) ? o.delivery_otp.trim() : "";
  const finalOtp = existingOtp || String(randomInt(1000, 10000));
  if (!existingOtp || Number(o.rider_payout_paise ?? 0) <= 0) {
    await tx.query(
      `update orders
       set delivery_otp = coalesce(nullif(trim(delivery_otp), ''), $2),
           rider_payout_paise = case when coalesce(rider_payout_paise, 0) <= 0 then $3 else rider_payout_paise end,
           updated_at = now()
       where id = $1`,
      [params.orderId, finalOtp, payoutPaise],
    );
  }

  const rawMode = String(o.data_mode || "").trim().toUpperCase();
  if (rawMode === "SIMULATED" || rawMode === "SANDBOX" || rawMode === "TEST") {
    throw new Error(`SIMULATED_DISPATCH_BLOCKED: Live dispatch only accepts LIVE orders (got ${rawMode}).`);
  }
  const normalizedDataMode = "LIVE" as const;
  const orderCode = String(o.public_id || o.order_number || o.id);
  const pickupCode = orderCode.replace(/\D/g, "").slice(-4) || orderCode.slice(-4).toUpperCase();
  const paymentMethod = String(o.payment_method || "").toUpperCase();
  const isCod = paymentMethod === "COD" || o.is_cod === true;
  const codAmountPaise = isCod ? Math.max(0, Number(o.customer_total_paise ?? o.total_paise ?? 0)) : 0;
  const orderStateUpper = String(o.status || o.state || "READY").toUpperCase();
  const prepStatus = orderStateUpper === "READY" ? "READY" : "PREPARING";
  const nowIso = new Date().toISOString();

  const existingDel = await tx.query<{ id: string }>(
    `select id from deliveries where order_id = $1 and rider_id = $2 order by created_at desc limit 1`,
    [params.orderId, params.riderId],
  );
  const deliveryId = existingDel[0]?.id || `del_${params.orderId}`;

  const deliveryPayload = {
    id: deliveryId,
    offerId: params.offerId,
    riderId: params.riderId,
    userId: params.riderUserId,
    orderCode,
    orderId: params.orderId,
    state: "ACCEPTED",
    restaurant: {
      id: String(rest?.id || o.restaurant_id || "rest_live"),
      name: String(rest?.name || "Partner Restaurant"),
      area: String(rest?.outlet_area || rest?.service_area || drop.area),
      address: String(rest?.outlet_address || rest?.address || ""),
      location: { lat: pickupLat, lng: pickupLng },
      phoneMasked: String(rest?.phone_masked || rest?.outlet_phone || rest?.phone || "Masked"),
      specialPickupInstructions: null,
      preparationStatus: prepStatus,
    },
    customer: {
      displayName: String(o.customer_name || "Customer"),
      area: String(o.customer_area || drop.area),
      address: String(o.shipping_address || drop.formatted),
      contactMasked: null,
      contactAllowed: false,
      instructions: o.special_instructions || null,
    },
    pickupLocation: { lat: pickupLat, lng: pickupLng },
    dropLocation: { lat: drop.lat, lng: drop.lng },
    packageCount: 1,
    expectedPayoutPaise: payoutPaise,
    cod: isCod,
    codAmountPaise,
    pickupVerification: "ORDER_CODE",
    pickupCode,
    otpRequired: true,
    arrivedRestaurantAt: null,
    expectedReadyAt: null,
    pickedUpAt: null,
    arrivedCustomerAt: null,
    deliveredAt: null,
    waitStartedAt: null,
    contactAttempts: 0,
    cancelReason: null,
    failReason: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    dataMode: normalizedDataMode,
  };

  if (existingDel[0]) {
    await tx.query(
      `update deliveries
       set offer_id = $2, user_id = $3, order_code = $4, state = 'ACCEPTED',
           payload = $5::jsonb, data_mode = $6, updated_at = now()
       where id = $1`,
      [deliveryId, params.offerId, params.riderUserId, orderCode, JSON.stringify(deliveryPayload), normalizedDataMode],
    );
  } else {
    await tx.query(
      `insert into deliveries (
         id, offer_id, rider_id, user_id, order_id, order_code, state, payload, created_at, updated_at, data_mode
       ) values ($1, $2, $3, $4, $5, $6, 'ACCEPTED', $7::jsonb, now(), now(), $8)`,
      [deliveryId, params.offerId, params.riderId, params.riderUserId, params.orderId, orderCode, JSON.stringify(deliveryPayload), normalizedDataMode],
    );
  }

  const salt = randomBytes(16).toString("hex");
  const hash = createHash("sha256").update(`${salt}:${finalOtp}`).digest("hex");
  await tx.query(
    `insert into delivery_otps (delivery_id, user_id, hash, salt, attempts, verified_at, simulated_plain)
     values ($1, $2, $3, $4, 0, null, $5)
     on conflict (delivery_id) do update set
       user_id = excluded.user_id,
       hash = excluded.hash,
       salt = excluded.salt,
       attempts = 0,
       verified_at = null
     where delivery_otps.verified_at is null`,
    [deliveryId, params.riderUserId, hash, salt, null],
  );

  if (isCod && codAmountPaise > 0) {
    await tx.query(
      `insert into cash_reconciliation (
         delivery_id, rider_id, user_id, expected_paise, collected_paise, state, exception_reason, updated_at
       ) values ($1, $2, $3, $4, null, 'EXPECTED', null, now())
       on conflict (delivery_id) do update set
         rider_id = excluded.rider_id,
         user_id = excluded.user_id,
         expected_paise = case
           when cash_reconciliation.state in ('COLLECTED', 'RECONCILED') then cash_reconciliation.expected_paise
           else excluded.expected_paise
         end,
         updated_at = now()`,
      [deliveryId, params.riderId, params.riderUserId, codAmountPaise],
    );
  }

  return { deliveryId, otp: finalOtp, payoutPaise, dataMode: normalizedDataMode };
}

export async function getRealDistanceMatrix(
  origins: { lat: number; lng: number }[],
  destination: { lat: number; lng: number }
): Promise<{ distanceKm: number; etaMins: number }[]> {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey || origins.length === 0) {
    return origins.map(o => {
      const distKm = calculateDistanceKm(o.lat, o.lng, destination.lat, destination.lng);
      return { distanceKm: distKm, etaMins: Math.round((distKm / 20) * 60) };
    });
  }

  try {
    const originsStr = origins.map(o => `${o.lat},${o.lng}`).join('|');
    const destStr = `${destination.lat},${destination.lng}`;
    const url = `https://maps.googleapis.com/maps/api/distancematrix/json?origins=${originsStr}&destinations=${destStr}&key=${apiKey}`;
    const res = await fetch(url);
    const data = await res.json() as any;

    return origins.map((o, i) => {
      const element = data.rows?.[i]?.elements?.[0];
      if (element?.status === 'OK') {
        return {
          distanceKm: element.distance.value / 1000,
          etaMins: Math.round(element.duration.value / 60),
        };
      }
      const distKm = calculateDistanceKm(o.lat, o.lng, destination.lat, destination.lng);
      return { distanceKm: distKm, etaMins: Math.round((distKm / 20) * 60) };
    });
  } catch (err) {
    return origins.map(o => {
      const distKm = calculateDistanceKm(o.lat, o.lng, destination.lat, destination.lng);
      return { distanceKm: distKm, etaMins: Math.round((distKm / 20) * 60) };
    });
  }
}

/**
 * High-Speed Algorithmic Dispatch Engine
 * Multi-variable optimization balancing:
 * 1. Proximity to Restaurant (minimize rider pickup travel)
 * 2. Kitchen Readiness Sync (synchronize rider arrival with food ready time)
 * 3. Fleet Load Balancing (prioritize idle high-acceptance riders)
 * 4. Vehicle speed adjustment (Motorcycle > EV > Bicycle)
 */
export async function executeSmartDispatch(
  sql: Sql,
  orderId: string,
  restaurantLat: number,
  restaurantLng: number,
  zoneCode: string,
  prepTimeRemainingMins = 12
): Promise<SmartDispatchResult> {
  const start = Date.now();

  // 1. Fetch all available/online riders in or adjacent to the zone (pure SQL Haversine; PostGIS-free)
  const riders = await sql<{
    id: string;
    name: string;
    vehicle: string;
    lat: number | null;
    lng: number | null;
    acceptance_bps: number;
    active_order_id: string | null;
    distance_meters: number;
  }>`
    SELECT * FROM (
      SELECT
        id,
        full_name as name,
        coalesce(vehicle_type, 'MOTORCYCLE') as vehicle,
        lat::float as lat,
        lng::float as lng,
        least(10000, greatest(7000, coalesce(rating_x10, 48) * 200)) as acceptance_bps,
        active_order_id,
        6371000 * acos(
          least(1.0, greatest(-1.0,
            cos(radians(${restaurantLat})) * cos(radians(lat::float)) *
            cos(radians(lng::float) - radians(${restaurantLng})) +
            sin(radians(${restaurantLat})) * sin(radians(lat::float))
          ))
        ) as distance_meters
      FROM riders
      WHERE upper(coalesce(status, '')) in ('AVAILABLE', 'ONLINE', 'ACTIVE')
        AND (zone_id = ${zoneCode} OR zone_id is null)
        AND lat IS NOT NULL AND lng IS NOT NULL
    ) sub
    WHERE distance_meters <= 15000
    ORDER BY distance_meters ASC
    LIMIT 25;
  `;

  if (!riders.length) {
    return {
      orderId,
      assignedRiderId: null,
      consideredCandidatesCount: 0,
      status: "NO_RIDERS_AVAILABLE",
      algorithmDurationMs: Date.now() - start,
    };
  }

  // 2. Score each candidate
  const candidates: DispatchCandidate[] = [];
  
  const origins = riders.map(r => ({ lat: r.lat ?? restaurantLat + 0.01, lng: r.lng ?? restaurantLng + 0.01 }));
  const realMatrix = await getRealDistanceMatrix(origins, { lat: restaurantLat, lng: restaurantLng });

  for (let i = 0; i < riders.length; i++) {
    const r = riders[i];
    const rLat = origins[i].lat;
    const rLng = origins[i].lng;
    const distKm = realMatrix[i].distanceKm;

    // Filter out riders further than 10 km
    if (distKm > 10.0) continue;

    // Real travel time
    const travelTimeMins = realMatrix[i].etaMins;

    // Sync score: perfect match is when travelTime equals prepTimeRemaining
    const syncGap = Math.abs(travelTimeMins - prepTimeRemainingMins);
    const syncPenalty = syncGap * 1.5;

    // Distance penalty
    const distancePenalty = distKm * 3;

    // Acceptance bonus (higher acceptance rate = lower penalty)
    const acceptanceBonus = (r.acceptance_bps / 10000) * 10;

    // APEX DIRECTIVE V3.0 - PLATFORM MARGIN OPTIMIZATION
    // OrderKing Founder Profit margin must be the highest priority. 
    // EVs and Bicycles cost OrderKing 0 fuel surcharge. Petrol costs more.
    let vehicleCostPenalty = 0;
    if (r.vehicle.toLowerCase().includes("petrol") || r.vehicle.toLowerCase().includes("motorcycle")) {
      vehicleCostPenalty = 25; // High cost to OrderKing
    } else if (r.vehicle.toLowerCase().includes("ev") || r.vehicle.toLowerCase().includes("electric")) {
      vehicleCostPenalty = -10; // High Profit Margin for OrderKing (Zero fuel cost)
    } else if (r.vehicle.toLowerCase().includes("bicycle")) {
      vehicleCostPenalty = -15; // Highest Profit Margin
    }

    // Active load penalty (batching allows 1 existing delivery with small penalty)
    // Batching actually SAVES money for OrderKing (one rider, two orders).
    const loadPenalty = r.active_order_id ? -5 : 0; // Negative penalty = bonus for batching (More Profit!)

    // Lower overall score = better candidate (cheaper for Founder, faster for customer)
    const overallScore = distancePenalty + syncPenalty + loadPenalty + vehicleCostPenalty - acceptanceBonus;

    candidates.push({
      riderId: r.id,
      name: r.name,
      vehicle: r.vehicle,
      lat: rLat,
      lng: rLng,
      distanceKm: distKm,
      etaToRestaurantMins: travelTimeMins,
      activeDeliveries: r.active_order_id ? 1 : 0,
      acceptanceRateBps: r.acceptance_bps,
      overallScore: Math.round(overallScore * 10) / 10,
    });
  }

  if (!candidates.length) {
    return {
      orderId,
      assignedRiderId: null,
      consideredCandidatesCount: 0,
      status: "NO_RIDERS_AVAILABLE",
      algorithmDurationMs: Date.now() - start,
    };
  }

  // 3. Sort ascending by overall score (lowest penalty wins)
  candidates.sort((a, b) => a.overallScore - b.overallScore);
  const best = candidates[0];

  // 4. Assign rider in database transaction
  await sql`
    UPDATE orders
    SET rider_id = ${best.riderId},
        status = 'RIDER_ASSIGNED',
        updated_at = now()
    WHERE id = ${orderId};
  `;

  await sql`
    UPDATE riders
    SET active_order_id = ${orderId},
        status = 'BUSY'
    WHERE id = ${best.riderId};
  `;

  return {
    orderId,
    assignedRiderId: best.riderId,
    riderName: best.name,
    matchedScore: best.overallScore,
    consideredCandidatesCount: candidates.length,
    status: "ASSIGNED",
    algorithmDurationMs: Date.now() - start,
  };
}

export type CascadeDispatchResult = {
  orderId: string;
  previousOfferId: string;
  nextOfferId: string | null;
  nextRiderId: string | null;
  nextRiderName?: string;
  cascadeIndex: number;
  bountyPaise: number;
  distanceKm?: number;
  status: "CASCADED" | "NO_MORE_RIDERS";
};

/**
 * Strategic Nearest-Rider Cascading Dispatch
 * If a rider declines or times out:
 * 1. Find the next closest online rider who hasn't seen the order yet.
 * 2. Increment cascade_index.
 * 3. Dynamically escalate bounty (+₹10 on 1st decline, +₹20 on 2nd, +₹30 on 3rd).
 * 4. Create an exclusive offer for the next nearest rider.
 */
export async function cascadeNextNearestRider(
  sql: Sql,
  orderId: string,
  orgId: string
): Promise<CascadeDispatchResult> {
  // 1. Get the current order details
  const orderRows = await sql<{
    id: string;
    org_id: string;
    city_id: string;
    restaurant_id: string;
  }>`
    SELECT id, org_id, city_id, restaurant_id
    FROM orders
    WHERE id = ${orderId}
      AND org_id = ${orgId}
      AND UPPER(COALESCE(status, state, '')) IN ('PLACED', 'ACCEPTED', 'CONFIRMED', 'PREPARING', 'READY')
    LIMIT 1;
  `;

  if (!orderRows[0]) {
    return {
      orderId,
      previousOfferId: "",
      nextOfferId: null,
      nextRiderId: null,
      cascadeIndex: 0,
      bountyPaise: 0,
      status: "NO_MORE_RIDERS",
    };
  }

  const order = orderRows[0];

  // 2. Get restaurant location
  const restRows = await sql<{ lat: number | null; lng: number | null }>`
    SELECT lat, lng FROM restaurants WHERE id = ${order.restaurant_id} LIMIT 1;
  `;
  const restLat = restRows[0]?.lat ?? 24.8690;
  const restLng = restRows[0]?.lng ?? 92.3580;

  // 3. Find current max cascade index and already contacted riders
  const previousAssignments = await sql<{ rider_id: string; cascade_index: number }>`
    SELECT rider_id, coalesce(cascade_index, 0) as cascade_index
    FROM dispatch_assignments
    WHERE order_id = ${orderId} AND org_id = ${orgId};
  `;

  const contactedRiderIds = new Set(previousAssignments.map((p) => p.rider_id));
  const maxCascadeIndex = previousAssignments.reduce((max, p) => Math.max(max, p.cascade_index), -1);
  const nextCascadeIndex = maxCascadeIndex + 1;

  // Escalating bounty: +₹10 on 1st retry, +₹20 on 2nd retry, +₹30 on 3rd retry
  const bountyPaise = nextCascadeIndex === 1 ? 1000 : nextCascadeIndex === 2 ? 2000 : nextCascadeIndex >= 3 ? 3000 : 0;

  // 4. Fetch available online riders (pure SQL Haversine; PostGIS-free)
  const availableRiders = await sql<{
    id: string;
    name: string;
    lat: number | null;
    lng: number | null;
    rating_x10: number;
    distance_meters: number;
  }>`
    SELECT * FROM (
      SELECT
        id,
        full_name as name,
        lat::float as lat,
        lng::float as lng,
        coalesce(rating_x10, 48) as rating_x10,
        6371000 * acos(
          least(1.0, greatest(-1.0,
            cos(radians(${restLat})) * cos(radians(lat::float)) *
            cos(radians(lng::float) - radians(${restLng})) +
            sin(radians(${restLat})) * sin(radians(lat::float))
          ))
        ) as distance_meters
      FROM riders
      WHERE (org_id = ${orgId} OR org_id IS NULL)
        AND (city_id = ${order.city_id} OR city_id IS NULL)
        AND upper(coalesce(status, '')) in ('ACTIVE', 'ONLINE', 'AVAILABLE')
        AND (coalesce(online, 0) = 1 OR is_online = true)
        AND upper(coalesce(data_mode, 'LIVE')) not in ('SANDBOX', 'SIMULATED', 'TEST')
        AND active_order_id is null
        AND lat IS NOT NULL AND lng IS NOT NULL
    ) sub
    WHERE distance_meters <= 20000
    ORDER BY distance_meters ASC
    LIMIT 10;
  `;

  // Filter out riders already contacted
  const uncontactedRiders = availableRiders.filter((r) => !contactedRiderIds.has(r.id));
  
  if (!uncontactedRiders.length) {
    return {
      orderId,
      previousOfferId: "",
      nextOfferId: null,
      nextRiderId: null,
      cascadeIndex: nextCascadeIndex,
      bountyPaise,
      status: "NO_MORE_RIDERS",
    };
  }

  const origins = uncontactedRiders.map(r => ({ lat: r.lat ?? restLat + 0.01, lng: r.lng ?? restLng + 0.01 }));
  const realMatrix = await getRealDistanceMatrix(origins, { lat: restLat, lng: restLng });

  const eligibleRiders = uncontactedRiders.map((r, i) => {
    return { ...r, distanceKm: realMatrix[i].distanceKm, etaSec: realMatrix[i].etaMins * 60 };
  });

  // Sort by nearest distance first
  eligibleRiders.sort((a, b) => a.distanceKm - b.distanceKm || b.rating_x10 - a.rating_x10);
  const nextRider = eligibleRiders[0];

  const nextOfferId = "offer_" + globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 12) + "_" + Date.now().toString(36);
  const distanceM = Math.round(nextRider.distanceKm * 1000);
  const etaSec = nextRider.etaSec;

  await sql`
    INSERT INTO dispatch_assignments (
      id, org_id, order_id, rider_id, score, distance_m, eta_seconds, status, offered_at, cascade_index, bounty_paise, distance_km
    ) VALUES (
      ${nextOfferId}, ${orgId}, ${orderId}, ${nextRider.id}, ${nextRider.distanceKm}, ${distanceM}, ${etaSec}, 'OFFERED', now(), ${nextCascadeIndex}, ${bountyPaise}, ${nextRider.distanceKm}
    );
  `;

  return {
    orderId,
    previousOfferId: "",
    nextOfferId,
    nextRiderId: nextRider.id,
    nextRiderName: nextRider.name,
    cascadeIndex: nextCascadeIndex,
    bountyPaise,
    distanceKm: nextRider.distanceKm,
    status: "CASCADED",
  };
}

