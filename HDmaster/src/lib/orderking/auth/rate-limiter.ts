const MAX_ENTRIES = 10_000;

export function createRateLimiter(windowMs: number, maxRequests: number) {
  const requests = new Map<string, number[]>();

  return function rateLimitMiddleware(identifier: string): boolean {
    const now = Date.now();
    const windowStart = now - windowMs;

    if (requests.size >= MAX_ENTRIES) {
      for (const [k, ts] of requests.entries()) {
        const active = ts.filter((t) => t > windowStart);
        if (active.length === 0) requests.delete(k);
        else requests.set(k, active);
      }
      if (requests.size >= MAX_ENTRIES) {
        const oldestKey = requests.keys().next().value;
        if (oldestKey) requests.delete(oldestKey);
      }
    }

    let userRequests = requests.get(identifier) || [];
    userRequests = userRequests.filter(timestamp => timestamp > windowStart);

    if (userRequests.length >= maxRequests) {
      requests.set(identifier, userRequests);
      return false;
    }

    userRequests.push(now);
    requests.set(identifier, userRequests);
    
    return true;
  };
}
