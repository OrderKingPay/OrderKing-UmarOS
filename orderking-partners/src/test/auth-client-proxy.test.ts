import { afterEach, describe, expect, it, vi } from "vitest";

describe("Partner Better Auth Client Proxy", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("calls /api/auth/get-session directly without triggering .apply or fetch-options path proxy segments", async () => {
    vi.resetModules();
    const requestedUrls: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        requestedUrls.push(url);
        return new Response(
          JSON.stringify({
            session: { id: "ses_prt_1" },
            user: { id: "prt_test_1", email: "9876543210@partner.orderkingpay.com" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );

    const { authClient, getOrderKingSession, useOrderKingSession } = await import("@/lib/auth/client");

    try {
      useOrderKingSession();
    } catch {
      // React hooks cannot mount outside a React render tree in node, but accessing useSession must not hit fetch-options, /apply, or /bind
    }
    expect(requestedUrls.some((u) => u.includes("fetch-options") || u.includes("/apply") || u.includes("/bind"))).toBe(false);

    const sessionRes = await getOrderKingSession();
    expect(sessionRes?.data?.user?.id).toBe("prt_test_1");
    expect(requestedUrls.some((u) => u.includes("fetch-options") || u.includes("/apply") || u.includes("/bind"))).toBe(false);
    expect(requestedUrls.some((u) => u.includes("/api/auth/get-session"))).toBe(true);

    requestedUrls.length = 0;
    const directRes = await authClient.getSession();
    expect(directRes?.data?.user?.id).toBe("prt_test_1");
    expect(requestedUrls.some((u) => u.includes("fetch-options") || u.includes("/apply") || u.includes("/bind"))).toBe(false);
    expect(requestedUrls.some((u) => u.includes("/api/auth/get-session"))).toBe(true);
  });

  it("calls /api/auth/sign-in/email cleanly without triggering .bind path proxy corruption", async () => {
    vi.resetModules();
    const requestedUrls: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        requestedUrls.push(url);
        return new Response(
          JSON.stringify({
            token: "tok_prt_123",
            user: { id: "prt_test_1", email: "9876543210@partner.orderkingpay.com" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );

    const { authClient } = await import("@/lib/auth/client");

    const signInRes = await authClient.signIn.email({
      email: "9876543210@partner.orderkingpay.com",
      password: "one_time_secret_value",
    });
    expect((signInRes as any)?.data?.token || (signInRes as any)?.token).toBeTruthy();
    expect(requestedUrls.some((u) => u.includes("/api/auth/sign-in/email"))).toBe(true);
    expect(requestedUrls.some((u) => u.includes("fetch-options") || u.includes("/apply") || u.includes("/bind"))).toBe(false);
  });
});
