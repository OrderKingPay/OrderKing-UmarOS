import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getSql } from "../../db.ts";
import { ensureWorkspace } from "./workspace.server.ts";
import { handleCustomerOrderHttp } from "./customer-order-http.server.ts";
import { handleRiderOffersHttp } from "./rider-dispatch-http.server.ts";
import { handleRiderOrderTransition } from "./rider-http.server.ts";
import { computeStatutoryRiderPayoutPaise } from "../orders/smart-dispatch.server.ts";

describe("Ecosystem P0 Blocker Verification (Order, PriceLines, Rider Offers/OTPs, Payout, No Duplicate DELIVERED, CSP)", () => {
  const ts = Date.now();
  const cityId = `city_p0sync_${ts}`;
  const zoneId = `zne_p0sync_${ts}`;
  const restId = `rst_p0sync_${ts}`;
  const outletId = `out_p0sync_${ts}`;
  const catId = `cat_p0sync_${ts}`;
  const itemId = `itm_p0sync_${ts}`;
  const riderId = `rdr_p0sync_${ts}`;
  const riderUserId = `rusr_p0sync_${ts}`;
  const offerId = `off_p0sync_${ts}`;
  const customerRef = `cus_ref_p0sync_${ts}`;

  let createdOrderId = "";
  let createdDeliveryId = "";
  let deliveryOtp = "";
  let ws: Awaited<ReturnType<typeof ensureWorkspace>>;
  let origToken: string | undefined;
  let origUserId: string | undefined;
  const testToken = `srv_p0sync_token_${ts}`;

  beforeAll(async () => {
    origToken = process.env.ORDERKING_SERVICE_TOKEN;
    origUserId = process.env.ORDERKING_SERVICE_USER_ID;

    ws = await ensureWorkspace("hmhabibullah9@gmail.com");
    process.env.ORDERKING_SERVICE_TOKEN = testToken;
    process.env.ORDERKING_SERVICE_USER_ID = ws.ctx.userId;

    const sql = await getSql();
    await sql`INSERT INTO cities (id, name, state, data_label, active) VALUES (${cityId}, 'SilcharP0', 'Assam', 'LIVE', true) ON CONFLICT DO NOTHING`;
    await sql`INSERT INTO service_zones (id, city_id, name, min_order_paise, delivery_base_paise, delivery_per_km_paise, radius_km, center_lat, center_lng, active) VALUES (${zoneId}, ${cityId}, 'Silchar Test Zone', 0, 2500, 1000, 15, 24.8333, 92.7789, true) ON CONFLICT DO NOTHING`;
    await sql`
      INSERT INTO restaurants (id, org_id, city_id, zone_id, name, slug, address, phone_masked, commission_bps, data_label, data_mode, lat, lng, status, verification_status, active)
      VALUES (${restId}, ${ws.ctx.orgId}, ${cityId}, ${zoneId}, 'Barak P0 Kitchen', ${restId}, 'Club Road, Silchar', '+919800000001', 1800, 'REAL', 'LIVE', 24.8333, 92.7789, 'ACTIVE', 'VERIFIED', true)
      ON CONFLICT DO NOTHING
    `;
    await sql`
      INSERT INTO restaurant_outlets (id, restaurant_id, zone_id, name, address_line, area, lat, lng, data_label, open_override, active, commission_bps)
      VALUES (${outletId}, ${restId}, ${zoneId}, 'Barak P0 Outlet', 'Club Road, Silchar', 'Silchar', 24.8333, 92.7789, 'REAL', true, true, 1800)
      ON CONFLICT DO NOTHING
    `;
    await sql`INSERT INTO menu_categories (id, restaurant_id, name_en, name_bn, sort_order) VALUES (${catId}, ${restId}, 'Main', 'মেইন', 0) ON CONFLICT DO NOTHING`;
    await sql`
      INSERT INTO menu_items (id, org_id, restaurant_id, category_id, name_en, name_bn, name, base_price_paise, price_paise, available, data_label)
      VALUES (${itemId}, ${ws.ctx.orgId}, ${restId}, ${catId}, 'Chicken Thali', 'চিকেন থালি', 'Chicken Thali', 25000, 25000, true, 'REAL')
      ON CONFLICT DO NOTHING
    `;
    await sql`
      INSERT INTO riders (id, user_id, org_id, city_id, full_name, phone, status, kyc_status, online, is_online, data_mode, lat, lng)
      VALUES (${riderId}, ${riderUserId}, ${ws.ctx.orgId}, ${cityId}, 'P0 Sync Rider', '+919800000002', 'ONLINE', 'VERIFIED', 1, true, 'LIVE', 24.8350, 92.7800)
      ON CONFLICT DO NOTHING
    `;
  });

  afterAll(async () => {
    const sql = await getSql();
    if (createdDeliveryId) {
      await sql`DELETE FROM delivery_otps WHERE delivery_id = ${createdDeliveryId}`;
      await sql`DELETE FROM deliveries WHERE id = ${createdDeliveryId}`;
    }
    if (createdOrderId) {
      await sql`DELETE FROM deliveries WHERE order_id = ${createdOrderId}`;
      await sql`DELETE FROM king_coins_ledger WHERE order_id = ${createdOrderId}`;
      await sql`DELETE FROM order_events WHERE order_id = ${createdOrderId}`;
      await sql`DELETE FROM order_price_lines WHERE order_id = ${createdOrderId}`;
      await sql`DELETE FROM order_items WHERE order_id = ${createdOrderId}`;
      await sql`DELETE FROM dispatch_assignments WHERE order_id = ${createdOrderId}`;
      await sql`DELETE FROM orders WHERE id = ${createdOrderId}`;
    }
    await sql`DELETE FROM idempotency_keys WHERE key LIKE ${`p0sync_${ts}%`}`;
    await sql`DELETE FROM customers WHERE display_ref = ${customerRef}`;
    await sql`DELETE FROM riders WHERE id = ${riderId}`;
    await sql`DELETE FROM menu_items WHERE id = ${itemId}`;
    await sql`DELETE FROM menu_categories WHERE id = ${catId}`;
    await sql`DELETE FROM restaurant_outlets WHERE id = ${outletId}`;
    await sql`DELETE FROM restaurants WHERE id = ${restId}`;
    await sql`DELETE FROM service_zones WHERE id = ${zoneId}`;
    await sql`DELETE FROM cities WHERE id = ${cityId}`;

    if (origToken === undefined) delete process.env.ORDERKING_SERVICE_TOKEN;
    else process.env.ORDERKING_SERVICE_TOKEN = origToken;
    if (origUserId === undefined) delete process.env.ORDERKING_SERVICE_USER_ID;
    else process.env.ORDERKING_SERVICE_USER_ID = origUserId;
  });

  it("creates order with authentic commission_bps and itemized order_price_lines atomically", async () => {
    const req = new Request("https://admin.orderkingpay.com/v1/admin/customer-orders", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${testToken}`,
        "Idempotency-Key": `p0sync_${ts}_cust_create`,
      },
      body: JSON.stringify({
        customerRef,
        restaurantId: restId,
        cityId,
        zoneId,
        paymentMethod: "RAZORPAY_ONLINE",
        foodPaise: 25000,
        restaurantDiscountPaise: 0,
        platformDiscountPaise: 0,
        deliveryFeePaise: 3000,
        serviceFeePaise: 750,
        taxPaise: 1250,
        totalPaise: 30000,
        commissionPaise: 4500,
        address: {
          line1: "Premtala, Silchar",
          area: "Silchar",
          lat: 24.8550,
          lng: 92.7980,
        },
        lines: [
          {
            itemId,
            name: "Chicken Thali",
            qty: 1,
            unitPaise: 25000,
          },
        ],
      }),
    });

    const res = await handleCustomerOrderHttp(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { orderId: string; deliveryOtp: string } };
    createdOrderId = body.data.orderId;
    deliveryOtp = body.data.deliveryOtp;
    expect(createdOrderId).toBeTruthy();

    const sql = await getSql();
    const ordRows = await sql<{ commission_bps: number; commission_paise: number; rider_payout_paise: number }>`
      SELECT commission_bps, commission_paise, rider_payout_paise FROM orders WHERE id = ${createdOrderId}
    `;
    expect(ordRows[0].commission_bps).toBe(1800);
    expect(ordRows[0].commission_paise).toBe(4500);

    const priceLines = await sql<{ code: string; amount_paise: number; sort_order: number }>`
      SELECT code, amount_paise, sort_order FROM order_price_lines WHERE order_id = ${createdOrderId} ORDER BY sort_order ASC
    `;
    expect(priceLines.map((l) => l.code)).toEqual(["FOOD", "DELIVERY", "PLATFORM_FEE", "TAX", "TOTAL"]);
    expect(priceLines.find((l) => l.code === "TOTAL")?.amount_paise).toBe(30000);
  });

  it("syncs deliveries, delivery_otps, rider_payout_paise, and avoids duplicate DELIVERED order_events across dispatch and completion", async () => {
    const sql = await getSql();
    await sql`UPDATE orders SET status = 'READY', state = 'READY' WHERE id = ${createdOrderId}`;
    await sql`
      INSERT INTO dispatch_assignments (id, org_id, order_id, rider_id, score, distance_km, distance_m, eta_seconds, status, offered_at, bounty_paise)
      VALUES (${offerId}, ${ws.ctx.orgId}, ${createdOrderId}, ${riderId}, 95, 4.5, 4500, 600, 'OFFERED', now(), 1000)
    `;

    const acceptReq = new Request("https://admin.orderkingpay.com/v1/admin/rider-offers", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${testToken}`,
        "Idempotency-Key": `p0sync_${ts}_offer_accept`,
        "X-Order-King-Rider-User-Id": riderUserId,
      },
      body: JSON.stringify({ offerId, decision: "ACCEPT" }),
    });
    const acceptRes = await handleRiderOffersHttp(acceptReq);
    expect(acceptRes.status).toBe(200);
    const acceptJson = (await acceptRes.json()) as { data: { deliveryId: string; expectedPayoutPaise: number; status: string } };
    createdDeliveryId = acceptJson.data.deliveryId;
    expect(acceptJson.data.status).toBe("ACCEPTED");
    expect(acceptJson.data.expectedPayoutPaise).toBeGreaterThanOrEqual(3500);

    const delRows = await sql<{ id: string; state: string; data_mode: string; order_id: string }>`
      SELECT id, state, data_mode, order_id FROM deliveries WHERE id = ${createdDeliveryId}
    `;
    expect(delRows[0]?.state).toBe("ACCEPTED");
    expect(delRows[0]?.data_mode).toBe("LIVE");
    expect(delRows[0]?.order_id).toBe(createdOrderId);

    const otpRows = await sql<{ hash: string; salt: string; verified_at: string | null }>`
      SELECT hash, salt, verified_at FROM delivery_otps WHERE delivery_id = ${createdDeliveryId}
    `;
    expect(otpRows[0]?.hash).toBe(createHash("sha256").update(`${otpRows[0]!.salt}:${deliveryOtp}`).digest("hex"));
    expect(otpRows[0]?.verified_at).toBeNull();

    const makeTransitionReq = (keySuffix: string) =>
      new Request(`https://admin.orderkingpay.com/v1/admin/orders/${createdOrderId}/rider-transition`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${testToken}`,
          "X-Order-King-Rider-User-Id": riderUserId,
          "Idempotency-Key": `p0sync_${ts}_${keySuffix}`,
        },
      });

    for (const [step, from, to] of [
      ["pickup", "RIDER_ASSIGNED", "PICKED_UP"],
      ["otw", "PICKED_UP", "ON_THE_WAY"],
      ["arrive", "ON_THE_WAY", "ARRIVING"],
      ["deliver", "ARRIVING", "DELIVERED"],
    ] as const) {
      const trRes = await handleRiderOrderTransition(makeTransitionReq(step), {
        orderId: createdOrderId,
        riderId,
        from,
        to,
        idempotencyKey: `p0sync_${ts}_${step}`,
      });
      if (trRes.status !== 200) {
        throw new Error(`Transition ${from}->${to} failed (${trRes.status}): ${await trRes.text()}`);
      }
      expect(trRes.status).toBe(200);
    }

    // Even if order reverts to ARRIVING and re-transitions to DELIVERED, DELIVERED event must not duplicate
    await sql`UPDATE orders SET status = 'ARRIVING', state = 'ARRIVING' WHERE id = ${createdOrderId}`;
    const secondDeliverRes = await handleRiderOrderTransition(makeTransitionReq("deliver_retry"), {
      orderId: createdOrderId,
      riderId,
      from: "ARRIVING",
      to: "DELIVERED",
      idempotencyKey: `p0sync_${ts}_deliver_retry`,
    });
    expect(secondDeliverRes.status).toBe(200);

    const ordDone = await sql<{ status: string; rider_payout_paise: number }>`
      SELECT status, rider_payout_paise FROM orders WHERE id = ${createdOrderId}
    `;
    expect(ordDone[0].status).toBe("DELIVERED");
    expect(ordDone[0].rider_payout_paise).toBeGreaterThanOrEqual(6500); // 3500 floor + 2.5km*800 (platform_settings) + 1000 bounty

    const delDone = await sql<{ state: string }>`SELECT state FROM deliveries WHERE id = ${createdDeliveryId}`;
    expect(delDone[0].state).toBe("DELIVERED");

    const otpDone = await sql<{ verified_at: string | null }>`SELECT verified_at::text FROM delivery_otps WHERE delivery_id = ${createdDeliveryId}`;
    expect(otpDone[0].verified_at).toBeTruthy();

    const deliveredEvents = await sql<{ id: string }>`
      SELECT id FROM order_events WHERE order_id = ${createdOrderId} AND upper(coalesce(to_status, new_state, '')) = 'DELIVERED'
    `;
    expect(deliveredEvents.length).toBe(1);
  }, 120_000);

  it("enforces statutory minimum floor on rider payout helper and verifies login CSP headers", () => {
    expect(computeStatutoryRiderPayoutPaise({ distanceKm: 0.5 })).toBe(3500);
    expect(computeStatutoryRiderPayoutPaise({ distanceKm: 5, bountyPaise: 1000, waitPayPaise: 400 })).toBe(8500);

    const headersContent = fs.readFileSync(path.resolve(__dirname, "../../../../public/_headers"), "utf8");
    expect(headersContent).toContain("https://fonts.googleapis.com");
    expect(headersContent).toContain("https://fonts.gstatic.com");
    expect(headersContent).toContain("https://static.cloudflareinsights.com");

    const mwContent = fs.readFileSync(path.resolve(__dirname, "../../../../server/middleware/01-security-and-rate-limit.ts"), "utf8");
    expect(mwContent).toContain("https://fonts.googleapis.com");
    expect(mwContent).toContain("https://fonts.gstatic.com");
    expect(mwContent).toContain("https://static.cloudflareinsights.com");
  });
});
