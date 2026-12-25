import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MemorySafeRateLimiter,
  RateLimiter,
  checkDistributedRateLimit,
  checkFixedWindowRateLimit,
  createMemoryRateLimiter,
  createRateLimiter,
  createSlidingWindowAbuseLimiter,
  formatRateLimitHeaders,
} from "./rate-limit.ts";

describe("@orderking/ui canonical rate limiters", () => {
  it("enforces bounded LRU MemorySafeRateLimiter limits", () => {
    const limiter = new MemorySafeRateLimiter({ windowMs: 60_000, maxRequests: 2, maxEntries: 5 });
    assert.equal(limiter.isAllowed("u1").allowed, true);
    assert.equal(limiter.isAllowed("u1").allowed, true);
    assert.equal(limiter.isAllowed("u1").allowed, false);
    assert.equal(limiter.isAllowed("u2").allowed, true);
  });

  it("supports createRateLimiter, RateLimiter, and createMemoryRateLimiter compatibility", () => {
    const fn = createRateLimiter(60_000, 2);
    assert.equal(fn("ip1"), true);
    assert.equal(fn("ip1"), true);
    assert.equal(fn("ip1"), false);

    const cls = new RateLimiter(1, 60_000);
    assert.equal(cls.check("ip2"), true);
    assert.equal(cls.check("ip2"), false);

    const mem = createMemoryRateLimiter(10);
    assert.equal(mem("k1", 1, 60_000), true);
    assert.equal(mem("k1", 1, 60_000), false);
  });

  it("handles checkFixedWindowRateLimit and sliding abuse limiter headers", () => {
    const a = checkFixedWindowRateLimit("fix_user_1", 1, 60_000, "test_ns");
    const b = checkFixedWindowRateLimit("fix_user_1", 1, 60_000, "test_ns");
    assert.equal(a.allowed, true);
    assert.equal(b.allowed, false);

    const abuse = createSlidingWindowAbuseLimiter({ defaultMaxRequests: 2, defaultWindowMs: 60_000 });
    abuse.check("c1", "GET /test");
    abuse.check("c1", "GET /test");
    const blocked = abuse.check("c1", "GET /test");
    assert.equal(blocked.allowed, false);
    const hdr = formatRateLimitHeaders(blocked);
    assert.equal(hdr["X-RateLimit-Remaining"], "0");
    assert.ok(hdr["Retry-After"]);
  });

  it("uses PostgreSQL distributed counter atomically when sql succeeds and falls back safely when down", async () => {
    let calls = 0;
    const mockSql = {
      async query<T>() {
        calls++;
        return [{ count: calls, reset_ms: 45_000 }] as unknown as T[];
      },
    };
    const r1 = await checkDistributedRateLimit(mockSql, { key: "k", maxRequests: 1, windowMs: 60_000 });
    const r2 = await checkDistributedRateLimit(mockSql, { key: "k", maxRequests: 1, windowMs: 60_000 });
    assert.equal(r1.allowed, true);
    assert.equal(r2.allowed, false);

    const failingSql = {
      async query() {
        throw new Error("ECONNREFUSED");
      },
    };
    const fb = new MemorySafeRateLimiter({ windowMs: 60_000, maxRequests: 1 });
    const f1 = await checkDistributedRateLimit(failingSql, { key: "k2", maxRequests: 1, windowMs: 60_000, fallbackLimiter: fb });
    const f2 = await checkDistributedRateLimit(failingSql, { key: "k2", maxRequests: 1, windowMs: 60_000, fallbackLimiter: fb });
    assert.equal(f1.allowed, true);
    assert.equal(f2.allowed, false);
  });
});
