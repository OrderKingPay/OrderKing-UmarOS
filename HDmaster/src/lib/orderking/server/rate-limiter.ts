/**
 * Rate Limiter — Thin adapter delegating to `@orderking/ui` canonical sliding-window limiter.
 *
 * @module rate-limiter
 */
import {
  createSlidingWindowAbuseLimiter,
  formatRateLimitHeaders,
} from "../../../../../packages/ui/src/rate-limit.ts";

const DEFAULTS = {
  windowMs: 60_000,
  maxRequests: 60,
  banThresholdMultiplier: 3,
  banDurationMs: 300_000,
  cleanupIntervalMs: 120_000,
} as const;

export type RateLimitConfig = {
  windowMs?: number;
  maxRequests?: number;
  banThresholdMultiplier?: number;
  banDurationMs?: number;
  keyPrefix?: string;
};

const ENDPOINT_LIMITS: Record<string, { maxRequests: number; windowMs: number }> = {
  "POST /v1/admin/master-ai": { maxRequests: 20, windowMs: 60_000 },
  "POST /v1/admin/customer-order": { maxRequests: 30, windowMs: 60_000 },
  "POST /v1/payments": { maxRequests: 10, windowMs: 60_000 },
  "POST /v1/admin/dispatch/reassign": { maxRequests: 15, windowMs: 60_000 },
  "GET /v1/admin/customer-orders": { maxRequests: 100, windowMs: 60_000 },
  "GET /v1/admin/rider-offers": { maxRequests: 100, windowMs: 60_000 },
};

const slidingLimiter = createSlidingWindowAbuseLimiter({
  maxEntries: 50_000,
  defaultWindowMs: DEFAULTS.windowMs,
  defaultMaxRequests: DEFAULTS.maxRequests,
  defaultBanMultiplier: DEFAULTS.banThresholdMultiplier,
  defaultBanDurationMs: DEFAULTS.banDurationMs,
  endpointLimits: ENDPOINT_LIMITS,
});

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  resetMs: number;
  banned: boolean;
  retryAfterMs?: number;
};

export function checkRateLimit(
  clientId: string,
  endpoint: string,
  config?: RateLimitConfig,
): RateLimitResult {
  return slidingLimiter.check(clientId, endpoint, config);
}

export function getRateLimitHeaders(result: RateLimitResult): Record<string, string> {
  return formatRateLimitHeaders(result);
}

let cleanupTimer: ReturnType<typeof setInterval> | undefined;

export function startCleanup(intervalMs = DEFAULTS.cleanupIntervalMs) {
  if (cleanupTimer) return;
  cleanupTimer = setInterval(() => {
    slidingLimiter.pruneExpired(Date.now());
    import("./dlq.server")
      .then((m) => m.processDlqBatch())
      .catch((err) => {
        console.warn("[DLQ] Periodic batch failed:", err);
      });
  }, intervalMs);
}

export function stopCleanup() {
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = undefined;
  }
}

export function resetStore() {
  slidingLimiter.reset();
}
