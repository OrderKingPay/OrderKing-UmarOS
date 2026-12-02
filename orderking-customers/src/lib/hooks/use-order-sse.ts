import { useEffect, useRef, useState } from "react";
import { getBearerToken } from "@/lib/auth/client";
import { isSupabaseConfigured, supabase } from "@/lib/db-cloud";

export type OrderSSEEvent = {
  orderId: string;
  status: string;
  riderLat?: number;
  riderLng?: number;
  eta?: number;
  step?: number;
  timestamp: string;
};

const TERMINAL_STATUSES = new Set([
  "DELIVERED",
  "CANCELLED",
  "CANCELLED_BY_CUSTOMER",
  "REJECTED",
  "REFUNDED",
  "FAILED_PAYMENT",
  "NOT_FOUND",
]);

export function useOrderSSE(orderId: string | undefined, onEvent?: (e: OrderSSEEvent) => void) {
  const [lastEvent, setLastEvent] = useState<OrderSSEEvent | null>(null);
  const [connected, setConnected] = useState(false);
  const [isSlowNetwork, setIsSlowNetwork] = useState(false);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    if (!orderId || typeof window === "undefined") return;

    let cancelled = false;
    let eventSource: EventSource | null = null;
    let abortController: AbortController | null = null;
    let reconnectTimer: number | null = null;
    let supabaseChannel: any = null;

    const handleIncomingEvent = (raw: any) => {
      if (cancelled || !raw || typeof raw !== "object") return;
      if (raw.error) return;
      const status = String(raw.status || "").toUpperCase();
      if (!status || status === "NOT_FOUND") return;

      const evt: OrderSSEEvent = {
        orderId: String(raw.orderId || orderId),
        status,
        riderLat: typeof raw.riderLat === "number" ? raw.riderLat : undefined,
        riderLng: typeof raw.riderLng === "number" ? raw.riderLng : undefined,
        eta: typeof raw.eta === "number" ? raw.eta : undefined,
        step: typeof raw.step === "number" ? raw.step : undefined,
        timestamp: String(raw.timestamp || new Date().toISOString()),
      };
      setConnected(true);
      setIsSlowNetwork(false);
      setLastEvent(evt);
      onEventRef.current?.(evt);
      return TERMINAL_STATUSES.has(status);
    };

    const streamUrl = `/api/orders/${encodeURIComponent(orderId)}/stream`;
    const bearerToken = getBearerToken();

    if (bearerToken) {
      // Partitioned live-preview iframe fallback: stream SSE over fetch with Authorization Bearer
      const connectFetchStream = async () => {
        abortController = new AbortController();
        try {
          const response = await fetch(streamUrl, {
            headers: {
              Accept: "text/event-stream",
              Authorization: `Bearer ${bearerToken}`,
            },
            signal: abortController.signal,
          });
          if (!response.ok || !response.body) {
            throw new Error(`SSE stream HTTP ${response.status}`);
          }
          if (!cancelled) {
            setConnected(true);
            setIsSlowNetwork(false);
          }

          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          let doneTerminal = false;

          while (!cancelled && !doneTerminal) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const frames = buffer.split("\n\n");
            buffer = frames.pop() ?? "";
            for (const frame of frames) {
              for (const line of frame.split("\n")) {
                if (!line.startsWith("data:")) continue;
                const payloadText = line.slice(5).trim();
                if (!payloadText) continue;
                try {
                  const parsed = JSON.parse(payloadText);
                  if (handleIncomingEvent(parsed)) {
                    doneTerminal = true;
                  }
                } catch {
                  // Ignore malformed heartbeat chunk
                }
              }
            }
          }
        } catch {
          if (!cancelled) {
            setConnected(false);
            setIsSlowNetwork(true);
            reconnectTimer = window.setTimeout(() => {
              if (!cancelled) void connectFetchStream();
            }, 5000);
          }
        }
      };
      void connectFetchStream();
    } else if (typeof EventSource !== "undefined") {
      eventSource = new EventSource(streamUrl, { withCredentials: true });
      eventSource.onopen = () => {
        if (cancelled) return;
        setConnected(true);
        setIsSlowNetwork(false);
      };
      eventSource.onmessage = (msg) => {
        if (cancelled || !msg.data) return;
        try {
          const parsed = JSON.parse(msg.data);
          if (handleIncomingEvent(parsed)) {
            eventSource?.close();
          }
        } catch {
          // Ignore malformed chunk
        }
      };
      eventSource.onerror = () => {
        if (cancelled) return;
        setConnected(false);
        setIsSlowNetwork(true);
      };
    }

    // Optional secondary Supabase Realtime channel ONLY when anon key is explicitly configured
    if (isSupabaseConfigured) {
      try {
        supabaseChannel = supabase
          .channel(`public:orders:${orderId}`)
          .on(
            "postgres_changes",
            {
              event: "*",
              schema: "public",
              table: "orders",
              filter: `id=eq.${orderId}`,
            },
            (payload: any) => {
              const raw = payload.new || {};
              const rawStatus = raw.status || raw.state || "";
              if (!rawStatus) return;
              handleIncomingEvent({
                orderId: raw.id || orderId,
                status: String(rawStatus).toUpperCase(),
                riderLat: raw.rider_lat ?? raw.current_lat,
                riderLng: raw.rider_lng ?? raw.current_lng,
                timestamp: new Date().toISOString(),
              });
            },
          )
          .subscribe((status: string) => {
            if (status === "SUBSCRIBED" && !cancelled) {
              setConnected(true);
            }
          });
      } catch {
        // Non-blocking: primary SSE + 5s polling continue unaffected
      }
    }

    return () => {
      cancelled = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (abortController) abortController.abort();
      if (eventSource) eventSource.close();
      if (supabaseChannel) {
        void supabase.removeChannel(supabaseChannel);
      }
    };
  }, [orderId]);

  return { lastEvent, connected, isSlowNetwork };
}
