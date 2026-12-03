import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const hoisted = vi.hoisted(() => ({
  getRequestMock: vi.fn(),
  getSessionMock: vi.fn(),
}));

vi.mock("@tanstack/react-start/server", () => ({
  getRequest: hoisted.getRequestMock,
  getCookie: vi.fn(),
  setCookie: vi.fn(),
}));

vi.mock("../lib/auth/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/auth/server")>();
  return {
    ...actual,
    authConfigured: true,
    auth: {
      ...actual.auth,
      api: {
        ...actual.auth.api,
        getSession: hoisted.getSessionMock,
      },
    },
  };
});

import { getSessionUser, requireUserId, UnauthorizedError } from "../lib/auth/verify.server";
import { loadMemberships } from "../lib/server/isolation";
import { recordOrderEvent } from "../lib/server/helpers";
import type { Sql } from "../lib/db";

function makeMockSql(
  handler: (sqlText: string, params: unknown[]) => Promise<unknown[]> | unknown[],
): Sql {
  const run = async <T>(text: string, params: unknown[]) =>
    (await handler(text, params)) as T[];
  const sql = (async <T>(strings: TemplateStringsArray, ...values: unknown[]) => {
    let text = strings[0];
    for (let i = 0; i < values.length; i += 1) text += `$${i + 1}${strings[i + 1]}`;
    return run<T>(text, values);
  }) as unknown as Sql;
  sql.query = <T>(text: string, params: unknown[] = []) => run<T>(text, params);
  sql.transaction = async <T>(cb: (tx: Sql) => Promise<T>) => cb(sql);
  return sql;
}

describe("Partner Better Auth Persistence & Cross-Platform Sync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. Server Session Verification Lockdown (verify.server.ts)", () => {
    it("rejects unsigned orderking_partner_session cookies unless Better Auth verifies a real session", async () => {
      hoisted.getRequestMock.mockReturnValue({
        headers: new Headers({
          cookie: `orderking_partner_session=${encodeURIComponent(JSON.stringify({ id: "prt_9999999999", phone: "9999999999" }))}`,
        }),
      });
      hoisted.getSessionMock.mockResolvedValue(null);

      expect(await getSessionUser()).toBeNull();
      await expect(requireUserId()).rejects.toBeInstanceOf(UnauthorizedError);
      expect(hoisted.getSessionMock).toHaveBeenCalledTimes(2);
    });

    it("rejects forged ok_tok_ and prt_ bearer tokens without trusting client-synthesized IDs", async () => {
      hoisted.getRequestMock.mockReturnValue({
        headers: new Headers({ host: "partner.orderkingpay.com" }),
      });
      hoisted.getSessionMock.mockResolvedValue(null);

      expect(await getSessionUser("ok_tok_prt_9999999999")).toBeNull();
      expect(await getSessionUser("prt_9999999999")).toBeNull();

      // Verify neither forged token was forwarded as Authorization to Better Auth
      const firstCallHeaders = hoisted.getSessionMock.mock.calls[0]?.[0]?.headers as Headers;
      expect(firstCallHeaders.get("authorization")).toBeNull();
    });

    it("clones immutable Cloudflare Workers Headers and resolves verified Better Auth session cookie or signed bearer token", async () => {
      const baseHeaders = new Headers({
        cookie: "__Host-grok-auth.session_token=tok_real.sig_hmac",
      });
      const immutableHeaders = new Proxy(baseHeaders, {
        get(target, prop) {
          if (prop === "set" || prop === "append" || prop === "delete") {
            return () => {
              throw new TypeError("Can't modify immutable headers.");
            };
          }
          const value = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      hoisted.getRequestMock.mockReturnValue({ headers: immutableHeaders });
      hoisted.getSessionMock.mockResolvedValue({
        user: { id: "usr_ba_partner_1", email: "9876543210@partner.orderkingpay.com" },
        session: { id: "ses_1", token: "tok_real" },
      });

      const resolved = await getSessionUser("tok_real.sig_hmac");
      expect(resolved).toEqual({
        id: "usr_ba_partner_1",
        email: "9876543210@partner.orderkingpay.com",
      });
      const forwardedHeaders = hoisted.getSessionMock.mock.calls[0]?.[0]?.headers as Headers;
      expect(forwardedHeaders.get("authorization")).toBe("Bearer tok_real.sig_hmac");
      expect(forwardedHeaders.get("host")).toBe("partner.orderkingpay.com");
      expect(forwardedHeaders.get("x-forwarded-proto")).toBe("https");
    });
  });

  describe("2. Better Auth User ID to Partner Restaurant Membership Continuity", () => {
    it("resolves partner phone from Better Auth user email when userId is an opaque Better Auth ID", async () => {
      const capturedParams: unknown[][] = [];
      const sql = makeMockSql((text, params) => {
        capturedParams.push(params);
        if (text.includes('from "user" where id =')) {
          return [{ email: "9395065587@partner.orderking.in" }];
        }
        return [
          {
            restaurant_id: "rst_101",
            outlet_id: null,
            role: "OWNER",
            restaurant_name: "OrderKing Flagship Kitchen",
            data_label: "VERIFIED",
            verification_status: "VERIFIED",
            commission_bps: 1500,
          },
        ];
      });

      const memberships = await loadMemberships(sql, "oujIzx2ZJdXz9aqFbsQS2K7jjPWD02Gz");
      expect(memberships).toHaveLength(1);
      expect(memberships[0]?.restaurantId).toBe("rst_101");
      expect(capturedParams[1]).toContain("9395065587");
      expect(capturedParams[1]).toContain("prt_9395065587");
    });
  });

  describe("3. Cross-Platform order_events Schema Compatibility", () => {
    it("writes unified cross-platform columns for HDmaster/Customer/Rider sync and falls back cleanly on narrow schemas", async () => {
      const calls: string[] = [];
      const unifiedSql = makeMockSql((text) => {
        calls.push(text.replace(/\s+/g, " ").trim());
        if (text.includes("select org_id from orders")) return [{ org_id: "org_main" }];
        return [];
      });

      await recordOrderEvent(unifiedSql, {
        orderId: "ord_1",
        restaurantId: "rst_1",
        previousState: "PLACED",
        newState: "ACCEPTED",
        fromStatus: "PENDING",
        toStatus: "CONFIRMED",
        actorUserId: "usr_1",
        action: "restaurant.confirmed",
        reason: "Accepted",
      });

      expect(calls.some((q) => q.includes("from_status") && q.includes("to_status") && q.includes("org_id"))).toBe(true);

      let attempt = 0;
      const narrowCalls: string[] = [];
      const partnerOnlySql = makeMockSql((text) => {
        narrowCalls.push(text.replace(/\s+/g, " ").trim());
        if (text.includes("select org_id from orders")) {
          throw new Error('column "org_id" does not exist');
        }
        attempt += 1;
        if (attempt < 4) {
          throw new Error('column "from_status" does not exist');
        }
        return [];
      });

      await recordOrderEvent(partnerOnlySql, {
        orderId: "ord_2",
        restaurantId: "rst_1",
        previousState: "PREPARING",
        newState: "READY",
        actorUserId: "usr_1",
        reason: "Packed",
      });

      expect(narrowCalls[narrowCalls.length - 1]).toContain("previous_state, new_state");
    });
  });

  describe("4. Auth Persistence & HDmaster Contract Verification", () => {
    it("uses real KyselySqlDialect with pinned transactions, bearer(), and tanstackStartCookies()", () => {
      const serverSrc = readFileSync(new URL("../lib/auth/server.ts", import.meta.url), "utf8");
      expect(serverSrc).toContain("class KyselySqlDialect");
      expect(serverSrc).toContain("kyselyAdapter(kyselyDb");
      expect(serverSrc).toContain("sql.transaction(");
      expect(serverSrc).toContain("bearer()");
      expect(serverSrc).toContain("tanstackStartCookies()");
    });

    it("captures Better Auth set-auth-token in client.ts and wires real sessions in login.tsx", () => {
      const clientSrc = readFileSync(new URL("../lib/auth/client.ts", import.meta.url), "utf8");
      const loginSrc = readFileSync(new URL("../routes/login.tsx", import.meta.url), "utf8");
      expect(clientSrc).toContain('ctx.response.headers.get("set-auth-token")');
      expect(clientSrc).not.toContain('return "ok_tok_" + phoneSession.user.id');
      expect(loginSrc).toContain("setBearerToken");
      expect(loginSrc).toContain("authClient.getSession");
      expect(loginSrc).not.toContain('id: "prt_" + cleanPhone');
    });

    it("uses 12s timeout and omits null KYC fields in /v1/admin/onboarding/auto-review and enforces HDmaster order transition contract", () => {
      const bootstrapSrc = readFileSync(new URL("../lib/server/api-bootstrap.ts", import.meta.url), "utf8");
      const transitionSrc = readFileSync(new URL("../lib/server/hdmaster-order-transition.ts", import.meta.url), "utf8");

      expect(bootstrapSrc).toContain("/v1/admin/onboarding/auto-review");
      expect(bootstrapSrc).toContain("setTimeout(() => controller.abort(), 12000)");
      expect(bootstrapSrc).toContain("rest.fssai_number ?? undefined");

      expect(transitionSrc).toContain("/v1/admin/orders/${encodeURIComponent");
      expect(transitionSrc).toContain("contractVersion: CONTRACT_VERSION");
      expect(transitionSrc).toContain('"Idempotency-Key": data.idempotencyKey');
      expect(transitionSrc).toContain("AbortSignal.timeout(12000)");
      expect(transitionSrc).toContain("in ('ACCEPTED', 'PREPARING')");
      expect(transitionSrc).toContain("recordOrderEvent");
    });

    it("enforces zero fake defaults, zero localStorage route bypasses, and real Postgres persistence for hardware/stock panels", () => {
      for (const route of [
        "dashboard.tsx",
        "orders.tsx",
        "menu.tsx",
        "settlements.tsx",
        "settings.tsx",
        "promotions.tsx",
      ]) {
        const src = readFileSync(new URL(`../routes/${route}`, import.meta.url), "utf8");
        expect(src).not.toContain('localStorage.getItem("orderking.phone.session")');
      }

      const promoSrc = readFileSync(new URL("../routes/promotions.tsx", import.meta.url), "utf8");
      expect(promoSrc).not.toContain("|| 35000");

      const dashSrc = readFileSync(new URL("../routes/dashboard.tsx", import.meta.url), "utf8");
      expect(dashSrc).toContain("actualAvgPrepMinutes");

      for (const panel of [
        "catalogue-stock-controls-panel.tsx",
        "kingpay-soundbox-settings-panel.tsx",
        "thermal-printer-hardware-panel.tsx",
      ]) {
        const panelSrc = readFileSync(new URL(`../components/settings/${panel}`, import.meta.url), "utf8");
        expect(panelSrc).toContain("saveOutletHardwareSettings");
      }
    });
  });
});
