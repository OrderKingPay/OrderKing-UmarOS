import { checkFixedWindowRateLimit } from "../../../../../packages/ui/src/rate-limit.ts";

export function checkRateLimit(
  identifier: string,
  maxRequests: number,
  windowMs: number,
): { allowed: boolean; remaining: number; retryAfterMs?: number } {
  return checkFixedWindowRateLimit(identifier, maxRequests, windowMs, "hdmaster_security");
}

export function createRateLimitMiddleware(maxRequests: number, windowMs: number) {
  return function rateLimitMiddleware(req: any, res: any, next: any) {
    const identifier = req.ip || req.connection?.remoteAddress || req.headers["x-forwarded-for"] || "unknown";
    const result = checkRateLimit(identifier as string, maxRequests, windowMs);

    res.setHeader("X-RateLimit-Limit", maxRequests);
    res.setHeader("X-RateLimit-Remaining", result.remaining);

    const resetTimeMs = Date.now() + (result.retryAfterMs || windowMs);
    res.setHeader("X-RateLimit-Reset", Math.ceil(resetTimeMs / 1000));

    if (!result.allowed) {
      return res.status(429).json({
        error: "Too Many Requests",
        retryAfterMs: result.retryAfterMs,
      });
    }

    next();
  };
}
