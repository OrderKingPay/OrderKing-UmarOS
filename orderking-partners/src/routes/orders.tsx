import { redirect, createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { VendorShell } from "@/components/vendor-shell";
import { OrderCard, type OrderView } from "@/components/order-card";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useT } from "@/components/use-t";
import { useVendor } from "@/components/use-vendor";
import { useClientState } from "@/lib/client-state";
import { listOrders } from "@/lib/server/api-orders";
import { formatINR } from "@/lib/money";
import { isFeatureEnabled } from "@/lib/platform-config";
import { supabaseCloud, isSupabaseConfigured } from "@/lib/db-cloud";
import { isAutoPrintEnabled } from "@/lib/hardware/thermal-printer";
import { kotHardware } from "@/lib/printer/persistent-kot-printer";
import { BellOff, FileSpreadsheet, Flame, Search, Volume2, VolumeX } from "lucide-react";
import { useKitchenRushStore, calculateOrderRushEta } from "@/lib/orders/kitchen-rush";

export const Route = createFileRoute("/orders")({
  beforeLoad: ({ context }) => {
    if (typeof window !== "undefined") {
      let hasUser = Boolean(context?.sessionUser);
      if (!hasUser) {
        try {
          const raw = window.localStorage.getItem("orderking.phone.session");
          if (raw && JSON.parse(raw)?.user?.id) hasUser = true;
        } catch {}
      }
      if (!hasUser) throw redirect({ to: "/login" });
    }
  },
  component: OrdersPage
});

type StateFilter = "ALL" | "NEEDS_ACTION" | "PREPARING" | "READY" | "DELIVERED" | "CANCELLED";

const STATE_PILLS: { id: StateFilter; label: string }[] = [
  { id: "ALL", label: "All" },
  { id: "NEEDS_ACTION", label: "Placed (Needs Action)" },
  { id: "PREPARING", label: "Preparing" },
  { id: "READY", label: "Ready" },
  { id: "DELIVERED", label: "Delivered" },
  { id: "CANCELLED", label: "Rejected / Cancelled" },
];

function startContinuousAlarm() {
  kotHardware.startIncomingOrderSiren();
}

function stopContinuousAlarm() {
  kotHardware.stopIncomingOrderSiren();
}

function matchesStateFilter(state: string, filter: StateFilter): boolean {
  if (filter === "ALL") return true;
  if (filter === "NEEDS_ACTION") return ["PLACED", "PENDING"].includes(state);
  if (filter === "PREPARING") return ["ACCEPTED", "CONFIRMED", "PREPARING"].includes(state);
  if (filter === "READY") return ["READY", "RIDER_ASSIGNED", "PICKED_UP", "ON_THE_WAY"].includes(state);
  if (filter === "DELIVERED") return state === "DELIVERED";
  if (filter === "CANCELLED") return ["REJECTED", "RESTAURANT_REJECTED", "CANCELLED"].includes(state);
  return true;
}

function OrdersPage() {
  const t = useT();
  const vendor = useVendor();
  const qc = useQueryClient();
  const soundOn = useClientState((s) => s.soundOn);
  const setSoundOn = useClientState((s) => s.setSoundOn);
  const [scope, setScope] = useState<"live" | "history" | "all">("live");
  const [searchQuery, setSearchQuery] = useState("");
  const [stateFilter, setStateFilter] = useState<StateFilter>("ALL");

  const rush = useKitchenRushStore();
  const rushActive = rush.isActive;
  const rushBuffer = rush.bufferMinutes;

  const q = useQuery({
    queryKey: ["orders", vendor.restaurantId, scope],
    queryFn: () => listOrders({ data: { restaurantId: vendor.restaurantId, scope } }),
    enabled: Boolean(vendor.restaurantId),
    refetchInterval: scope === "live" ? 3000 : false,
  });

  const rawOrders = q.data?.orders ?? [];
  const pending = rawOrders.filter((o: any) => ["PLACED", "PENDING"].includes(String(o.state))).length;
  const prev = useRef(pending);

  useEffect(() => {
    if (scope === "live" && isFeatureEnabled("new_order_sound") && soundOn && pending > 0) {
      startContinuousAlarm();
    } else {
      stopContinuousAlarm();
    }
    prev.current = pending;

    return () => stopContinuousAlarm();
  }, [pending, soundOn, scope]);

  useEffect(() => {
    if (!vendor.restaurantId || !isSupabaseConfigured) return;

    const channel = supabaseCloud
      .channel(`partner-orders-live-${vendor.restaurantId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "orders",
          filter: `restaurant_id=eq.${vendor.restaurantId}`,
        },
        async (payload) => {
          console.log("[Realtime:Orders] Order change detected:", payload.eventType);
          void qc.invalidateQueries({ queryKey: ["orders"] });
          void qc.invalidateQueries({ queryKey: ["dashboard"] });

          const newOrder = payload.new as any;
          if (!newOrder) return;

          const isAccepted = newOrder.state === "ACCEPTED" || newOrder.state === "CONFIRMED";
          const isNewArrival = payload.eventType === "INSERT";
          const autoPrint = isAutoPrintEnabled();

          if (isAccepted || (isNewArrival && autoPrint)) {
            try {
              await kotHardware.autoPrintEscPos(newOrder, {
                restaurantName: vendor.selected?.restaurantName,
              });
            } catch (err) {
              console.error("[Realtime:Orders] Silent KOT auto-print error:", err);
            }
          }

          if (isNewArrival && isFeatureEnabled("new_order_sound") && soundOn) {
            kotHardware.startIncomingOrderSiren();
          }
        }
      )
      .subscribe();

    return () => {
      void supabaseCloud.removeChannel(channel);
    };
  }, [vendor.restaurantId, vendor.selected?.restaurantName, qc]);

  if (!vendor.restaurantId && !vendor.isPending) {
    return (
      <VendorShell title={t("nav.orders")}>
        <Card className="p-6 space-y-4 rounded-3xl border-gray-200 bg-white text-gray-900 shadow-xs">
          <p className="font-bold text-base">{t("onboarding.title")}</p>
          <Button asChild className="bg-[#E23744] hover:bg-[#d32f2f] text-white font-bold rounded-xl h-11 px-6">
            <Link to="/onboarding">{t("common.next")}</Link>
          </Button>
        </Card>
      </VendorShell>
    );
  }

  const filteredOrders = rawOrders.filter((o: any) => {
    if (!matchesStateFilter(String(o.state), stateFilter)) return false;
    const term = searchQuery.trim().toLowerCase();
    if (!term) return true;
    const numMatch = String(o.orderNumber ?? "").toLowerCase().includes(term);
    const areaMatch = String(o.customerArea ?? "").toLowerCase().includes(term);
    const itemMatch = Array.isArray(o.lines)
      ? o.lines.some((l: any) => String(l.itemName ?? "").toLowerCase().includes(term))
      : false;
    return numMatch || areaMatch || itemMatch;
  });

  function exportOrdersCsv() {
    const header = [
      "order_number",
      "placed_at",
      "state",
      "payment_method",
      "customer_area",
      "food_value_paise",
      "packing_paise",
      "restaurant_discount_paise",
      "platform_funded_discount_paise",
      "tax_paise",
      "commission_paise",
      "refund_adjustment_paise",
      "restaurant_payable_paise",
    ].join(",");

    const rows = filteredOrders.map((o: any) =>
      [
        `"${String(o.orderNumber ?? "").replace(/"/g, '""')}"`,
        `"${String(o.placedAt ?? "")}"`,
        `"${String(o.state ?? "")}"`,
        `"${String(o.paymentMethod ?? "")}"`,
        `"${String(o.customerArea ?? "").replace(/"/g, '""')}"`,
        o.prices?.foodValuePaise ?? 0,
        o.prices?.packingPaise ?? 0,
        o.prices?.restaurantDiscountPaise ?? 0,
        o.prices?.platformFundedDiscountPaise ?? 0,
        o.prices?.taxPaise ?? 0,
        o.prices?.commissionPaise ?? 0,
        o.prices?.refundAdjustmentPaise ?? 0,
        o.prices?.restaurantPayablePaise ?? 0,
      ].join(","),
    );

    const blob = new Blob([[header, ...rows].join("\n")], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `orderking-orders-${scope}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
  }

  const totalNetPayablePaise = filteredOrders.reduce(
    (sum: number, o: any) => sum + (o.prices?.restaurantPayablePaise ?? 0),
    0,
  );

  return (
    <VendorShell
      title={t("nav.orders")}
      dataLabel={q.data?.dataLabel ?? vendor.dataLabel}
      stale={q.isError}
      restaurantName={vendor.selected?.restaurantName}
    >
      {/* Kitchen Rush / Overload Buffer Mode */}
      {rushActive ? (
        <div className="rounded-2xl border-2 border-rose-500 bg-rose-50 p-4 shadow-xs text-rose-900 space-y-3 animate-in fade-in">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="relative flex size-3">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75" />
                <span className="relative inline-flex rounded-full size-3 bg-rose-600" />
              </span>
              <div>
                <div className="flex items-center gap-2">
                  <Flame className="size-5 text-rose-600 animate-bounce" />
                  <h2 className="text-sm sm:text-base font-black uppercase tracking-wide text-rose-900">
                    Kitchen Rush Mode (+{rushBuffer} mins)
                  </h2>
                </div>
                <p className="text-xs text-rose-700 mt-0.5">
                  Additional preparation time applied across active incoming orders.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="flex items-center rounded-xl bg-white border border-rose-200 p-1 font-mono text-xs">
                <button
                  type="button"
                  onClick={() => rush.activate(10)}
                  className={`px-3 py-1.5 rounded-lg font-bold transition cursor-pointer ${
                    rushBuffer === 10
                      ? "bg-orange-500 text-white shadow-xs"
                      : "text-gray-700 hover:text-gray-900"
                  }`}
                >
                  +10 Mins
                </button>
                <button
                  type="button"
                  onClick={() => rush.activate(15)}
                  className={`px-3 py-1.5 rounded-lg font-bold transition cursor-pointer ${
                    rushBuffer === 15
                      ? "bg-rose-600 text-white shadow-xs"
                      : "text-gray-700 hover:text-gray-900"
                  }`}
                >
                  +15 Mins
                </button>
              </div>

              <Button
                size="sm"
                variant="outline"
                onClick={() => rush.deactivate()}
                className="text-xs font-bold border-rose-300 bg-white hover:bg-rose-100 text-rose-800 cursor-pointer"
              >
                Turn Off Rush Mode
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-gray-200 bg-white p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs shadow-xs text-gray-900">
          <div className="flex items-center gap-2.5">
            <Flame className="size-4 text-orange-500" />
            <div>
              <span className="font-bold text-gray-900">Kitchen Rush Buffer Mode:</span>
              <span className="text-gray-500 ml-1.5">
                Experiencing ticket surge? Add a prep buffer and dynamically push back rider arrival windows.
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2 font-mono">
            <button
              type="button"
              onClick={() => rush.activate(10)}
              className="px-3 py-1.5 rounded-xl bg-orange-50 hover:bg-orange-100 border border-orange-200 text-orange-900 font-bold text-xs transition cursor-pointer"
            >
              +10m Rush
            </button>
            <button
              type="button"
              onClick={() => rush.activate(15)}
              className="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-800 font-bold text-xs transition cursor-pointer"
            >
              +15m Rush (Surge)
            </button>
          </div>
        </div>
      )}

      {/* Scope & Export Controls */}
      <Card className="border-gray-200 bg-white p-5 rounded-2xl shadow-xs space-y-4 text-gray-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={scope === "live" ? "primary" : "secondary"}
              onClick={() => setScope("live")}
              className={scope === "live" ? "bg-[#E23744] hover:bg-[#d32f2f] text-white font-bold rounded-xl" : "border-gray-300 bg-white text-gray-700 hover:bg-gray-50 rounded-xl font-semibold"}
            >
              {t("orders.live")}
            </Button>
            <Button
              size="sm"
              variant={scope === "history" ? "primary" : "secondary"}
              onClick={() => setScope("history")}
              className={scope === "history" ? "bg-[#E23744] hover:bg-[#d32f2f] text-white font-bold rounded-xl" : "border-gray-300 bg-white text-gray-700 hover:bg-gray-50 rounded-xl font-semibold"}
            >
              {t("orders.history")}
            </Button>
            <Button
              size="sm"
              variant={scope === "all" ? "primary" : "secondary"}
              onClick={() => setScope("all")}
              className={scope === "all" ? "bg-[#E23744] hover:bg-[#d32f2f] text-white font-bold rounded-xl" : "border-gray-300 bg-white text-gray-700 hover:bg-gray-50 rounded-xl font-semibold"}
            >
              All Orders
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => exportOrdersCsv()}
              disabled={filteredOrders.length === 0}
              className="text-xs border-gray-300 bg-white hover:bg-gray-50 text-gray-700 rounded-xl font-semibold"
            >
              <FileSpreadsheet className="mr-1.5 size-3.5 text-emerald-600" />
              Export Orders CSV ({filteredOrders.length})
            </Button>
            {scope === "live" && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => stopContinuousAlarm()}
                  className="text-xs border-gray-300 bg-white hover:bg-gray-50 text-gray-700 rounded-xl font-semibold"
                >
                  <BellOff className="mr-1 size-3.5 text-orange-500" />
                  Silence
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  className="rounded-xl border-gray-300"
                  aria-label={soundOn ? t("kitchen.soundOn") : t("kitchen.soundOff")}
                  onClick={() => setSoundOn(!soundOn)}
                >
                  {soundOn ? <Volume2 className="size-4" /> : <VolumeX className="size-4" />}
                </Button>
              </>
            )}
          </div>
        </div>

        {/* Order Search & State Filter Bar */}
        <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-3 pt-3 border-t border-gray-100">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-4 text-gray-400" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by order number, locality, or dish name..."
              className="pl-9 h-10 text-xs bg-white border-gray-300 text-gray-900 placeholder:text-gray-400 focus:border-[#E23744] rounded-xl"
            />
          </div>
          <div className="flex items-center gap-3 text-xs text-gray-500 font-mono self-center">
            <span>Showing: <strong className="text-gray-900">{filteredOrders.length}</strong></span>
            <span>Net Payable: <strong className="text-emerald-700 font-bold">{formatINR(totalNetPayablePaise)}</strong></span>
          </div>
        </div>

        {/* State Filter Pills */}
        <div className="flex flex-wrap gap-2 pt-1">
          {STATE_PILLS.map((pill) => {
            const count = rawOrders.filter((o: any) =>
              matchesStateFilter(String(o.state), pill.id),
            ).length;
            const active = stateFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => setStateFilter(pill.id)}
                className={`rounded-full px-3.5 py-1 text-xs font-bold transition cursor-pointer ${
                  active
                    ? "bg-[#E23744] text-white shadow-xs"
                    : "border border-gray-300 bg-white text-gray-700 hover:bg-gray-50"
                }`}
              >
                {pill.label} ({count})
              </button>
            );
          })}
        </div>
      </Card>

      <div className="grid gap-3">
        {filteredOrders.length === 0 ? (
          <Card className="p-8 text-center text-sm text-gray-500 rounded-3xl border-gray-200 bg-white shadow-xs">
            {t("orders.empty")}
          </Card>
        ) : (
          filteredOrders.map((o: any) => {
            const isLiveActive = ["PLACED", "PENDING", "ACCEPTED", "CONFIRMED", "PREPARING"].includes(
              String(o.state),
            );
            const rushAdj = rushActive && isLiveActive ? calculateOrderRushEta(o, rushBuffer) : null;

            return (
              <div key={o.id} className="space-y-1.5">
                {rushAdj && (
                  <div className="rounded-2xl border border-rose-300 bg-rose-50 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-900 font-sans shadow-xs">
                    <div className="flex items-center gap-2">
                      <span className="size-2 rounded-full bg-rose-600 animate-ping" />
                      <span className="font-bold text-rose-900">Kitchen Rush Buffer Active</span>
                      <span className="text-[11px] font-mono text-orange-900 bg-orange-100 px-2 py-0.5 rounded font-bold">
                        +{rushBuffer}m buffer
                      </span>
                    </div>
                    <div className="flex items-center gap-3 text-[11px] font-mono text-gray-700">
                      <span>
                        Effective Prep: <strong className="text-gray-900">{rushAdj.bufferedPrepMinutes}m</strong>
                      </span>
                      <span>
                        Rider Pickup Window:{" "}
                        <strong className="text-orange-900 font-bold">
                          {new Date(rushAdj.adjustedRiderArrivalAt).toLocaleTimeString([], {
                            hour: "numeric",
                            minute: "2-digit",
                          })}
                        </strong>{" "}
                        (delayed +{rushBuffer}m)
                      </span>
                    </div>
                  </div>
                )}
                <OrderCard
                  order={o as unknown as OrderView}
                  restaurantId={vendor.restaurantId}
                  dataLabel={q.data?.dataLabel}
                  prepThrottleBuffer={rushActive && isLiveActive ? rushBuffer : 0}
                  onChanged={() => {
                    void qc.invalidateQueries({ queryKey: ["orders"] });
                    void qc.invalidateQueries({ queryKey: ["dashboard"] });
                  }}
                />
              </div>
            );
          })
        )}
      </div>
    </VendorShell>
  );
}

export { StructuredRejectionModal } from "@/components/orders/structured-rejection-modal";
