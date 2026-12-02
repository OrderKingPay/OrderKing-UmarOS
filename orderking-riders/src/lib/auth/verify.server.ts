import { getRequest } from "@tanstack/react-start/server";
import { gateIdentityEnabled } from "./gate-identity.server";
import { auth, authConfigured } from "./server";

/**
 * Server-side session resolution (server-only).
 *
 * Because this app runs its OWN Better Auth at same-origin `/api/auth/*`, the
 * session cookie is sent with every request to this app — server functions AND
 * SSR loaders included. So we resolve the user straight from the request cookies
 * via `auth.api.getSession` (no client-minted JWT needed). Never trust a
 * client-supplied user id — only the result of this verification.
 */

/** True when a real database is configured server-side. */
const databaseConfigured = Boolean(process.env.DATABASE_URL?.trim());

/** Re-export so callers can branch on it without importing `server.ts`. */
export { authConfigured };

if (databaseConfigured && !authConfigured) {
  console.error(
    "[auth] DATABASE_URL is set but auth is disabled (VITE_AUTH_ENABLED=false) " +
      "— requireUserId() will reject every request (fail closed) rather than " +
      "share one dev user on a real database.",
  );
}

/**
 * Thrown by `requireUserId` when the caller has no valid session. Carries
 * `status: 401`; the message is a stable contract — match
 * `err.message === "Unauthorized"` client-side to send the visitor to sign-in.
 */
export class UnauthorizedError extends Error {
  readonly status = 401;
  constructor() {
    super("Unauthorized");
    this.name = "UnauthorizedError";
  }
}

export type VerifiedUser = { id: string; email: string | null };

/**
 * Resolve the signed-in user from the current request, or `null` when auth isn't
 * configured / nobody is signed in. Safe to call from server functions and SSR
 * loaders.
 */
export async function getSessionUser(
  bearerToken?: string,
): Promise<VerifiedUser | null> {
  try {
    const request = getRequest();
    if (!request) return null;

    if (!authConfigured && !gateIdentityEnabled()) return null;

    // Clone request headers before adding safe defaults (incoming Headers may be immutable in Workers)
    const headers = new Headers(request.headers);
    if (!headers.get("host")) {
      headers.set("host", headers.get("x-forwarded-host") || "rider.orderkingpay.com");
    }
    if (!headers.get("x-forwarded-proto")) {
      const host = headers.get("host") || "";
      headers.set("x-forwarded-proto", host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https");
    }
    if (bearerToken) {
      headers.set("Authorization", `Bearer ${bearerToken}`);
    }

    const session = await auth.api.getSession({ headers });
    if (session?.user) {
      return { id: session.user.id, email: session.user.email ?? null };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolve the current user id for a server function, or throw when unauthorized.
 */
export async function requireUserId(bearerToken?: string): Promise<string> {
  if (false) {
    throw new Error(
      "Auth is not configured. DEV_USER_ID mock has been eliminated.",
    );
  }
  const user = await getSessionUser(bearerToken);
  if (!user) throw new UnauthorizedError();
  return user.id;
}
