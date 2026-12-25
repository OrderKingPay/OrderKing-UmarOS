import { RateLimiter } from "../../../packages/ui/src/rate-limit.ts";

export { RateLimiter };

export const globalLimiter = new RateLimiter(100, 60 * 1000);
