import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || "").trim();
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || "").trim();

export const isSupabaseConfigured: boolean = Boolean(
  supabaseUrl.startsWith("https://") &&
    !supabaseUrl.includes("unconfigured.supabase.co") &&
    !supabaseUrl.includes("placeholder.supabase.co") &&
    supabaseAnonKey &&
    supabaseAnonKey !== "unconfigured-key" &&
    supabaseAnonKey !== "placeholder-key" &&
    !supabaseAnonKey.includes("fallback_key"),
);

function createInertSupabaseClient(): SupabaseClient {
  const notConfiguredError = new Error("Supabase realtime client is not configured.");
  const makeChannel = () => {
    const channel: Record<string, any> = {
      on: () => channel,
      subscribe: () => channel,
      unsubscribe: async () => "ok",
    };
    return channel;
  };
  const makeQueryBuilder = (): any => {
    const resolved = Promise.resolve({ data: null, error: notConfiguredError });
    const proxy: any = new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === "then") return resolved.then.bind(resolved);
          if (prop === "catch") return resolved.catch.bind(resolved);
          if (prop === "finally") return resolved.finally.bind(resolved);
          return () => proxy;
        },
      },
    );
    return proxy;
  };
  return {
    channel: () => makeChannel(),
    removeChannel: async () => "ok",
    removeAllChannels: async () => [],
    from: () => makeQueryBuilder(),
  } as unknown as SupabaseClient;
}

export const supabase: SupabaseClient = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : createInertSupabaseClient();
