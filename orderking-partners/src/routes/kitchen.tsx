import { redirect, createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { VendorShell } from "@/components/vendor-shell";
import { OrderCard, type OrderView } from "@/components/order-card";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useT } from "@/components/use-t";
import { useVendor } from "@/components/use-vendor";
import { useClientState } from "@/lib/client-state";
import { getOperatingSnapshot, listOrders, quickThrottleKitchen } from "@/lib/server/api-orders";
import { transitionOrderViaHDmaster } from "@/lib/server/hdmaster-order-transition";
import { can } from "@/lib/rbac";
import { isFeatureEnabled, type AppLanguage } from "@/lib/platform-config";
import { INDIAN_LANGUAGE_CATALOG } from "@/lib/i18n";
import { supabaseCloud, isSupabaseConfigured } from "@/lib/db-cloud";
import {
  BellOff,
  BellRing,
  ChefHat,
  Volume2,
  VolumeX,
  Flame,
  PauseCircle,
  PlayCircle,
  LayoutGrid,
  Monitor,
} from "lucide-react";
import { KitchenDisplayStation } from "@/components/kitchen-display-station";
import { useKitchenRushStore } from "@/lib/orders/kitchen-rush";
import { toast } from "sonner";

export const Route = createFileRoute("/kitchen")({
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
  component: KitchenPage
});

const COLS = [
  { state: "PLACED", key: "kitchen.new", label: "New" },
  { state: "ACCEPTED", key: "kitchen.accepted", label: "Accepted" },
  { state: "PREPARING", key: "kitchen.preparing", label: "Preparing" },
  { state: "READY", key: "kitchen.ready", label: "Ready" },
  { state: "RIDER_ASSIGNED", key: "kitchen.pickup", label: "Handover" },
] as const;

function getVoiceBcp47(lang: AppLanguage): string {
  return INDIAN_LANGUAGE_CATALOG.find((item) => item.code === lang)?.bcp47 ?? "en-IN";
}

/**
 * 10 Official Benchmark Languages Speech Alert Builder
 */
export function buildLocalizedVoiceAlert(lang: AppLanguage, shortId: string, amountRs: number): string {
  switch (lang) {
    case "hi":
      return `ऑर्डर किंग किचन अलर्ट: नया ऑर्डर नंबर ${shortId} प्राप्त हुआ है। कुल राशि ${amountRs} रुपये।`;
    case "bn":
      return `অর্ডার কিং কিচেন অ্যালার্ট: নতুন অর্ডার নম্বর ${shortId} এসেছে। মোট মূল্য ${amountRs} টাকা।`;
    case "gu":
      return `ઓર્ડર કિંગ કિચન એલર્ટ: નવો ઓર્ડર નંબર ${shortId} મળ્યો છે. કુલ રકમ ${amountRs} રૂપિયા.`;
    case "kn":
      return `ಆರ್ಡರ್ ಕಿಂಗ್ ಕಿಚನ್ ಅಲರ್ಟ್: ಹೊಸ ಆರ್ಡರ್ ಸಂಖ್ಯೆ ${shortId} ಬಂದಿದೆ. ಒಟ್ಟು ಮೊತ್ತ ${amountRs} ರೂಪಾಯಿ.`;
    case "ml":
      return `ഓർഡർ കിംഗ് കിച്ചൻ അലേർട്ട്: പുതിയ ഓർഡർ നമ്പർ ${shortId} ലഭിച്ചു. ആകെ തുക ${amountRs} രൂപ.`;
    case "mr":
      return `ऑर्डर किंग किचन अलर्ट: नवीन ऑर्डर क्रमांक ${shortId} प्राप्त झाली आहे. एकूण रक्कम ${amountRs} रुपये।`;
    case "pa":
      return `ਆਰਡਰ ਕਿੰਗ ਕਿਚਨ ਅਲਰਟ: ਨਵਾਂ ਆਰਡਰ ਨੰਬਰ ${shortId} ਪ੍ਰਾਪਤ ਹੋਇਆ ਹੈ। ਕੁੱਲ ਰਕਮ ${amountRs} ਰੁਪਏ।`;
    case "ta":
      return `ஆர்டர் கிங் கிச்சன் அலர்ட்: புதிய ஆர்டர் எண் ${shortId} வந்துள்ளது. மொத்த தொகை ${amountRs} ரூபாய்.`;
    case "te":
      return `ఆర్డర్ కింగ్ కిచెన్ అలర్ట్: కొత్త ఆర్డర్ నంబర్ ${shortId} వచ్చింది. మొత్తం విలువ ${amountRs} రూపాయలు.`;
    case "en":
    default:
      return `Order King Kitchen Alert: New order #${shortId} received. Order value ₹${amountRs}.`;
  }
}

// Global continuous alarm state
let alarmAudioCtx: AudioContext | null = null;
let alarmOscillator: OscillatorNode | null = null;
let alarmGain: GainNode | null = null;
let isAlarmPlaying = false;

function startContinuousAlarm() {
  if (isAlarmPlaying) return;
  try {
    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;

    if (!alarmAudioCtx) {
      alarmAudioCtx = new AudioContextClass();
    }

    if (alarmAudioCtx.state === "suspended") {
      void alarmAudioCtx.resume();
    }

    alarmOscillator = alarmAudioCtx.createOscillator();
    alarmGain = alarmAudioCtx.createGain();

    alarmOscillator.type = "square";
    const lfo = alarmAudioCtx.createOscillator();
    lfo.type = "square";
    lfo.frequency.value = 2;

    const lfoGain = alarmAudioCtx.createGain();
    lfoGain.gain.value = 800;

    lfo.connect(lfoGain);
    lfoGain.connect(alarmOscillator.frequency);

    alarmOscillator.frequency.value = 800;
    alarmGain.gain.value = 1.0;

    alarmOscillator.connect(alarmGain);
    alarmGain.connect(alarmAudioCtx.destination);

    alarmOscillator.start();
    lfo.start();

    isAlarmPlaying = true;
  } catch (e) {
    console.error("Failed to start continuous alarm", e);
  }
}

function stopContinuousAlarm() {
  if (!isAlarmPlaying) return;
  try {
    if (alarmOscillator) {
      alarmOscillator.stop();
      alarmOscillator.disconnect();
      alarmOscillator = null;
    }
    if (alarmGain) {
      alarmGain.disconnect();
      alarmGain = null;
    }
    isAlarmPlaying = false;
  } catch (e) {
    console.error("Failed to stop alarm", e);
  }
}

function playKitchenBell() {
  startContinuousAlarm();
  setTimeout(stopContinuousAlarm, 1000);
}

function speakKitchenOrder(orderId: string, totalPaise: number, lang: AppLanguage = "en") {
  try {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const amountRs = Math.round(totalPaise / 100);
    const shortId = orderId.slice(-4).toUpperCase();
    const text = buildLocalizedVoiceAlert(lang, shortId, amountRs);
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = getVoiceBcp47(lang);
    utterance.rate = 1.0;
    utterance.pitch = 1.05;
    window.speechSynthesis.speak(utterance);
  } catch {
    /* ignore speech synthesis errors */
  }
}

function matchesColumn(orderState: string, colState: (typeof COLS)[number]["state"]): boolean {
  if (colState === "PLACED") return ["PLACED", "PENDING"].includes(orderState);
  if (colState === "ACCEPTED") return ["ACCEPTED", "CONFIRMED"].includes(orderState);
  if (colState === "RIDER_ASSIGNED") {
    return ["RIDER_ASSIGNED", "PICKED_UP", "ON_THE_WAY"].includes(orderState);
  }
  return orderState === colState;
}

export function KitchenPage({
  defaultTab = "BOARD",
}: {
  defaultTab?: "BOARD" | "KDS";
} = {}) {
  const t = useT();
  const vendor = useVendor();
  const qc = useQueryClient();
  const lang = useClientState((s) => s.lang);
  const soundOn = useClientState((s) => s.soundOn);
  const setSoundOn = useClientState((s) => s.setSoundOn);

  // Active view tab: Live Kanban vs KDS Cook Station vs POS Gateway
  const [activeTab, setActiveTab] = useState<"BOARD" | "KDS">(defaultTab);
  const [testVoiceLang, setTestVoiceLang] = useState<AppLanguage>(lang);

  // Kitchen Throttling (+15m / +30m rush prep buffer) state
  const [throttleBuffer, setThrottleBuffer] = useState<number>(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("ok_kitchen_throttle_buffer");
      return saved ? parseInt(saved, 10) : 0;
    }
    return 0;
  });

  const [kitchenPaused, setKitchenPaused] = useState<boolean>(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("ok_kitchen_paused") === "true";
    }
    return false;
  });

  const handleSetThrottle = async (buffer: number) => {
    try {
      if (vendor.restaurantId) {
        if (kitchenPaused) {
          await quickThrottleKitchen({ data: { restaurantId: vendor.restaurantId, mode: "RESUME" } });
        }
        await quickThrottleKitchen({
          data: { restaurantId: vendor.restaurantId, mode: buffer > 0 ? "RUSH" : "NORMAL" },
        });
      }
      setThrottleBuffer(buffer);
      setKitchenPaused(false);
      if (typeof window !== "undefined") {
        localStorage.setItem("ok_kitchen_throttle_buffer", buffer.toString());
        localStorage.setItem("ok_kitchen_paused", "false");
      }
      if (buffer > 0) {
        useKitchenRushStore.getState().activate(buffer === 10 ? 10 : 15);
        toast.warning(`Kitchen Rush Buffer: +${buffer} mins prep SLA saved.`);
      } else {
        useKitchenRushStore.getState().deactivate();
        toast.success("Standard Kitchen SLA Restored (+0 mins).");
      }
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update kitchen throttle.");
    }
  };

  const handleToggleKitchenPause = async () => {
    const nextPaused = !kitchenPaused;
    try {
      if (vendor.restaurantId) {
        await quickThrottleKitchen({
          data: { restaurantId: vendor.restaurantId, mode: nextPaused ? "PAUSE" : "RESUME" },
        });
      }
      setKitchenPaused(nextPaused);
      if (typeof window !== "undefined") {
        localStorage.setItem("ok_kitchen_paused", nextPaused.toString());
      }
      if (nextPaused) {
        toast.error("Kitchen Paused: Storefront offline for incoming orders.");
      } else {
        toast.success("Kitchen Resumed: Storefront online for incoming orders.");
      }
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update kitchen status.");
    }
  };

  const handleBumpKdsOrder = async (orderId: string) => {
    if (!vendor.restaurantId) return;
    const target = allOrders.find((o: any) => o.id === orderId);
    try {
      const st = String(target?.state ?? "");
      const nonce = Date.now();
      if (["PLACED", "PENDING", "CREATED"].includes(st)) {
        await transitionOrderViaHDmaster({
          data: { restaurantId: vendor.restaurantId, orderId, action: "accept", idempotencyKey: `kds_acc_${orderId}_${nonce}` },
        });
      }
      if (["PLACED", "PENDING", "CREATED", "ACCEPTED", "CONFIRMED"].includes(st)) {
        await transitionOrderViaHDmaster({
          data: { restaurantId: vendor.restaurantId, orderId, action: "preparing", idempotencyKey: `kds_prep_${orderId}_${nonce}` },
        });
      }
      await transitionOrderViaHDmaster({
        data: { restaurantId: vendor.restaurantId, orderId, action: "ready", idempotencyKey: `kds_ready_${orderId}_${nonce}` },
      });
      toast.success(`Order #${target?.orderNumber ?? orderId.slice(-4)} marked Ready for Rider Pickup.`);
      void qc.invalidateQueries({ queryKey: ["orders"] });
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to mark order ready.");
      throw err;
    }
  };

  const q = useQuery({
    queryKey: ["orders", vendor.restaurantId, "live"],
    queryFn: () => listOrders({ data: { restaurantId: vendor.restaurantId, scope: "live" } }),
    enabled: Boolean(vendor.restaurantId),
  });

  useEffect(() => {
    if (!vendor.restaurantId) return;
    if (!isSupabaseConfigured) return;
    const channel = supabaseCloud
      .channel(`orders-${vendor.restaurantId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "orders",
          filter: `restaurant_id=eq.${vendor.restaurantId}`,
        },
        () => {
          void qc.invalidateQueries({ queryKey: ["orders", vendor.restaurantId, "live"] });
        },
      )
      .subscribe();

    return () => {
      void supabaseCloud.removeChannel(channel);
    };
  }, [vendor.restaurantId, qc]);

  const opQ = useQuery({
    queryKey: ["operatingSnapshot", vendor.restaurantId],
    queryFn: () => getOperatingSnapshot({ data: { restaurantId: vendor.restaurantId } }),
    enabled: Boolean(vendor.restaurantId && (!vendor.role || can(vendor.role, "hours.edit"))),
  });

  useEffect(() => {
    const rest = opQ.data?.restaurant;
    if (!rest) return;
    const dbPaused = Boolean(rest.emergency_closed || rest.vacation_mode);
    const dbPrep = Number(rest.prep_minutes ?? 20);
    const dbBuffer = dbPrep >= 35 ? 15 : dbPrep >= 30 ? 10 : 0;
    setKitchenPaused(dbPaused);
    setThrottleBuffer(dbBuffer);
  }, [opQ.data]);

  const allOrders = q.data?.orders ?? [];
  const pending = allOrders.filter((o: any) => matchesColumn(String(o.state), "PLACED")).length;
  const prev = useRef(pending);

  useEffect(() => {
    if (isFeatureEnabled("new_order_sound") && soundOn && pending > 0) {
      startContinuousAlarm();

      if (pending > prev.current) {
        const latest = allOrders.find((o: any) => matchesColumn(String(o.state), "PLACED"));
        if (latest) {
          speakKitchenOrder(latest.id, latest.prices?.customerTotalPaise ?? 0, lang);
        }
      }
    } else {
      stopContinuousAlarm();
    }
    prev.current = pending;

    return () => stopContinuousAlarm();
  }, [pending, soundOn, allOrders, lang]);

  if (!vendor.restaurantId && !vendor.isPending) {
    return (
      <VendorShell title={t("kitchen.title")}>
        <div className="mx-auto max-w-2xl space-y-4 py-8">
          <Card className="p-8 space-y-5 rounded-3xl border-gray-200 bg-white text-gray-900 shadow-lg">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <span className="text-xs font-bold uppercase tracking-wider text-[#E23744]">
                Restaurant Setup Required
              </span>
            </div>
            <h2 className="font-display text-2xl font-black text-gray-900">
              Kitchen Display & Operations
            </h2>
            <p className="text-sm text-gray-600 leading-relaxed">
              Complete your restaurant registration to access live KDS cook stations, order flow management, and thermal printer routing.
            </p>
            <Button asChild size="lg" className="bg-[#E23744] hover:bg-[#d32f2f] text-white font-bold h-12 px-8 rounded-xl shadow-md shadow-red-500/20">
              <Link to="/onboarding">Complete Restaurant Registration</Link>
            </Button>
          </Card>
        </div>
      </VendorShell>
    );
  }

  return (
    <VendorShell
      title={t("kitchen.title")}
      dataLabel={q.data?.dataLabel ?? vendor.dataLabel}
      stale={q.isError}
      restaurantName={vendor.selected?.restaurantName}
    >
      {/* View Switcher Tabs & Throttle Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-surface-2 p-2 rounded-2xl border border-line">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab("BOARD")}
            className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition ${activeTab === "BOARD"
                ? "bg-primary text-primary-foreground shadow-xs"
                : "bg-surface text-muted hover:text-foreground"
              }`}
          >
            <LayoutGrid className="size-3.5" />
            <span>5-Stage Live Board</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("KDS")}
            className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition ${activeTab === "KDS"
                ? "bg-primary text-primary-foreground shadow-xs"
                : "bg-surface text-muted hover:text-foreground"
              }`}
          >
            <Monitor className="size-3.5" />
            <span>Station Cook Tickets (KDS)</span>
          </button>
        </div>

        {/* Kitchen Throttling Quick Toggles */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[11px] font-bold text-muted uppercase tracking-wider flex items-center gap-1">
            <Flame className="size-3 text-orange-500" /> Throttling:
          </span>
          <button
            type="button"
            onClick={() => handleSetThrottle(0)}
            className={`rounded-lg px-2 py-1 text-xs font-bold transition ${throttleBuffer === 0 && !kitchenPaused
                ? "bg-[#E23744] text-white shadow-xs"
                : "bg-surface border border-line text-muted hover:text-foreground"
              }`}
          >
            Normal (+0m)
          </button>
          <button
            type="button"
            onClick={() => handleSetThrottle(10)}
            className={`rounded-lg px-2 py-1 text-xs font-bold transition ${throttleBuffer === 10 && !kitchenPaused
                ? "bg-orange-600 text-white shadow-xs"
                : "bg-surface border border-line text-muted hover:text-foreground"
              }`}
          >
            Rush (+10m)
          </button>
          <button
            type="button"
            onClick={() => handleSetThrottle(15)}
            className={`rounded-lg px-2 py-1 text-xs font-bold transition ${throttleBuffer === 15 && !kitchenPaused
                ? "bg-orange-600 text-white shadow-xs"
                : "bg-surface border border-line text-muted hover:text-foreground"
              }`}
          >
            Surge (+15m)
          </button>
          <button
            type="button"
            onClick={() => handleSetThrottle(30)}
            className={`rounded-lg px-2 py-1 text-xs font-bold transition ${throttleBuffer === 30 && !kitchenPaused
                ? "bg-rose-600 text-white shadow-xs"
                : "bg-surface border border-line text-muted hover:text-foreground"
              }`}
          >
            Peak (+30m)
          </button>
          <button
            type="button"
            onClick={handleToggleKitchenPause}
            className={`rounded-lg px-2.5 py-1 text-xs font-bold transition flex items-center gap-1 ${kitchenPaused
                ? "bg-rose-700 text-white shadow-xs animate-pulse"
                : "bg-surface border border-line text-muted hover:text-rose-500"
              }`}
          >
            {kitchenPaused ? <PlayCircle className="size-3" /> : <PauseCircle className="size-3" />}
            <span>{kitchenPaused ? "Resume Kitchen" : "Pause Kitchen"}</span>
          </button>
        </div>
      </div>

      {/* Throttle Alert Banner */}
      {(throttleBuffer > 0 || kitchenPaused) && (
        <div
          className={`rounded-xl border p-3 flex items-center justify-between gap-3 text-xs font-bold ${kitchenPaused
              ? "border-rose-500 bg-rose-500/10 text-rose-800 dark:text-rose-200"
              : "border-orange-500 bg-orange-500/10 text-orange-900 dark:text-orange-200"
            }`}
        >
          <div className="flex items-center gap-2">
            {kitchenPaused ? (
              <PauseCircle className="size-5 text-rose-600 shrink-0" />
            ) : (
              <Flame className="size-5 text-orange-600 shrink-0" />
            )}
            <div>
              <div>
                {kitchenPaused
                  ? "EMERGENCY KITCHEN PAUSE ACTIVE: New incoming orders temporarily halted to clear backlog."
                  : `KITCHEN RUSH PREP BUFFER ACTIVE (+${throttleBuffer} MINS): Prep SLA extended by ${throttleBuffer} mins to prevent premature rider arrivals.`}
              </div>
              <p className="text-[10px] font-normal opacity-90 mt-0.5">
                Riders, customers, and KDS station queues automatically calibrated to extended cooking times.
              </p>
            </div>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => handleSetThrottle(0)}
            className="text-xs shrink-0 font-bold"
          >
            Reset SLA to Normal
          </Button>
        </div>
      )}

      {/* KDS Operational Summary Bar */}
      <Card className="border-gray-200 bg-white shadow-xs p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ChefHat className="size-5 text-emerald-600 shrink-0" />
            <div>
              <div className="flex items-center gap-2">
                <h2 className="font-display text-sm font-bold uppercase tracking-wider text-gray-900">
                  Kitchen Display System (KDS)
                </h2>
                <span className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-mono font-semibold text-emerald-700">
                  {q.data ? `SYNCED ${new Date(q.data.serverTime).toLocaleTimeString()}` : "SYNCING"}
                </span>

              </div>
              <p className="text-xs text-gray-500 mt-0.5">
                Manage order preparation stages and coordinate food handover with delivery partners.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Language Selector for Test Speaker */}
            <select
              value={testVoiceLang}
              onChange={(e) => setTestVoiceLang(e.target.value as AppLanguage)}
              className="rounded-lg border border-gray-300 bg-gray-100 px-2 py-1 text-xs font-semibold text-gray-800"
              aria-label="Voice Alert Language"
            >
              {INDIAN_LANGUAGE_CATALOG.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.native} ({item.label})
                </option>
              ))}
            </select>

            <Button
              size="sm"
              variant="secondary"
              onClick={() => stopContinuousAlarm()}
              className="text-xs border-gray-300 bg-gray-100 hover:bg-gray-200 text-gray-800"
            >
              <BellOff className="mr-1.5 size-3.5 text-orange-600" />
              Silence Alarm
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                playKitchenBell();
                speakKitchenOrder("TEST-101", 45000, testVoiceLang);
                toast.info(`Voice alert played in ${testVoiceLang.toUpperCase()} (${getVoiceBcp47(testVoiceLang)})`);
              }}
              className="text-xs border-gray-300 bg-gray-100 hover:bg-gray-200 text-gray-800"
            >
              <BellRing className="mr-1.5 size-3.5 text-emerald-600" />
              Test Speaker ({testVoiceLang.toUpperCase()})
            </Button>
            <Button
              size="sm"
              variant={soundOn ? "primary" : "secondary"}
              aria-label={soundOn ? t("kitchen.soundOn") : t("kitchen.soundOff")}
              onClick={() => setSoundOn(!soundOn)}
              className="text-xs"
            >
              {soundOn ? (
                <>
                  <Volume2 className="mr-1.5 size-3.5" /> Siren ON
                </>
              ) : (
                <>
                  <VolumeX className="mr-1.5 size-3.5" /> Siren Muted
                </>
              )}
            </Button>
          </div>
        </div>

        {/* Column Stage Counts */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-2 border-t border-gray-200">
          {COLS.map((col) => {
            const count = allOrders.filter((o: any) => matchesColumn(String(o.state), col.state)).length;
            const isUrgent = col.state === "PLACED" && count > 0;
            return (
              <div
                key={col.state}
                className={`rounded-lg border px-3 py-2 flex items-center justify-between ${isUrgent
                    ? "border-orange-300 bg-orange-50 text-orange-800"
                    : "border-gray-200 bg-gray-50 text-gray-700"
                  }`}
              >
                <span className="text-xs font-medium">{col.label}</span>
                <span className="font-mono text-sm font-bold tabular">{count}</span>
              </div>
            );
          })}
        </div>

      </Card>

      {/* MAIN CONTENT BASED ON SELECTED TAB */}
      {activeTab === "BOARD" && (
        <div className="flex gap-4 overflow-x-auto pb-2 snap-x snap-mandatory lg:grid lg:grid-cols-5 lg:overflow-visible lg:pb-0">
          {COLS.map((col) => {
            const items = allOrders.filter((o: any) => matchesColumn(String(o.state), col.state));
            return (
              <section
                key={col.state}
                className="w-[min(86vw,22rem)] shrink-0 snap-start space-y-2 lg:w-auto lg:min-w-0"
              >
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold tracking-wide">{t(col.key)}</h2>
                  <span className="tabular text-sm text-gray-500">{items.length}</span>
                </div>
                {items.length === 0 ? (
                  <Card className="text-sm text-gray-500">{t("kitchen.empty")}</Card>
                ) : (
                  items.map((o: any) => (
                    <OrderCard
                      key={o.id}
                      large
                      order={o as unknown as OrderView}
                      restaurantId={vendor.restaurantId}
                      dataLabel={q.data?.dataLabel}
                      prepThrottleBuffer={throttleBuffer}
                      onChanged={() => void qc.invalidateQueries({ queryKey: ["orders"] })}
                    />
                  ))
                )}
              </section>
            );
          })}
        </div>
      )}

      {activeTab === "KDS" && (
        <div className="pt-2">
          <KitchenDisplayStation orders={q.data?.orders ?? []} prepThrottleBuffer={throttleBuffer} onBumpOrder={handleBumpKdsOrder} />
        </div>
      )}

    </VendorShell>
  );
}
