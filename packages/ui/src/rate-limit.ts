/**
 * Canonical rate-limiting primitives shared across all OrderKing apps.
 * Includes bounded-memory limiters for Cloudflare Workers / Node runtimes
 * and an atomic PostgreSQL-backed distributed counter for multi-isolate routes.
 */

export interface FixedWindowRateLimitResult {
  allowed: boolean;
  remaining: number;
  resetMs: number;
  retryAfterMs?: number;
}

export class MemorySafeRateLimiter {
  private readonly cache = new Map<string, { count: number; resetAt: number }>();
  private readonly maxEntries: number;
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private ops = 0;

  constructor(options: { windowMs: number; maxRequests: number; maxEntries?: number }) {
    this.windowMs = options.windowMs;
    this.maxRequests = options.maxRequests;
    this.maxEntries = options.maxEntries ?? 10_000;
  }

  public isAllowed(identifier: string): FixedWindowRateLimitResult {
    const now = Date.now();
    this.ops++;
    if (this.ops % 50 === 0 || this.cache.size >= this.maxEntries) {
      this.cleanupExpired(now);
    }

    const entry = this.cache.get(identifier);
    if (!entry || now > entry.resetAt) {
      if (this.cache.size >= this.maxEntries) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey !== undefined) this.cache.delete(oldestKey);
      }
      this.cache.set(identifier, { count: 1, resetAt: now + this.windowMs });
      return {
        allowed: true,
        remaining: this.maxRequests - 1,
        resetMs: this.windowMs,
      };
    }

    // Refresh insertion order for LRU eviction.
    this.cache.delete(identifier);
    this.cache.set(identifier, entry);

    if (entry.count >= this.maxRequests) {
      const resetMs = Math.max(0, entry.resetAt - now);
      return {
        allowed: false,
        remaining: 0,
        resetMs,
        retryAfterMs: resetMs,
      };
    }

    entry.count += 1;
    return {
      allowed: true,
      remaining: this.maxRequests - entry.count,
      resetMs: Math.max(0, entry.resetAt - now),
    };
  }

  public check(identifier: string): boolean {
    return this.isAllowed(identifier).allowed;
  }

  public reset(): void {
    this.cache.clear();
  }

  private cleanupExpired(now: number): void {
    for (const [key, val] of this.cache.entries()) {
      if (now > val.resetAt) this.cache.delete(key);
    }
    while (this.cache.size >= this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      this.cache.delete(oldestKey);
    }
  }
}

export class RateLimiter {
  private readonly limiter: MemorySafeRateLimiter;

  constructor(limit: number, windowMs: number, maxEntries = 10_000) {
    this.limiter = new MemorySafeRateLimiter({ maxRequests: limit, windowMs, maxEntries });
  }

  public check(identifier: string): boolean {
    return this.limiter.check(identifier);
  }

  public reset(): void {
    this.limiter.reset();
  }
}

export function createRateLimiter(windowMs: number, maxRequests: number, maxEntries = 10_000) {
  const requests = new Map<string, number[]>();
  return function isAllowed(key: string): boolean {
    const now = Date.now();
    const valid = (requests.get(key) || []).filter((t) => now - t < windowMs);
    if (valid.length >= maxRequests) {
      requests.set(key, valid);
      return false;
    }
    valid.push(now);
    if (requests.size >= maxEntries && !requests.has(key)) {
      const oldestKey = requests.keys().next().value;
      if (oldestKey !== undefined) requests.delete(oldestKey);
    }
    requests.delete(key);
    requests.set(key, valid);
    return true;
  };
}

export function createMemoryRateLimiter(maxEntries = 10_000) {
  const hits = new Map<string, number[]>();
  return function rateLimit(key: string, limit: number, windowMs: number): boolean {
    const now = Date.now();
    const prev = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (prev.length >= limit) {
      hits.set(key, prev);
      return false;
    }
    prev.push(now);
    if (hits.size >= maxEntries && !hits.has(key)) {
      const oldest = hits.keys().next().value;
      if (oldest !== undefined) hits.delete(oldest);
    }
    hits.delete(key);
    hits.set(key, prev);
    return true;
  };
}

const sharedFixedStores = new Map<string, Map<string, { count: number; windowStart: number }>>();
const MAX_FIXED_ENTRIES = 10_000;

export function checkFixedWindowRateLimit(
  identifier: string,
  maxRequests: number,
  windowMs: number,
  namespace = "default",
): { allowed: boolean; remaining: number; retryAfterMs?: number } {
  let store = sharedFixedStores.get(namespace);
  if (!store) {
    store = new Map();
    sharedFixedStores.set(namespace, store);
  }
  const now = Date.now();
  if (store.size >= MAX_FIXED_ENTRIES) {
    for (const [k, v] of store.entries()) {
      if (now - v.windowStart >= windowMs) store.delete(k);
    }
    while (store.size >= MAX_FIXED_ENTRIES) {
      const oldestKey = store.keys().next().value;
      if (oldestKey === undefined) break;
      store.delete(oldestKey);
    }
  }

  const record = store.get(identifier);
  if (!record || now - record.windowStart >= windowMs) {
    store.set(identifier, { count: 1, windowStart: now });
    return { allowed: true, remaining: Math.max(0, maxRequests - 1) };
  }

  if (record.count >= maxRequests) {
    const retryAfterMs = Math.max(0, windowMs - (now - record.windowStart));
    return { allowed: false, remaining: 0, retryAfterMs };
  }

  record.count += 1;
  return { allowed: true, remaining: Math.max(0, maxRequests - record.count) };
}

export type SlidingRateLimitConfig = {
  windowMs?: number;
  maxRequests?: number;
  banThresholdMultiplier?: number;
  banDurationMs?: number;
  keyPrefix?: string;
};

export type SlidingRateLimitResult = {
  allowed: boolean;
  remaining: number;
  resetMs: number;
  banned: boolean;
  retryAfterMs?: number;
};

type SlidingEntry = {
  timestamps: number[];
  banned: boolean;
  banExpiry: number;
};

export function createSlidingWindowAbuseLimiter(options: {
  maxEntries?: number;
  defaultWindowMs?: number;
  defaultMaxRequests?: number;
  defaultBanMultiplier?: number;
  defaultBanDurationMs?: number;
  endpointLimits?: Record<string, { windowMs: number; maxRequests: number }>;
} = {}) {
  const maxEntries = options.maxEntries ?? 50_000;
  const defaultWindowMs = options.defaultWindowMs ?? 60_000;
  const defaultMaxRequests = options.defaultMaxRequests ?? 60;
  const defaultBanMultiplier = options.defaultBanMultiplier ?? 3;
  const defaultBanDurationMs = options.defaultBanDurationMs ?? 300_000;
  const endpointLimits = options.endpointLimits ?? {};
  const store = new Map<string, SlidingEntry>();

  function getEntry(key: string): SlidingEntry {
    let entry = store.get(key);
    if (!entry) {
      if (store.size >= maxEntries) {
        const oldestKey = store.keys().next().value;
        if (oldestKey !== undefined) store.delete(oldestKey);
      }
      entry = { timestamps: [], banned: false, banExpiry: 0 };
      store.set(key, entry);
    } else {
      store.delete(key);
      store.set(key, entry);
    }
    return entry;
  }

  function pruneOld(entry: SlidingEntry, windowMs: number, now: number) {
    const cutoff = now - windowMs;
    entry.timestamps = entry.timestamps.filter((t) => t > cutoff);
  }

  function check(
    clientId: string,
    endpoint: string,
    config?: SlidingRateLimitConfig,
  ): SlidingRateLimitResult {
    const now = Date.now();
    const endpointConfig = endpointLimits[endpoint];
    const windowMs = config?.windowMs ?? endpointConfig?.windowMs ?? defaultWindowMs;
    const maxRequests = config?.maxRequests ?? endpointConfig?.maxRequests ?? defaultMaxRequests;
    const banMultiplier = config?.banThresholdMultiplier ?? defaultBanMultiplier;
    const banDurationMs = config?.banDurationMs ?? defaultBanDurationMs;
    const prefix = config?.keyPrefix ?? "";
    const entry = getEntry(`${prefix}${clientId}:${endpoint}`);

    if (entry.banned) {
      if (now < entry.banExpiry) {
        return {
          allowed: false,
          remaining: 0,
          resetMs: entry.banExpiry - now,
          banned: true,
          retryAfterMs: entry.banExpiry - now,
        };
      }
      entry.banned = false;
      entry.banExpiry = 0;
      entry.timestamps = [];
    }

    pruneOld(entry, windowMs, now);
    entry.timestamps.push(now);
    const count = entry.timestamps.length;

    if (count >= maxRequests * banMultiplier) {
      entry.banned = true;
      entry.banExpiry = now + banDurationMs;
      return {
        allowed: false,
        remaining: 0,
        resetMs: banDurationMs,
        banned: true,
        retryAfterMs: banDurationMs,
      };
    }

    if (count > maxRequests) {
      const oldest = entry.timestamps[0] ?? now;
      const resetMs = Math.max(0, oldest + windowMs - now);
      return {
        allowed: false,
        remaining: 0,
        resetMs,
        banned: false,
        retryAfterMs: resetMs,
      };
    }

    return {
      allowed: true,
      remaining: maxRequests - count,
      resetMs: windowMs,
      banned: false,
    };
  }

  function pruneExpired(now = Date.now()): void {
    const maxAge = defaultWindowMs * defaultBanMultiplier;
    for (const [key, entry] of store) {
      if (entry.banned && now >= entry.banExpiry) {
        store.delete(key);
        continue;
      }
      pruneOld(entry, maxAge, now);
      if (entry.timestamps.length === 0 && !entry.banned) {
        store.delete(key);
      }
    }
  }

  function reset(): void {
    store.clear();
  }

  return { check, pruneExpired, reset };
}

export function formatRateLimitHeaders(result: {
  allowed: boolean;
  remaining: number;
  resetMs: number;
  retryAfterMs?: number;
}): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RateLimit-Remaining": String(result.remaining),
    "X-RateLimit-Reset": String(Math.ceil(result.resetMs / 1000)),
  };
  if (!result.allowed) {
    headers["Retry-After"] = String(Math.ceil((result.retryAfterMs ?? result.resetMs) / 1000));
  }
  return headers;
}

type SqlQueryRunner = {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
};

let distributedTableReady: Promise<void> | null = null;

async function ensureDistributedRateLimitTable(sql: SqlQueryRunner): Promise<void> {
  if (!distributedTableReady) {
    distributedTableReady = sql
      .query(`
        CREATE TABLE IF NOT EXISTS rate_limit_counters (
          key TEXT PRIMARY KEY,
          count INTEGER NOT NULL DEFAULT 1,
          window_expires_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `)
      .then(() => undefined)
      .catch((err) => {
        distributedTableReady = null;
        throw err;
      });
  }
  await distributedTableReady;
}

/**
 * Atomic PostgreSQL distributed fixed-window rate limiter for edge workers.
 */
export async function checkDistributedRateLimit(
  sql: SqlQueryRunner,
  params: {
    key: string;
    maxRequests: number;
    windowMs: number;
    fallbackLimiter?: MemorySafeRateLimiter;
  },
): Promise<FixedWindowRateLimitResult> {
  const executeUpsert = async () => {
    const rows = await sql.query<{ count: number; reset_ms: number }>(
      `INSERT INTO rate_limit_counters (key, count, window_expires_at, updated_at)
       VALUES ($1, 1, NOW() + make_interval(secs => $2 / 1000.0), NOW())
       ON CONFLICT (key) DO UPDATE SET
         count = CASE
           WHEN rate_limit_counters.window_expires_at <= NOW() THEN 1
           ELSE rate_limit_counters.count + 1
         END,
         window_expires_at = CASE
           WHEN rate_limit_counters.window_expires_at <= NOW() THEN NOW() + make_interval(secs => $2 / 1000.0)
           ELSE rate_limit_counters.window_expires_at
         END,
         updated_at = NOW()
       RETURNING
         count,
         GREATEST(0, EXTRACT(EPOCH FROM (window_expires_at - NOW())) * 1000)::int AS reset_ms`,
      [params.key, params.windowMs],
    );
    const row = rows[0];
    const count = Number(row?.count ?? 1);
    const resetMs = Number(row?.reset_ms ?? params.windowMs);
    if (count > params.maxRequests) {
      return {
        allowed: false,
        remaining: 0,
        resetMs,
        retryAfterMs: resetMs,
      };
    }
    return {
      allowed: true,
      remaining: Math.max(0, params.maxRequests - count),
      resetMs,
    };
  };

  try {
    return await executeUpsert();
  } catch (err: unknown) {
    const code = (err as { code?: string } | null)?.code;
    const message = err instanceof Error ? err.message : String(err);
    if (code === "42P01" || message.includes("rate_limit_counters")) {
      try {
        await ensureDistributedRateLimitTable(sql);
        return await executeUpsert();
      } catch (retryErr) {
        if (params.fallbackLimiter) {
          console.warn("[DistributedRateLimit] DB retry failed, falling back to memory limiter:", retryErr);
          return params.fallbackLimiter.isAllowed(params.key);
        }
        throw retryErr;
      }
    }
    if (params.fallbackLimiter) {
      console.warn("[DistributedRateLimit] DB unavailable, falling back to memory limiter:", message);
      return params.fallbackLimiter.isAllowed(params.key);
    }
    throw err;
  }
}
