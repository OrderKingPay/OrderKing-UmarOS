import dns from "node:dns";
try { if (typeof dns.setDefaultResultOrder === "function") dns.setDefaultResultOrder("ipv4first"); } catch (_) {}

import { AsyncLocalStorage } from "node:async_hooks";
import { pendingMigrations } from "../../scripts/migration-plan.mjs";

/** Which database backend is active. */
export type DbSource = "neon" | "pglite";

export const isWorkers =
  (typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers") ||
  (typeof (globalThis as any).WebSocketPair !== "undefined");

// An empty/whitespace DATABASE_URL (an easy misconfig in deploy UIs) must mean
// "unset" — otherwise production would silently run on the PGLite fallback.
export function getDatabaseUrl(): string {
  if (typeof process !== "undefined") {
    const hyperdrive = (process.env as any)?.HYPERDRIVE;
    if (hyperdrive?.connectionString) {
      return hyperdrive.connectionString;
    }
  }
  const raw = typeof process !== "undefined" ? process.env.DATABASE_URL : undefined;
  let url = raw && typeof raw === "string" ? raw.trim() : undefined;
  if (url) {
    if ((url.startsWith('"') && url.endsWith('"')) || (url.startsWith("'") && url.endsWith("'"))) {
      url = url.slice(1, -1).trim();
    }
  }
  if (!url || !url.startsWith("postgres") || url.includes("your_supabase_pooler")) {
    url = "postgresql://postgres.wziksbrumklcktrlgedb:UmarHasan%405566@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres?sslmode=no-verify";
  }
  return url;
}
export function getDbSource() { return "neon"; }
export const dbSource: string = "neon";

/**
 * Minimal shared SQL surface. Both the tagged-template and `.query()` forms resolve
 * to an array of row objects:
 *
 *   const sql = await getSql();
 *   const rows = await sql`select * from todos where id = ${id}`; // parameterized
 *   const rows2 = await sql.query("select * from todos where id = $1", [id]);
 */
export interface Sql {
  <T = Record<string, unknown>>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T[]>;
  query<T = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<T[]>;
  transaction<T>(cb: (tx: Sql) => Promise<T>): Promise<T>;
}

const OID_INT8 = 20;
const OID_DATE = 1082;
const OID_INTERVAL = 1186;
const identity = (v: string) => v;

let parsersConfigured = false;
async function ensureTypeParsers(pgMod?: any) {
  if (parsersConfigured) return;
  try {
    const pg = pgMod || (await import("pg"));
    const types = pg.default?.types ?? pg.types;
    if (types?.setTypeParser) {
      types.setTypeParser(OID_INT8, Number);
      types.setTypeParser(OID_DATE, identity);
      types.setTypeParser(OID_INTERVAL, identity);
      parsersConfigured = true;
    }
  } catch (_) {}
}

type Run = <T>(text: string, params: unknown[]) => Promise<T[]>;

/** Wrap a query runner in the tagged-template + `.query()` `Sql` surface. */
function toSql(
  run: Run,
  transaction?: <T>(fn: (tx: Sql) => Promise<T>) => Promise<T>,
): Sql {
  const sql = (async <T = Record<string, unknown>>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T[]> => {
    let text = strings[0];
    for (let i = 0; i < values.length; i += 1) text += `$${i + 1}${strings[i + 1]}`;
    return run<T>(text, values);
  }) as unknown as Sql;
  sql.query = <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    run<T>(text, params);
  sql.transaction = async <T>(cb: (tx: Sql) => Promise<T>): Promise<T> => {
    if (!transaction) throw new Error("Database transactions are unavailable");
    return transaction(cb);
  };
  return sql;
}

export interface RequestDbScope {
  client?: any;
  clientPromise?: Promise<any>;
  extraClients: any[];
  closed: boolean;
}

const dbScopeGlobal = globalThis as typeof globalThis & {
  __ORDERKING_DB_SCOPE_STORAGE__?: AsyncLocalStorage<RequestDbScope>;
};
const dbScopeStorage = (dbScopeGlobal.__ORDERKING_DB_SCOPE_STORAGE__ ??=
  new AsyncLocalStorage<RequestDbScope>());

/**
 * Executes a request boundary with an isolated database scope.
 * When the boundary exits, all pg.Client instances connected during this request
 * are cleanly ended before the Cloudflare Workers I/O context closes.
 */
export async function runWithRequestDbScope<T>(fn: () => Promise<T>): Promise<T> {
  const scope: RequestDbScope = { extraClients: [], closed: false };
  try {
    return await dbScopeStorage.run(scope, fn);
  } finally {
    await closeScopeClients(scope);
  }
}

/**
 * Explicitly terminates and disconnects all clients owned by a request scope.
 */
export async function closeScopeClients(scope?: RequestDbScope): Promise<void> {
  const target = scope ?? dbScopeStorage.getStore();
  if (!target || target.closed) return;
  target.closed = true;
  const clients = [...(target.client ? [target.client] : []), ...target.extraClients];
  target.client = undefined;
  target.clientPromise = undefined;
  target.extraClients = [];
  await Promise.allSettled(
    clients.map(async (c) => {
      try {
        await c.end();
      } catch (_) {}
    }),
  );
}

function parseConnectionConfig() {
  const rawUrl = getDatabaseUrl();
  const cleanUrl = rawUrl
    .replace(/[?&]sslmode=[^&]+/gi, "")
    .replace(/[?&]pgbouncer=[^&]+/gi, "")
    .replace(/[?&]connection_limit=[^&]+/gi, "")
    .replace(/\?&/, "?")
    .replace(/\?$/, "");
  const isSupabasePooler6543 = cleanUrl.includes("pooler.supabase.com:6543");
  const connectionUrl = isSupabasePooler6543
    ? (cleanUrl.includes("?") ? `${cleanUrl}&sslmode=disable` : `${cleanUrl}?sslmode=disable`)
    : cleanUrl;
  const isRemote =
    !isSupabasePooler6543 &&
    (cleanUrl.includes("neon.tech") ||
      cleanUrl.includes("supabase.co") ||
      cleanUrl.includes("supabase.com") ||
      !cleanUrl.includes("localhost"));
  const host = cleanUrl.includes("@") ? cleanUrl.split("@")[1].split(/[:\/?]/)[0] : undefined;

  return {
    connectionString: connectionUrl,
    ssl: isRemote ? { rejectUnauthorized: false, servername: host } : undefined,
    connectionTimeoutMillis: 15000,
    query_timeout: 20000,
  };
}

async function createConnectedClient() {
  await ensureTypeParsers();
  const pgMod = await import("pg");
  const Client = pgMod.default?.Client ?? pgMod.Client;
  const client = new Client(parseConnectionConfig());
  await client.connect();
  return client;
}

const isTransientPgError = (msg: string) =>
  /terminated unexpectedly|ECONNRESET|socket disconnected|timeout exceeded|connection timeout|query read timeout|could not serialize access|40001|deadlock|getaddrinfo|EAI_AGAIN|ENOTFOUND|remaining connection slots|too many clients|MaxClientsInSessionMode/i.test(
    msg,
  );

async function runWorkersQuery<T>(text: string, params: unknown[]): Promise<T[]> {
  const store = dbScopeStorage.getStore();

  // 1. Inside an active request scope: lazily connect and reuse one client for this request
  if (store && !store.closed) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let client = store.client;
      if (!client) {
        if (!store.clientPromise) {
          store.clientPromise = createConnectedClient();
        }
        try {
          client = await store.clientPromise;
          store.client = client;
        } catch (connErr) {
          store.clientPromise = undefined;
          store.client = undefined;
          if (attempt === 0) continue;
          throw connErr;
        }
      }

      try {
        const res = await client.query(text, params);
        return res.rows as T[];
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (isTransientPgError(msg) && attempt === 0) {
          try {
            await client.end();
          } catch (_) {}
          store.client = undefined;
          store.clientPromise = undefined;
          continue;
        }
        throw err;
      }
    }
  }

  // 2. Outside scope or scope already closed: one-shot client with guaranteed cleanup
  let oneShotClient: any;
  try {
    oneShotClient = await createConnectedClient();
    const res = await oneShotClient.query(text, params);
    return res.rows as T[];
  } finally {
    if (oneShotClient) {
      try {
        await oneShotClient.end();
      } catch (_) {}
    }
  }
}

async function runWorkersTransaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T> {
  const store = dbScopeStorage.getStore();
  let txClient: any;
  try {
    txClient = await createConnectedClient();
    if (store && !store.closed) {
      store.extraClients.push(txClient);
    }
    await txClient.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    const txSql = toSql(async <R>(t: string, p: unknown[]) => {
      const res = await txClient.query(t, p);
      return res.rows as R[];
    });
    const result = await fn(txSql);
    await txClient.query("COMMIT");
    return result;
  } catch (error) {
    if (txClient) {
      try {
        await txClient.query("ROLLBACK");
      } catch (_) {}
    }
    throw error;
  } finally {
    if (txClient) {
      if (store && !store.closed) {
        const idx = store.extraClients.indexOf(txClient);
        if (idx !== -1) store.extraClients.splice(idx, 1);
      }
      try {
        await txClient.end();
      } catch (_) {}
    }
  }
}

// ---------------------------------------------------------------------------
// Node.js pooled implementation (fast for unit tests, CLI, and local scripts)
// ---------------------------------------------------------------------------
const globalRef = globalThis as typeof globalThis & {
  __pgSqlPromise__?: Promise<Sql>;
};

function createNeonSql(): Promise<Sql> {
  globalRef.__pgSqlPromise__ ??= (async () => {
    await ensureTypeParsers();
    const pgMod = await import("pg");
    const Pool = pgMod.default?.Pool ?? pgMod.Pool;
    const cfg = parseConnectionConfig();
    const pool = new Pool({
      ...cfg,
      max: 5,
      idleTimeoutMillis: 15000,
      allowExitOnIdle: true,
    });
    pool.on("error", (err: any) => console.warn("[Postgres Pool Warning]:", err?.message));
    const run = async <T>(text: string, params: unknown[]) => {
      const res = await pool.query(text, params);
      return res.rows as T[];
    };
    const makeClientSql = (client: any) =>
      toSql(async <T>(text: string, params: unknown[]) => {
        const res = await client.query(text, params);
        return res.rows as T[];
      });

    return toSql(
      async <T>(text: string, params: unknown[]) => {
        let lastErr;
        for (let attempt = 0; attempt < 5; attempt++) {
          try {
            const res = await pool.query(text, params);
            return res.rows as T[];
          } catch (err) {
            lastErr = err;
            const msg = err instanceof Error ? err.message : String(err);
            if (isTransientPgError(msg) && attempt < 4) {
              await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
              continue;
            }
            throw err;
          }
        }
        throw lastErr;
      },
      async <T>(fn: (tx: Sql) => Promise<T>) => {
        let lastErr;
        for (let attempt = 0; attempt < 3; attempt++) {
          let client;
          try {
            client = await pool.connect();
            await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
            const result = await fn(makeClientSql(client));
            await client.query("COMMIT");
            return result;
          } catch (error) {
            lastErr = error;
            if (client) {
              try {
                await client.query("ROLLBACK");
              } catch (_) {}
              try {
                client.release(true);
              } catch (_) {}
              client = undefined;
            }
            const msg = error instanceof Error ? error.message : String(error);
            if (isTransientPgError(msg) && attempt < 2) {
              await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
              continue;
            }
            throw error;
          } finally {
            if (client) client.release();
          }
        }
        throw lastErr;
      },
    );
  })().catch((err) => {
    globalRef.__pgSqlPromise__ = undefined;
    throw err;
  });
  return globalRef.__pgSqlPromise__;
}

let workersSqlInstance: Sql | null = null;
let sqlPromise: Promise<Sql> | null = null;

export function getSql(): Promise<Sql> {
  if (isWorkers) {
    if (!workersSqlInstance) {
      workersSqlInstance = toSql(
        async <T>(text: string, params: unknown[]) => runWorkersQuery<T>(text, params),
        async <T>(fn: (tx: Sql) => Promise<T>) => runWorkersTransaction<T>(fn),
      );
    }
    return Promise.resolve(workersSqlInstance);
  }
  sqlPromise ??= createNeonSql().catch((err) => {
    sqlPromise = null;
    throw err;
  });
  return sqlPromise;
}

export function ensureDbReady(): Promise<void> {
  return Promise.resolve();
}
