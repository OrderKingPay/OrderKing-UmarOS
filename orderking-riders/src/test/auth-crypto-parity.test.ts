import { describe, it, expect, vi, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { sha256Hex } from "../lib/rider/crypto-util";
import { hashOtp, verifyOtpHash } from "../lib/rider/otp";
import { PgStore } from "../lib/rider/pg-store";
import { RiderEngine, todayRange } from "../lib/rider/engine";
import { MemoryStore } from "../lib/rider/memory-store";
import type { Sql } from "../lib/db";
import type { Delivery, DispatchOffer } from "../lib/rider/types";

describe("Auth Client, SHA-256 & PgStore Parity", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe("1. FIPS 180-4 SHA-256 Parity with node:crypto", () => {
    const vectors = [
      "",
      "abc",
      "4829",
      "a".repeat(55), // 55-byte single-block boundary
      "a".repeat(56), // 56-byte multi-block padding boundary
      "a".repeat(64),
      "orderking-otp-verification-".repeat(5),
      "₹35 অসমীয়া 🚀 Guwahati GS Road", // Multi-byte UTF-8
    ];

    for (const input of vectors) {
      it(`matches node:crypto sha256 identically for input length=${input.length}`, () => {
        const expected = createHash("sha256").update(input, "utf8").digest("hex");
        expect(sha256Hex(input)).toBe(expected);
      });
    }

    it("verifies HDmaster salt:otp SHA-256 hashes identically via verifyOtpHash", () => {
      const salt = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
      const otp = "4829";
      const hdMasterHash = createHash("sha256").update(`${salt}:${otp}`, "utf8").digest("hex");
      expect(hashOtp(otp, salt)).toBe(hdMasterHash);
      expect(verifyOtpHash(otp, salt, hdMasterHash)).toBe(true);
      expect(verifyOtpHash("0000", salt, hdMasterHash)).toBe(false);
    });
  });

  describe("2. Better Auth Client Proxy (/api/auth/fetch-options/method/to-upper-case guard)", () => {
    it("never fires /fetch-options/method/to-upper-case or /sign-in/bind URLs", async () => {
      const calledUrls: string[] = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        calledUrls.push(url);
        return new Response(JSON.stringify(null), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch;

      const { authClient, getOrderKingSession } = await import("../lib/auth/client");

      expect(typeof authClient.signIn.email).toBe("function");
      expect(typeof authClient.signUp.email).toBe("function");

      await getOrderKingSession();
      await authClient.getSession();

      expect(calledUrls.some((u) => u.includes("/api/auth/get-session"))).toBe(true);
      expect(calledUrls.some((u) => u.includes("fetch-options"))).toBe(false);
      expect(calledUrls.some((u) => u.includes("to-upper-case"))).toBe(false);
      expect(calledUrls.some((u) => u.includes("/sign-in/bind"))).toBe(false);
    });
  });

  describe("3. PgStore DELIVERED Event Deduplication & rider_payout_paise Sync", () => {
    it("syncs orders.rider_payout_paise and guards duplicate DELIVERED events", async () => {
      const orderEvents: Array<{ order_id: string; to_status: string; new_state: string }> = [
        { order_id: "ord_123", to_status: "ARRIVING", new_state: "ARRIVING" },
      ];
      let capturedOrderPayout: unknown = null;
      const recordedQueries: Array<{ sql: string; params: unknown[] }> = [];

      const run = async <T>(text: string, params: unknown[] = []): Promise<T[]> => {
        recordedQueries.push({ sql: text, params });
        if (text.includes("information_schema.columns")) {
          if (params[0] === "orders") {
            return [
              { column_name: "id" },
              { column_name: "status" },
              { column_name: "state" },
              { column_name: "rider_payout_paise" },
              { column_name: "payment_status" },
              { column_name: "delivered_at" },
            ] as T[];
          }
          if (params[0] === "order_events") {
            return [
              { column_name: "id" },
              { column_name: "order_id" },
              { column_name: "from_status" },
              { column_name: "to_status" },
              { column_name: "previous_state" },
              { column_name: "new_state" },
            ] as T[];
          }
          return [] as T[];
        }
        if (text.includes("UPDATE orders")) {
          capturedOrderPayout = params[2];
          return [] as T[];
        }
        if (text.includes("INSERT INTO order_events")) {
          const orderId = String(params[1]);
          const toStatus = String(params[3]).toUpperCase();
          const hasDelivered = orderEvents.some(
            (e) => e.order_id === orderId && e.to_status.toUpperCase() === "DELIVERED",
          );
          const lastStatus = orderEvents[orderEvents.length - 1]?.to_status.toUpperCase() ?? "";
          if (!(toStatus === "DELIVERED" && hasDelivered) && lastStatus !== toStatus) {
            orderEvents.push({ order_id: orderId, to_status: toStatus, new_state: toStatus });
          }
          return [] as T[];
        }
        return [] as T[];
      };

      const fakeSql = (async <T>(strings: TemplateStringsArray, ...values: unknown[]) => {
        let text = strings[0];
        for (let i = 0; i < values.length; i++) text += `$${i + 1}${strings[i + 1]}`;
        return run<T>(text, values);
      }) as unknown as Sql;
      fakeSql.query = run;
      fakeSql.transaction = async <T>(cb: (tx: Sql) => Promise<T>) => cb(fakeSql);

      const store = new PgStore(fakeSql);
      const now = new Date().toISOString();
      const delivered: Delivery = {
        id: "del_123",
        offerId: "off_123",
        orderId: "ord_123",
        orderCode: "OK1234",
        userId: "usr_1",
        riderId: "rid_1",
        state: "DELIVERED",
        restaurant: {
          id: "rest_1",
          name: "Spice Hub",
          address: "GS Road",
          area: "GS Road",
          location: { lat: 26.15, lng: 91.77 },
          phoneMasked: "••••1111",
          specialPickupInstructions: null,
          preparationStatus: "READY",
        },
        customer: {
          displayName: "Test User",
          area: "Beltola",
          address: null,
          contactAllowed: false,
          contactMasked: null,
          instructions: null,
        },
        pickupLocation: { lat: 26.15, lng: 91.77 },
        dropLocation: { lat: 26.16, lng: 91.78 },
        packageCount: 1,
        expectedPayoutPaise: 4100,
        cod: false,
        codAmountPaise: 0,
        tipPaise: 1000,
        pickupVerification: "PIN",
        pickupCode: "1234",
        otpRequired: true,
        waitMinutes: 0,
        arrivedRestaurantAt: now,
        expectedReadyAt: now,
        pickedUpAt: now,
        arrivedCustomerAt: now,
        deliveredAt: now,
        waitStartedAt: null,
        contactAttempts: 0,
        cancelReason: null,
        failReason: null,
        createdAt: now,
        updatedAt: now,
        earningsBreakdown: {
          deliveryId: "del_123",
          orderCode: "OK1234",
          basePayPaise: 3500,
          distancePayPaise: 600,
          waitMinutes: 0,
          billableWaitMinutes: 0,
          waitPayPaise: 0,
          isWaitCapped: false,
          tipPaise: 1000,
          multiPackageBonusPaise: 0,
          totalPayoutPaise: 5100,
        },
        dataMode: "LIVE",
      };

      // Simulate RiderEngine.deliver() updating once on transition and once on creditEarnings
      await store.updateDelivery(delivered);
      await store.updateDelivery(delivered);

      expect(capturedOrderPayout).toBe(5100);
      const deliveredCount = orderEvents.filter((e) => e.to_status === "DELIVERED").length;
      expect(deliveredCount).toBe(1);

      const eventInserts = recordedQueries.filter((q) => q.sql.includes("INSERT INTO order_events"));
      expect(eventInserts.length).toBe(2);
      for (const q of eventInserts) {
        expect(q.sql).toContain("WHERE NOT");
        expect(q.sql).toContain("upper($4::text) = 'DELIVERED'");
        expect(q.sql).toContain("EXISTS (");
      }
    });
  });

  describe("4. Multi-Transaction End-to-End Delivery, COD Reconciliation & Payout Stress", () => {
    it("executes 6 deliveries, enforces COD guards & FIFO deposits, and settles 2 payout cycles with zero double credits", async () => {
      const prevKeyId = process.env.RAZORPAYX_KEY_ID;
      const prevKeySecret = process.env.RAZORPAYX_KEY_SECRET;
      const prevAccNum = process.env.RAZORPAYX_ACCOUNT_NUMBER;
      process.env.RAZORPAYX_KEY_ID = "rzp_test_key";
      process.env.RAZORPAYX_KEY_SECRET = "rzp_test_secret";
      process.env.RAZORPAYX_ACCOUNT_NUMBER = "4564560011223344";

      let payoutCalls = 0;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("api.razorpay.com/v1/payouts")) {
          payoutCalls += 1;
          return new Response(
            JSON.stringify({
              id: `pout_tx_${payoutCalls}`,
              status: "processed",
              utr: `UTR90000000${payoutCalls}`,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({}), { status: 404 });
      }) as typeof fetch;

      try {
        const mem = new MemoryStore();
        const engine = new RiderEngine(mem);
        const userId = "usr_stress_1";

        await engine.ensureRider({ id: userId, name: "Multi Txn Rider", email: "rider@orderking.in" });
        await engine.saveProfile(userId, { payoutUpi: "multitxn@okaxis" });
        await engine.systemSetKyc("ADMIN", userId, "VERIFIED");
        await engine.setStatus(userId, "ONLINE", true);

        const rider = await mem.getRiderByUserId(userId);
        expect(rider).toBeTruthy();

        const runFullDelivery = async (opts: {
          idx: number;
          cod: boolean;
          codAmountPaise: number;
          payoutPaise: number;
          deliveryOtp: string;
          pickupCode: string;
          testWrongOtp?: boolean;
        }) => {
          const offerId = `off_stress_${opts.idx}`;
          const orderId = `ord_stress_${opts.idx}`;
          const orderCode = `OK${5000 + opts.idx}`;
          const nowIso = new Date().toISOString();

          const offer: DispatchOffer = {
            id: offerId,
            riderId: rider!.id,
            orderId,
            orderCode,
            restaurant: {
              id: `rest_${opts.idx}`,
              name: `Restaurant ${opts.idx}`,
              area: "GS Road",
              address: "GS Road, Guwahati",
              location: { lat: 26.15, lng: 91.77 },
              phoneMasked: "•••• 1111",
              specialPickupInstructions: null,
              preparationStatus: "READY",
            },
            customer: {
              displayName: `Customer ${opts.idx}`,
              area: "Beltola",
              address: "Beltola, Guwahati",
              contactAllowed: true,
              contactMasked: "•••• 2222",
              instructions: null,
            },
            dropArea: "Beltola",
            pickupLocation: { lat: 26.15, lng: 91.77 },
            dropLocation: { lat: 26.16, lng: 91.78 },
            approxDistanceKm: 2.5,
            estimatedTravelKm: 2.5,
            estimatedTotalRouteKm: 2.5,
            expectedPayoutPaise: opts.payoutPaise,
            cod: opts.cod,
            codAmountPaise: opts.codAmountPaise,
            packageCount: 1,
            pickupCode: opts.pickupCode,
            deliveryOtp: opts.deliveryOtp,
            expiresAt: new Date(Date.now() + 120_000).toISOString(),
            status: "OPEN",
            createdAt: nowIso,
            dataMode: "LIVE",
          };

          await mem.insertOffer(offer, userId);
          const accepted = await engine.respondOffer(userId, offerId, "ACCEPT", undefined, `resp_${opts.idx}`);
          const del = accepted.delivery!;
          expect(del.id).toBeTruthy();

          await engine.arriveRestaurant(userId, del.id, `arr_r_${opts.idx}`, { lat: 26.15, lng: 91.77 });
          await expect(
            engine.pickup(userId, del.id, { method: "PIN", code: "0000" }, `pk_bad_${opts.idx}`),
          ).rejects.toThrow("Pickup code does not match");
          await engine.pickup(userId, del.id, { method: "PIN", code: opts.pickupCode }, `pk_ok_${opts.idx}`);
          await engine.startDelivery(userId, del.id, `start_${opts.idx}`);
          await engine.arriveCustomer(userId, del.id, `arr_c_${opts.idx}`);

          if (opts.cod) {
            await expect(
              engine.deliver(userId, del.id, opts.deliveryOtp, `del_premature_${opts.idx}`),
            ).rejects.toThrow("Collect cash before completing this delivery");
            await expect(
              engine.collectCash(userId, del.id, `cash_bad_${opts.idx}`, opts.codAmountPaise - 100),
            ).rejects.toThrow("locked on the order");
            await engine.collectCash(userId, del.id, `cash_ok_${opts.idx}`, opts.codAmountPaise);
          }

          if (opts.testWrongOtp) {
            await expect(
              engine.deliver(userId, del.id, "9999", `del_wrong_${opts.idx}`),
            ).rejects.toThrow();
            await engine.arriveCustomer(userId, del.id, `rearr_c_${opts.idx}`);
          }

          await engine.deliver(userId, del.id, opts.deliveryOtp, `del_ok_${opts.idx}`);
          // Replay identical delivery idempotency key -> no duplicate earning entry
          await engine.deliver(userId, del.id, opts.deliveryOtp, `del_ok_${opts.idx}`);
          return del;
        };

        // Txn 1 & 2: COD ₹450 + ₹550 = ₹1,000 in pocket
        await runFullDelivery({
          idx: 1,
          cod: true,
          codAmountPaise: 45000,
          payoutPaise: 4100,
          deliveryOtp: "4829",
          pickupCode: "1101",
          testWrongOtp: true,
        });
        await runFullDelivery({
          idx: 2,
          cod: true,
          codAmountPaise: 55000,
          payoutPaise: 4100,
          deliveryOtp: "7314",
          pickupCode: "1102",
        });

        let pocket = await engine.getPocketBalance(userId);
        expect(pocket.pocketBalancePaise).toBe(100000);

        // Txn 3 attempt: ₹1,100 COD exceeds ₹2,000 ceiling (1,000 + 1,100 = 2,100)
        await mem.insertOffer(
          {
            id: "off_stress_3",
            riderId: rider!.id,
            orderId: "ord_stress_3",
            orderCode: "OK5003",
            restaurant: {
              id: "rest_3",
              name: "Restaurant 3",
              area: "GS Road",
              address: "GS Road",
              location: { lat: 26.15, lng: 91.77 },
              phoneMasked: "•••• 1111",
              specialPickupInstructions: null,
              preparationStatus: "READY",
            },
            customer: {
              displayName: "Customer 3",
              area: "Beltola",
              address: "Beltola",
              contactAllowed: true,
              contactMasked: "•••• 3333",
              instructions: null,
            },
            dropArea: "Beltola",
            pickupLocation: { lat: 26.15, lng: 91.77 },
            dropLocation: { lat: 26.16, lng: 91.78 },
            approxDistanceKm: 2.5,
            estimatedTravelKm: 2.5,
            estimatedTotalRouteKm: 2.5,
            expectedPayoutPaise: 4100,
            cod: true,
            codAmountPaise: 110000,
            packageCount: 1,
            pickupCode: "1103",
            deliveryOtp: "9152",
            expiresAt: new Date(Date.now() + 120_000).toISOString(),
            status: "OPEN",
            createdAt: new Date().toISOString(),
            dataMode: "LIVE",
          },
          userId,
        );
        await expect(
          engine.respondOffer(userId, "off_stress_3", "ACCEPT", undefined, "resp_3_blocked"),
        ).rejects.toThrow("exceeds the ₹2000 limit");

        // Reject fabricated timestamp UTR and under-sized deposit
        await expect(
          engine.depositFloatingCash(userId, 45000, "UPI_QR", "UPI-DEPOSIT-FAKE", "dep_fake"),
        ).rejects.toThrow("valid UPI UTR");
        await expect(
          engine.depositFloatingCash(userId, 10000, "UPI_QR", "432112345678", "dep_tiny"),
        ).rejects.toThrow("Deposit at least ₹450.00");

        // Reconcile Txn 1 (₹450 FIFO) -> pocket drops cleanly to ₹550
        pocket = await engine.depositFloatingCash(userId, 45000, "UPI_QR", "432112345678", "dep_1");
        expect(pocket.pocketBalancePaise).toBe(55000);

        // Now accept & complete Txn 3 (550 + 1,100 = 1,650 <= 2,000)
        const acc3 = await engine.respondOffer(userId, "off_stress_3", "ACCEPT", undefined, "resp_3_ok");
        await engine.arriveRestaurant(userId, acc3.delivery!.id, "arr_r_3", { lat: 26.15, lng: 91.77 });
        await engine.pickup(userId, acc3.delivery!.id, { method: "PIN", code: "1103" }, "pk_3");
        await engine.startDelivery(userId, acc3.delivery!.id, "st_3");
        await engine.arriveCustomer(userId, acc3.delivery!.id, "arr_c_3");
        await engine.collectCash(userId, acc3.delivery!.id, "cash_3", 110000);
        await engine.deliver(userId, acc3.delivery!.id, "9152", "del_3");

        pocket = await engine.depositFloatingCash(userId, 165000, "UPI_QR", "501928374655", "dep_2");
        expect(pocket.pocketBalancePaise).toBe(0);
        expect(pocket.collectedPaise).toBe(210000);
        expect(pocket.reconciledPaise).toBe(210000);

        // Txn 4 & 5 (Prepaid)
        await runFullDelivery({
          idx: 4,
          cod: false,
          codAmountPaise: 0,
          payoutPaise: 5200,
          deliveryOtp: "6402",
          pickupCode: "1104",
        });
        await runFullDelivery({
          idx: 5,
          cod: false,
          codAmountPaise: 0,
          payoutPaise: 6100,
          deliveryOtp: "8291",
          pickupCode: "1105",
        });

        let earn = await engine.earnings(userId, todayRange());
        const cycle1Expected = 4100 + 4100 + 4100 + 5200 + 6100;
        expect(earn.totals.netPayable).toBe(cycle1Expected);
        expect(earn.totals.cashCollected).toBe(210000);
        expect(earn.totals.cashReconciled).toBe(210000);

        // Payout Cycle 1 + Idempotency Replay + Zero Balance Rejection
        const pay1 = await engine.requestInstantPayout(userId, "payout_cycle_1");
        const pay1Replay = await engine.requestInstantPayout(userId, "payout_cycle_1");
        expect(pay1.amountPaise).toBe(cycle1Expected);
        expect(pay1Replay.reference).toBe(pay1.reference);
        expect(payoutCalls).toBe(1);

        await expect(
          engine.requestInstantPayout(userId, "payout_cycle_zero"),
        ).rejects.toThrow("No payable balance available");

        // Txn 6 + Payout Cycle 2
        await runFullDelivery({
          idx: 6,
          cod: false,
          codAmountPaise: 0,
          payoutPaise: 7500,
          deliveryOtp: "3579",
          pickupCode: "1106",
        });
        const pay2 = await engine.requestInstantPayout(userId, "payout_cycle_2");
        expect(pay2.amountPaise).toBe(7500);
        expect(payoutCalls).toBe(2);

        const settlements = await engine.settlements(userId);
        expect(settlements.length).toBe(2);
        const finalEarnings = await engine.earnings(userId, todayRange());
        expect(finalEarnings.totals.netPayable).toBe(0);
      } finally {
        if (prevKeyId !== undefined) process.env.RAZORPAYX_KEY_ID = prevKeyId;
        else delete process.env.RAZORPAYX_KEY_ID;
        if (prevKeySecret !== undefined) process.env.RAZORPAYX_KEY_SECRET = prevKeySecret;
        else delete process.env.RAZORPAYX_KEY_SECRET;
        if (prevAccNum !== undefined) process.env.RAZORPAYX_ACCOUNT_NUMBER = prevAccNum;
        else delete process.env.RAZORPAYX_ACCOUNT_NUMBER;
      }
    });
  });
});
