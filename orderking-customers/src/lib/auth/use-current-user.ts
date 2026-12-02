import { useState, useEffect } from "react";
import { authClient, authEnabled, getPhoneSession } from "./client";
export type AppUser = {
  id: string;
  displayName: string | null;
  primaryEmail: string | null;
  profileImageUrl: string | null;
  phone?: string | null;
  role?: string | null;
  isDevFallback: boolean;
};
export const DEV_USER: AppUser = {
  id: "dev-user",
  displayName: "Dev User",
  primaryEmail: "dev@orderking.in",
  profileImageUrl: null,
  isDevFallback: true,
};
export type CurrentUserState = {
  user: AppUser | null;
  isPending: boolean;
};
export function useCurrentUserState(): CurrentUserState {
  const [phoneSession, setPhoneSessionState] = useState<any | null>(() => getPhoneSession());
  useEffect(() => {
    const sync = () => setPhoneSessionState(getPhoneSession());
    sync();
    window.addEventListener("orderking-auth-updated", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("orderking-auth-updated", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const { data, isPending } = authClient.useSession();
  if (!authEnabled) return { user: DEV_USER, isPending: false };
  const user = data?.user;
  const matchedMeta =
    user && phoneSession?.user && phoneSession.user.id === user.id
      ? phoneSession.user
      : null;
  return {
    user: user
      ? {
          id: user.id,
          displayName: user.name ?? matchedMeta?.name ?? null,
          primaryEmail: user.email ?? matchedMeta?.email ?? null,
          profileImageUrl: user.image ?? null,
          phone: (user as any).phone ?? matchedMeta?.phone ?? null,
          role: (user as any).role ?? matchedMeta?.role ?? "customer",
          isDevFallback: false,
        }
      : null,
    isPending,
  };
}
export function useCurrentUser(): AppUser | null {
  return useCurrentUserState().user;
}
