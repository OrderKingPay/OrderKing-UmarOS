import { afterAll, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

const mockHeaders = new Headers();
const setCookieJar: Array<{ name: string; value: string }> = [];

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const builder: any = {
      middleware: () => builder,
      validator: () => builder,
      handler: (handler: any) => handler,
    };
    return builder;
  },
  createMiddleware: () => {
    const mw: any = {
      middleware: () => mw,
      client: () => mw,
      server: () => mw,
      validator: () => mw,
    };
    return mw;
  },
}));

vi.mock("@tanstack/start-client-core", () => ({
  createServerFn: () => {
    const builder: any = {
      middleware: () => builder,
      validator: () => builder,
      handler: (handler: any) => handler,
    };
    return builder;
  },
}));

vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () =>
    new Request("https://orderkingpay.com/login", {
      headers: mockHeaders,
    }),
  getCookie: (name: string) => {
    const hit = setCookieJar.find((c) => c.name === name);
    return hit?.value ?? null;
  },
  setCookie: (name: string, value: string) => {
    setCookieJar.push({ name, value });
  },
  getResponseHeaders: () => new Headers(),
  setResponseHeader: () => {},
  getRequestHeader: (name: string) => mockHeaders.get(name),
}));

const capturedOtps: Array<{ phone: string; otp: string }> = [];

vi.mock("@/lib/server/sms-gateway", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/sms-gateway")>();
  return {
    ...actual,
    dispatchOtpSms: vi.fn(async ({ phone, otp }: { phone: string; otp: string }) => {
      capturedOtps.push({ phone, otp });
      return {
        success: true,
        provider: "fast2sms_otp" as const,
        messageId: `msg_test_${Date.now()}`,
        providerNotice: `Code dispatched to +91-${phone}.`,
      };
    }),
  };
});

import { auth } from "@/lib/auth/server";
import { getSessionUser } from "@/lib/auth/verify.server";
import { isSupabaseConfigured } from "@/lib/db-cloud";
import { getSql } from "@/lib/db";
import {
  issueCustomerOtpChallenge,
  authenticateVerifiedCustomer,
} from "@/lib/server/phone-auth.server";
import {
  resolveNearestServiceZone,
  pickNearestOutlet,
  buildQuote,
  type ServiceZoneRow,
} from "@/lib/server/quote";
import { buildItemizedOrderLines } from "@/lib/server/hdmaster-order-read";
import { Route as RestaurantApiRoute } from "@/routes/api/restaurant";

const TEST_PHONE = "9000099988";
const createdUserIds: string[] = [];

afterAll(async () => {
  try {
    const sql = await getSql();
    await sql`DELETE FROM otp_challenges WHERE phone = ${TEST_PHONE}`;
    const users = await sql<{ id: string }>`
      SELECT id FROM "user" WHERE email = ${`${TEST_PHONE}@phone.orderkingpay.com`}
    `;
    const allIds = [...new Set([...createdUserIds, ...users.map((u) => u.id)])];
    for (const uid of allIds) {
      await sql`DELETE FROM "session" WHERE "userId" = ${uid}`;
      await sql`DELETE FROM "account" WHERE "userId" = ${uid}`;
      await sql`DELETE FROM kingpay_wallets WHERE user_id = ${uid}`;
      await sql`DELETE FROM profiles WHERE id = ${uid} OR user_id = ${uid}`;
      await sql`DELETE FROM "user" WHERE id = ${uid}`;
    }
  } catch (err) {
    console.warn("Test cleanup warning:", err);
  }
});

describe("OrderKing Customer Platform Critical Blockers", () => {
  it(
    "Blocker #1: issues salted OTP challenge, authenticates via Kysely Postgres adapter, and verifies Better Auth session",
    async () => {
      const issued = await issueCustomerOtpChallenge({ phone: TEST_PHONE });
      expect(issued.success).toBe(true);
      expect(issued.phone).toBe(TEST_PHONE);
      expect("debugOtp" in issued).toBe(false);
      expect("whatsAppOtpUrl" in issued).toBe(false);

      const captured = capturedOtps.find((c) => c.phone === TEST_PHONE);
      expect(captured).toBeDefined();
      expect(captured!.otp).toMatch(/^\d{6}$/);

      const sql = await getSql();
      const challengeRows = await sql<{ code_hash: string; consumed_at: string | null }>`
        SELECT code_hash, consumed_at::text AS consumed_at
        FROM otp_challenges
        WHERE phone = ${TEST_PHONE}
        ORDER BY created_at DESC
        LIMIT 1
      `;
      expect(challengeRows).toHaveLength(1);
      expect(challengeRows[0]!.code_hash).toMatch(/^[a-f0-9]{32}:[a-f0-9]{64}$/);
      expect(challengeRows[0]!.consumed_at).toBeNull();

      await expect(
        authenticateVerifiedCustomer({ phone: TEST_PHONE, otp: "000000" }),
      ).rejects.toThrow(/Invalid or expired OTP/i);

      const verified = await authenticateVerifiedCustomer({
        phone: TEST_PHONE,
        otp: captured!.otp,
        name: "Test Customer",
      });
      createdUserIds.push(verified.userId);

      expect(verified.success).toBe(true);
      expect(verified.verified).toBe(true);
      expect(verified.userId).toMatch(/^usr_/);
      expect(verified.bearerToken).toBeTruthy();

      const afterConsume = await sql<{ consumed_at: string | null }>`
        SELECT consumed_at::text AS consumed_at
        FROM otp_challenges
        WHERE phone = ${TEST_PHONE}
        ORDER BY created_at DESC
        LIMIT 1
      `;
      expect(afterConsume[0]?.consumed_at).not.toBeNull();

      const accountRows = await sql<{ id: string; providerId: string }>`
        SELECT "id", "providerId"
        FROM "account"
        WHERE "userId" = ${verified.userId} AND "providerId" = 'credential'
      `;
      expect(accountRows).toHaveLength(1);

      const sessionRows = await sql<{ id: string; token: string }>`
        SELECT "id", "token"
        FROM "session"
        WHERE "userId" = ${verified.userId}
      `;
      expect(sessionRows.length).toBeGreaterThanOrEqual(1);

      const sessionViaBearer = await auth.api.getSession({
        headers: new Headers({
          authorization: `Bearer ${verified.bearerToken}`,
          host: "orderkingpay.com",
        }),
      });
      expect(sessionViaBearer?.user?.id).toBe(verified.userId);

      mockHeaders.set("authorization", `Bearer ${verified.bearerToken}`);
      mockHeaders.set("host", "orderkingpay.com");
      try {
        const verifiedUser = await getSessionUser();
        expect(verifiedUser?.id).toBe(verified.userId);
      } finally {
        mockHeaders.delete("authorization");
        mockHeaders.delete("host");
      }

      // Replay must be rejected once consumed
      await expect(
        authenticateVerifiedCustomer({ phone: TEST_PHONE, otp: captured!.otp }),
      ).rejects.toThrow(/already been used/i);
    },
    30000,
  );

  it("Blocker #2 (pure): resolveNearestServiceZone & pickNearestOutlet resolve geo hubs and multi-outlet brands accurately", () => {
    const sampleZones: ServiceZoneRow[] = [
      {
        id: "zne_1",
        name: "Test",
        min_order_paise: 9900,
        delivery_base_paise: 1500,
        delivery_per_km_paise: 500,
        delivery_free_over_paise: 39900,
        center_lat: 0,
        center_lng: 0,
        radius_km: 10,
      },
      {
        id: "del-cp",
        name: "Connaught Place",
        min_order_paise: 9900,
        delivery_base_paise: 1500,
        delivery_per_km_paise: 500,
        delivery_free_over_paise: 39900,
        center_lat: 28.6315,
        center_lng: 77.2167,
        radius_km: 15,
      },
      {
        id: "guwahati_core",
        name: "Guwahati Central Hub",
        min_order_paise: 9900,
        delivery_base_paise: 1500,
        delivery_per_km_paise: 500,
        delivery_free_over_paise: 39900,
        center_lat: 26.1445,
        center_lng: 91.7362,
        radius_km: 35,
      },
      {
        id: "karimganj_core",
        name: "Karimganj / Sribhumi Core",
        min_order_paise: 9900,
        delivery_base_paise: 1500,
        delivery_per_km_paise: 500,
        delivery_free_over_paise: 39900,
        center_lat: 24.8688,
        center_lng: 92.3511,
        radius_km: 25,
      },
    ];

    const resolvedGeoGhy = resolveNearestServiceZone(sampleZones, 26.155, 91.77, "geo-2615-9177");
    expect(resolvedGeoGhy.id).toBe("guwahati_core");

    const resolvedStaleZoneId = resolveNearestServiceZone(sampleZones, 24.869, 92.352, "del-cp");
    expect(resolvedStaleZoneId.id).toBe("karimganj_core");

    const outlets = [
      { id: "out_cp", lat: 28.6315, lng: 77.2167, zone_id: "del-cp" },
      { id: "out_ghy", lat: 26.1445, lng: 91.7362, zone_id: "guwahati_core" },
      { id: "out_kqj", lat: 24.8688, lng: 92.3511, zone_id: "karimganj_core" },
    ];
    expect(pickNearestOutlet(outlets, 26.155, 91.77, "guwahati_core").id).toBe("out_ghy");
    expect(pickNearestOutlet(outlets, 24.8688, 92.3511, "karimganj_core").id).toBe("out_kqj");
  });

  it(
    "Blocker #2 (live DB): /api/restaurant and buildQuote pick local Guwahati outlet for multi-outlet Kake Da Hotel with geo zoneId",
    async () => {
      const sql = await getSql();
      const restaurants = await sql<{
        id: string;
        slug: string;
        menu_item_id: string;
        ghy_outlet_id: string;
        cp_outlet_id: string;
      }>`
        SELECT r.id, r.slug,
               (SELECT mi.id FROM menu_items mi WHERE mi.restaurant_id = r.id AND mi.available = true LIMIT 1) AS menu_item_id,
               (SELECT ro.id FROM restaurant_outlets ro WHERE ro.restaurant_id = r.id AND ro.zone_id = 'guwahati_core' AND ro.active = true LIMIT 1) AS ghy_outlet_id,
               (SELECT ro.id FROM restaurant_outlets ro WHERE ro.restaurant_id = r.id AND ro.zone_id = 'del-cp' AND ro.active = true LIMIT 1) AS cp_outlet_id
        FROM restaurants r
        WHERE r.active = true
          AND EXISTS (SELECT 1 FROM restaurant_outlets ro WHERE ro.restaurant_id = r.id AND ro.zone_id = 'guwahati_core' AND ro.active = true)
          AND EXISTS (SELECT 1 FROM restaurant_outlets ro WHERE ro.restaurant_id = r.id AND ro.zone_id = 'del-cp' AND ro.active = true)
        ORDER BY CASE WHEN lower(r.name) LIKE '%kake da hotel%' THEN 0 ELSE 1 END, r.name ASC
        LIMIT 1
      `;
      expect(restaurants.length).toBe(1);
      const target = restaurants[0]!;
      expect(target.menu_item_id).toBeTruthy();

      const apiHandler = (RestaurantApiRoute.options as any)?.server?.handlers?.GET;
      expect(apiHandler).toBeDefined();
      const res = await apiHandler({
        request: new Request(
          `https://orderkingpay.com/api/restaurant?slug=${encodeURIComponent(target.slug)}&lat=26.155&lng=91.77&zoneId=geo-26155-91770`,
        ),
      });
      expect(res.status).toBe(200);
      const payload = await res.json();
      expect(payload.restaurant?.outletId).toBe(target.ghy_outlet_id);
      expect(payload.restaurant?.outletId).not.toBe(target.cp_outlet_id);

      // Canonical alias slug resolution: /api/restaurant?slug=kake-da-hotel resolves kake-da-hotel-cp cleanly
      if (target.slug.endsWith("-cp")) {
        const bareSlug = target.slug.slice(0, -3);
        const aliasRes = await apiHandler({
          request: new Request(
            `https://orderkingpay.com/api/restaurant?slug=${encodeURIComponent(bareSlug)}&lat=26.155&lng=91.77&zoneId=geo-26155-91770`,
          ),
        });
        expect(aliasRes.status).toBe(200);
        const aliasPayload = await aliasRes.json();
        expect(aliasPayload.restaurant?.card?.id).toBe(target.id);
        expect(aliasPayload.restaurant?.outletId).toBe(target.ghy_outlet_id);
      }

      const missingRes = await apiHandler({
        request: new Request(
          "https://orderkingpay.com/api/restaurant?slug=nonexistent-kitchen-xyz-999&lat=26.155&lng=91.77",
        ),
      });
      expect(missingRes.status).toBe(200);
      const missingPayload = await missingRes.json();
      expect(missingPayload.restaurant).toBeNull();

      const built = await buildQuote(
        {
          restaurantId: target.id,
          zoneId: "geo-26155-91770",
          lat: 26.155,
          lng: 91.77,
          lines: [
            {
              itemId: target.menu_item_id,
              variantId: null,
              addonIds: [],
              quantity: 1,
              instructions: "",
            },
          ],
        },
        false,
      );
      expect(built.zoneId).toBe("guwahati_core");
      expect(built.result.isDeliverable).toBe(true);
      expect(built.result.quote.totalPaise).toBeGreaterThan(0);
    },
    30000,
  );

  it("Blocker #3 & #4: removes fake Supabase JWT, builds itemized GST Sec 9(5) lines, and enforces native SSE + review ownership", () => {
    expect(isSupabaseConfigured).toBe(false);

    const dbCloudSrc = fs.readFileSync(path.resolve("src/lib/db-cloud.ts"), "utf8");
    expect(dbCloudSrc).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");

    const useSseSrc = fs.readFileSync(path.resolve("src/lib/hooks/use-order-sse.ts"), "utf8");
    expect(useSseSrc).toContain("/api/orders/");
    expect(useSseSrc).toContain("/stream");
    expect(useSseSrc).toContain("EventSource");

    const itemized = buildItemizedOrderLines({
      items: [{ name: "Dal Makhani", qty: 2, unit_paise: 18000 }],
      totalPaise: 43800,
      rowMoney: {
        food_subtotal_paise: 36000,
        packaging_paise: 1500,
        delivery_fee_paise: 3000,
        service_fee_paise: 1500,
        tax_paise: 1800,
        total_paise: 43800,
      },
    });
    const codes = itemized.map((l) => l.code);
    expect(codes).toEqual(["FOOD", "PACKAGING", "DELIVERY", "SERVICE", "TAX", "TOTAL"]);
    expect(itemized.find((l) => l.code === "TAX")?.amountPaise).toBe(1800);
    expect(itemized.find((l) => l.code === "TOTAL")?.amountPaise).toBe(43800);

    const reviewsSrc = fs.readFileSync(path.resolve("src/lib/server/reviews.ts"), "utf8");
    expect(reviewsSrc).toContain("c.display_ref = ${userId}");
    expect(reviewsSrc).toContain("ORDER_REVIEWED");
  });
});
