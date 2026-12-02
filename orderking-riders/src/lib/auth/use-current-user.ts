import { useState, useEffect } from "react";
import { authClient, authEnabled, getPhoneSession, setPhoneSession } from "./client";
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
  useEffect(() => {
    if (authEnabled && !isPending && !data?.user && phoneSession?.user) {
      setPhoneSession(null);
    }
  }, [isPending, data?.user, phoneSession]);

  if (!authEnabled) return { user: DEV_USER, isPending: false };
  const user = data?.user as any;
  if (!user) {
    return { user: null, isPending };
  }
  const phone = user.phone ?? phoneSession?.user?.phone ?? null;
  const role = user.role ?? phoneSession?.user?.role ?? "rider";
  return {
    user: {
      id: user.id,
      displayName: user.name ?? phoneSession?.user?.name ?? null,
      primaryEmail: user.email ?? null,
      profileImageUrl: user.image ?? null,
      phone,
      role,
      isDevFallback: false,
    },
    isPending,
  };
}
export function useCurrentUser(): AppUser | null {
  return useCurrentUserState().user;
}
