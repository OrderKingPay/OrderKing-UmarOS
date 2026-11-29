import { runWithRequestDbScope } from "../../src/lib/db";

/**
 * Nitro middleware establishing a request-scoped database boundary.
 * In Cloudflare Workers, all TCP/TLS connections opened to Supabase pooler
 * during this request are automatically tracked and closed before the request
 * context finishes, preventing the runtime from aborting subsequent requests.
 */
export default async function requestDbMiddleware(
  _event: any,
  next: () => unknown | Promise<unknown>,
): Promise<unknown> {
  return runWithRequestDbScope(async () => {
    return await next();
  });
}
