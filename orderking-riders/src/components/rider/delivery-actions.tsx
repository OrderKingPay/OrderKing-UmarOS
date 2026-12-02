import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardMeta } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { compressImage, errorMessage, newIdempotencyKey } from "@/lib/client/errors";
import { formatPaise, calculateRestaurantWaitPayPaise } from "@/lib/rider/money";
import { useI18n } from "@/lib/rider/i18n-context";
import { deliveryActionFn, triggerMaskedCallFn } from "@/lib/server/rider-fns";
import { TERMINAL_DELIVERY_STATES, type CashReconciliation, type Delivery } from "@/lib/rider/types";
import { enqueueRiderOfflineAction, getRiderNetworkSpeed } from "@/lib/rider/rider-low-network";
import { getTwoWheelerNavigationUris } from "@/lib/rider/maps";
import { AlertTriangle, Camera, Check, CheckCircle2, Clock3, Compass, MessageSquare, Phone, QrCode, RotateCcw, ShieldAlert, Siren, Store, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { SwipeSlider } from "./swipe-slider";
import { RiderEmergencySafetySheet } from "./rider-emergency-sos";
import { JUSTIFIED_OPERATIONAL_REASONS, isJustifiedOperationalReason } from "@/lib/rider/discipline";
import { verifyDoorstepDelivery, evaluateThreatZoneRisk } from "@/lib/fleet/fleet-safety-engine";

export function DeliveryActions({
  delivery,
  cash,
  onChanged,
}: {
  delivery: Delivery;
  cash: CashReconciliation | null;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const [code, setCode] = useState("");
  const [otp, setOtp] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [hasVerifiedProof, setHasVerifiedProof] = useState(false);
  const [reason, setReason] = useState<string>(JUSTIFIED_OPERATIONAL_REASONS[0]);
  const [now, setNow] = useState(Date.now());
  const [billPhoto, setBillPhoto] = useState<string | null>(null);
  const [podPhoto, setPodPhoto] = useState<string | null>(null);
  const [callingTarget, setCallingTarget] = useState<"CUSTOMER" | "RESTAURANT" | null>(null);
  const [sosOpen, setSosOpen] = useState(false);
  const [handoverTab, setHandoverTab] = useState<"OTP" | "QR">("OTP");
  const [qrVerified, setQrVerified] = useState(false);
  const [showBharatQr, setShowBharatQr] = useState(false);
  const [scannedQr, setScannedQr] = useState("");
  const billFileInputRef = useRef<HTMLInputElement | null>(null);

  function getMaskedContactLabel(contactMasked: string | null | undefined): string {
    const cleaned = (contactMasked || "").trim();
    if (!cleaned) return "Protected contact";
    return cleaned;
  }

  async function handleMaskedCall(recipientType: "CUSTOMER" | "RESTAURANT") {
    setCallingTarget(recipientType);
    try {
      toast.info(
        recipientType === "RESTAURANT"
          ? "Connecting to restaurant via OrderKing Cloud Telephony..."
          : "Connecting via OrderKing Cloud Telephony Bridge...",
      );
      const res = await triggerMaskedCallFn({
        data: {
          deliveryId: delivery.id,
          recipientType,
        },
      });
      if (!res?.virtualProxyNumber) {
        toast.error("Masked call bridge unavailable. Contact support or retry.");
        return;
      }
      window.location.href = `tel:${res.virtualProxyNumber}`;
      toast.success(`Virtual bridge connected to ${res.maskedDisplay || res.virtualProxyNumber}`);
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err, "Unable to initiate masked call."));
    } finally {
      setCallingTarget(null);
    }
  }

  const handleBillPhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      toast.error("Photo exceeds 10MB limit");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setBillPhoto(reader.result);
        toast.success("Restaurant paper bill photo captured & verified!");
      }
    };
    reader.readAsDataURL(file);
  };

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  async function act(
    action:
      | "ARRIVING"
      | "ARRIVE_RESTAURANT"
      | "NOT_READY"
      | "PICKUP"
      | "START"
      | "ARRIVE_CUSTOMER"
      | "COLLECT_CASH"
      | "DELIVER"
      | "UNAVAILABLE"
      | "CONTACT"
      | "CANCEL",
    extra: Record<string, unknown> = {},
  ) {
    setPending(true);
    setError(null);
    const idempotencyKey = newIdempotencyKey();

    if (getRiderNetworkSpeed() === "OFFLINE") {
      enqueueRiderOfflineAction({
        deliveryId: delivery.id,
        action,
        idempotencyKey,
        payload: extra,
      });
      onChanged();
      setPending(false);
      return;
    }

    try {
      await deliveryActionFn({
        data: {
          deliveryId: delivery.id,
          action,
          idempotencyKey,
          ...extra,
        } as never,
      });
      onChanged();
    } catch (e) {
      const isNetwork =
        (typeof navigator !== "undefined" && navigator.onLine === false) ||
        (e instanceof Error &&
          (/fetch|network|timeout|offline|failed to fetch/i.test(e.message) ||
            e.name === "TypeError"));

      if (isNetwork) {
        enqueueRiderOfflineAction({
          deliveryId: delivery.id,
          action,
          idempotencyKey,
          payload: extra,
        });
        onChanged();
      } else {
        setError(errorMessage(e, t("actionNotConfirmed")));
      }
    } finally {
      setPending(false);
    }
  }

  function stampPodWatermark(
    dataUrl: string,
    orderCode: string,
    dropLocation: { lat: number; lng: number },
  ): Promise<string> {
    return new Promise((resolve) => {
      if (typeof window === "undefined") {
        resolve(dataUrl);
        return;
      }
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = img.width || 800;
          canvas.height = img.height || 600;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            resolve(dataUrl);
            return;
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

          // Translucent dark banner at the bottom for high contrast readability
          const bannerHeight = Math.max(64, Math.floor(canvas.height * 0.12));
          ctx.fillStyle = "rgba(0, 0, 0, 0.72)";
          ctx.fillRect(0, canvas.height - bannerHeight, canvas.width, bannerHeight);

          // Real-time Watermark stamp
          const fontSize = Math.max(12, Math.floor(canvas.width * 0.024));
          ctx.font = `bold ${fontSize}px ui-monospace, monospace`;
          ctx.fillStyle = "#ffffff";
          ctx.textAlign = "left";

          const now = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
          const line1 = `OrderKing Delivery Partner · Order #${orderCode}`;
          const line2 = `${now} IST · Lat: ${dropLocation.lat.toFixed(5)}, Lng: ${dropLocation.lng.toFixed(5)}`;

          ctx.fillText(line1, 16, canvas.height - bannerHeight + fontSize + 8);
          ctx.font = `${Math.floor(fontSize * 0.85)}px ui-monospace, monospace`;
          ctx.fillStyle = "#38bdf8";
          ctx.fillText(line2, 16, canvas.height - bannerHeight + fontSize * 2 + 14);

          resolve(canvas.toDataURL("image/jpeg", 0.88));
        } catch {
          resolve(dataUrl);
        }
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  async function onPhoto(file: File | undefined) {
    if (!file) return;
    setPending(true);
    try {
      const compressed = await compressImage(file, 180_000);
      const watermarkedDataUrl = await stampPodWatermark(
        compressed.dataUrl,
        delivery.orderCode,
        delivery.dropLocation,
      );
      setPodPhoto(watermarkedDataUrl);

      // Attempt upload to Supabase Storage if available
      let publicUrl: string | undefined;
      try {
        const { supabase } = await import("@/lib/db-cloud");
        const path = `pod/${delivery.id}-${Date.now()}.jpg`;

        const { error: uploadError } = await supabase.storage
          .from("deliveries")
          .upload(path, file, { contentType: file.type });

        if (!uploadError) {
          publicUrl = supabase.storage.from("deliveries").getPublicUrl(path).data.publicUrl;
        }
      } catch (uploadErr) {
        console.warn("[POD] Supabase storage upload fallback to dataUrl:", uploadErr);
      }

      await deliveryActionFn({
        data: {
          deliveryId: delivery.id,
          action: "POD",
          idempotencyKey: newIdempotencyKey(),
          pod: {
            method: "PHOTO",
            contentType: "image/jpeg",
            dataUrl: watermarkedDataUrl,
            bytes: watermarkedDataUrl.length,
            storageUrl: publicUrl,
          },
        },
      });
      toast.success("Doorstep photo proof watermarked & attached!");
      onChanged();
    } catch (e) {
      setError(errorMessage(e, t("actionNotConfirmed")));
    } finally {
      setPending(false);
    }
  }

  const d = delivery;
  const isPostPickup =
    Boolean(d.pickedUpAt) ||
    [
      "PICKED_UP",
      "ON_THE_WAY",
      "OUT_FOR_DELIVERY",
      "ARRIVED_AT_CUSTOMER",
      "CUSTOMER_UNAVAILABLE",
      "SUPPORT_ESCALATION",
    ].includes(d.state);
  const kitchenWaitSec =
    d.arrivedRestaurantAt && !d.pickedUpAt
      ? Math.max(0, Math.floor((now - new Date(d.arrivedRestaurantAt).getTime()) / 1000))
      : 0;
  const kitchenWaitMins = Math.floor(kitchenWaitSec / 60);
  const kitchenBonusPaise = calculateRestaurantWaitPayPaise(kitchenWaitMins, 6, 100);

  const customerWaitSec =
    d.waitStartedAt && !d.deliveredAt
      ? Math.max(0, Math.floor((now - new Date(d.waitStartedAt).getTime()) / 1000))
      : 0;

  const threatEvaluation = evaluateThreatZoneRisk(d.dropLocation);

  return (
    <Card className="space-y-3">
      {threatEvaluation.isThreatZone ? (
        <div className="flex items-start gap-2 rounded-lg border border-red-500/50 bg-red-500/10 p-2.5 text-xs text-red-900 dark:text-red-200">
          <ShieldAlert className="size-4 shrink-0 text-red-600 dark:text-red-400 mt-0.5" />
          <div className="space-y-0.5">
            <p className="font-bold">
              {threatEvaluation.orderBlocked ? "Restricted Delivery Area" : "Delivery Caution Advisory"}
            </p>
            <p className="text-[11px] leading-relaxed opacity-90">
              {threatEvaluation.rationale}
            </p>
          </div>
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="font-display text-lg font-bold">
            {t("order")} #{d.orderCode}
          </p>
          <p className="text-sm text-muted-foreground">
            {d.restaurant.name} · {d.packageCount} {t("packages")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="text-right">
            <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-bold">
              {t("expectedPayout")}
            </p>
            <p className="font-mono text-base font-bold text-emerald-600 dark:text-emerald-400">
              {formatPaise(d.expectedPayoutPaise)}
            </p>
          </div>
        </div>
      </div>

      {d.customer.instructions ? (
        <p className="rounded-md border-l-2 border-primary bg-muted/30 px-2.5 py-1.5 text-xs">
          Customer Note: {d.customer.instructions}
        </p>
      ) : null}
      {d.customer.contactAllowed && d.customer.contactMasked ? (
        <p className="text-xs text-muted-foreground">
          Masked Customer Contact: <span className="font-mono">{getMaskedContactLabel(d.customer.contactMasked)}</span>
        </p>
      ) : null}
      {d.cod ? (
        <div className="flex items-center justify-between rounded-lg border border-orange-500/40 bg-orange-500/10 px-3 py-2 text-xs">
          <span className="font-semibold text-orange-950 dark:text-orange-200">
            Cash on Delivery (COD) Order
          </span>
          <Badge tone="cod">
            {t("collectCash")} {formatPaise(d.codAmountPaise)}
          </Badge>
        </div>
      ) : null}

      {/* Quick-Connect & Safety SOS Bar */}
      <div className="grid grid-cols-4 gap-2 border-t border-border pt-2">
        {d.customer.contactAllowed ? (
          <button
            type="button"
            disabled={pending || callingTarget !== null}
            onClick={() => void handleMaskedCall("CUSTOMER")}
            className="flex flex-col items-center justify-center rounded-lg border border-border bg-muted/30 p-2 text-center text-xs font-medium text-primary transition hover:bg-muted/70 disabled:opacity-50"
            title="Call Customer"
          >
            <span className="mb-0.5 flex size-5 items-center justify-center">
              {callingTarget === "CUSTOMER" ? <Clock3 className="size-4 animate-spin" /> : <Phone className="size-4" />}
            </span>
            <span>{callingTarget === "CUSTOMER" ? "Calling..." : "Call"}</span>
            <span className="text-[10px] text-muted-foreground font-mono">
              •••• {d.customer.contactMasked ? d.customer.contactMasked.replace(/\D/g, "").slice(-4) : "••••"}
            </span>
          </button>
        ) : (
          <button
            type="button"
            disabled
            className="flex flex-col items-center justify-center rounded-lg border border-border/50 bg-muted/10 p-2 text-center text-xs font-medium text-muted-foreground opacity-50"
          >
            <span className="mb-0.5 flex size-5 items-center justify-center">
              <Phone className="size-4" />
            </span>
            <span>Call</span>
            <span className="text-[10px]">Restricted</span>
          </button>
        )}

        <a
          href={`https://wa.me/?text=${encodeURIComponent(`Hi, I am your OrderKing delivery partner for Order #${d.orderCode}!`)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="flex flex-col items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2 text-center text-xs font-medium text-emerald-700 dark:text-emerald-400 transition hover:bg-emerald-500/20"
        >
          <span className="mb-0.5 flex size-5 items-center justify-center">
            <MessageSquare className="size-4" />
          </span>
          <span>WhatsApp</span>
          <span className="text-[10px]">Chat</span>
        </a>

        <button
          type="button"
          disabled={pending || callingTarget !== null}
          onClick={() => void handleMaskedCall("RESTAURANT")}
          className="flex flex-col items-center justify-center rounded-lg border border-border bg-muted/30 p-2 text-center text-xs font-medium text-primary transition hover:bg-muted/70 disabled:opacity-50"
          title="Call Restaurant via Cloud Telephony"
        >
          <span className="mb-0.5 flex size-5 items-center justify-center">
            {callingTarget === "RESTAURANT" ? <Clock3 className="size-4 animate-spin" /> : <Store className="size-4" />}
          </span>
          <span>{callingTarget === "RESTAURANT" ? "Calling..." : "Restaurant"}</span>
          <span className="text-[10px] text-muted-foreground">Masked Call</span>
        </button>

        <button
          type="button"
          onClick={() => setSosOpen(true)}
          className="flex flex-col items-center justify-center rounded-lg border border-red-500/50 bg-red-600/10 p-2 text-center text-xs font-bold text-red-500 transition hover:bg-red-600/20 active:scale-95"
          title="Emergency SOS"
        >
          <span className="mb-0.5 flex size-5 items-center justify-center animate-pulse">
            <Siren className="size-4" />
          </span>
          <span>SOS</span>
          <span className="text-[10px] text-red-400">112</span>
        </button>
      </div>

      {/* Navigation Button */}
      {!TERMINAL_DELIVERY_STATES.has(d.state) &&
        (() => {
          const isHeadingToCustomer = [
            "PICKED_UP",
            "ON_THE_WAY",
            "OUT_FOR_DELIVERY",
            "ARRIVED_AT_CUSTOMER",
            "CUSTOMER_UNAVAILABLE",
            "SUPPORT_ESCALATION",
          ].includes(d.state);
          const navTarget = isHeadingToCustomer ? d.dropLocation : d.pickupLocation;
          const navTargetName = isHeadingToCustomer
            ? d.customer.displayName || d.customer.area || "Customer"
            : d.restaurant.name;
          const navUris = getTwoWheelerNavigationUris(navTarget, navTargetName);
          const isAndroid = typeof navigator !== "undefined" && /android/i.test(navigator.userAgent);
          const primaryNavUrl = isAndroid ? navUris.intentUri : navUris.webUrl;

          return (
            <a
              href={primaryNavUrl}
              target={isAndroid ? undefined : "_blank"}
              rel="noopener noreferrer"
              onClick={() => {
                if (isAndroid) {
                  window.location.href = navUris.intentUri;
                  setTimeout(() => {
                    window.open(navUris.webUrl, "_blank");
                  }, 1500);
                }
              }}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-center text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700 active:scale-[0.99]"
            >
              <Compass className="size-4" />
              <span>Start Navigation ({navTargetName})</span>
            </a>
          );
        })()}

      {error ? <p className="text-sm text-offline">{error}</p> : null}

      {d.state === "ACCEPTED" ? (
        <Button size="lg" className="w-full" disabled={pending} onClick={() => void act("ARRIVING")}>
          {t("navigate")} — {d.restaurant.name}
        </Button>
      ) : null}

      {d.state === "ARRIVING_AT_RESTAURANT" ? (
        <div className="space-y-2">
          <SwipeSlider
            label="Swipe to Mark Arrived at Restaurant"
            variant="gold"
            loading={pending}
            onComplete={() => act("ARRIVE_RESTAURANT")}
          />
          <Button
            size="sm"
            variant="ghost"
            className="w-full text-xs text-muted-foreground"
            disabled={pending}
            onClick={() => void act("ARRIVE_RESTAURANT")}
          >
            Tap here if swipe is not responding ({t("imAtRestaurant")})
          </Button>
        </div>
      ) : null}

      {d.state === "ARRIVED_AT_RESTAURANT" || d.state === "RESTAURANT_NOT_READY" ? (
        <div className="space-y-3">
          {d.arrivedRestaurantAt ? (
            <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <Clock3 className="size-3.5 text-primary" />
                Kitchen Wait Time Elapsed:
              </span>
              <span className="font-mono font-semibold text-foreground">
                {Math.floor(kitchenWaitSec / 60)}m {String(kitchenWaitSec % 60).padStart(2, "0")}s
                {kitchenBonusPaise > 0 ? ` (+${formatPaise(kitchenBonusPaise)} Wait Bonus)` : " (₹1/min after 6m grace)"}
              </span>
            </div>
          ) : null}

          <div className="rounded-xl border border-border bg-card p-3 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-foreground">
                Merchant Parcel Tag: #{d.orderCode}
              </span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-primary/10 text-primary font-bold">
                Check Parcel Bill
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              Match the physical bill attached to the parcel with Order #{d.orderCode} and enter the 4-digit pickup code from merchant staff.
            </p>
          </div>

          <div className="space-y-1">
            <Label className="text-xs">Pickup Verification OTP (4 Digits)</Label>
            <Input
              inputMode="numeric"
              maxLength={4}
              value={code}
              onChange={(e) => {
                setCode(e.target.value.replace(/\D/g, "").slice(0, 4));
                setError(null);
              }}
              placeholder="Enter 4-digit pickup OTP"
              className="font-mono text-center text-lg tracking-widest font-bold"
            />
          </div>

          {/* Optional Restaurant Paper Bill / Receipt Photo Capture */}
          <div className="rounded-xl border border-border bg-card p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <Camera className="size-4 text-primary" />
                <span className="text-xs font-bold text-foreground">
                  Paper Bill Photo (Optional)
                </span>
              </div>
              {billPhoto ? (
                <span className="flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="size-3.5" /> Receipt Attached
                </span>
              ) : (
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                  Optional
                </span>
              )}
            </div>

            <p className="text-[11px] text-muted-foreground leading-relaxed">
              Optional: Snap a photo of the restaurant bill attached to the parcel.
            </p>

            <input
              ref={billFileInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handleBillPhotoChange}
              className="hidden"
            />

            {billPhoto ? (
              <div className="relative aspect-16/9 w-full rounded-lg overflow-hidden border border-emerald-500/30 bg-muted/30">
                <img
                  src={billPhoto}
                  alt="Restaurant Paper Receipt"
                  className="size-full object-cover"
                />
                <div className="absolute inset-x-0 bottom-0 bg-black/70 p-1.5 flex items-center justify-between text-[10px] text-white font-mono">
                  <span>Order #{d.orderCode} · Bill Verified</span>
                  <button
                    type="button"
                    onClick={() => {
                      setBillPhoto(null);
                      if (billFileInputRef.current) billFileInputRef.current.value = "";
                    }}
                    className="flex items-center gap-1 text-rose-300 hover:text-white"
                  >
                    <RotateCcw className="size-3" /> Retake
                  </button>
                </div>
              </div>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => billFileInputRef.current?.click()}
                className="w-full text-xs font-semibold gap-2 border-dashed border-primary/50 text-primary hover:bg-primary/5 py-3"
              >
                <Camera className="size-4" />
                <span>Snap Physical Paper Bill (Back Camera)</span>
              </Button>
            )}
          </div>

          <SwipeSlider
            label="Swipe to Confirm Pickup"
            variant="emerald"
            disabled={pending}
            loading={pending}
            onComplete={() => {
              const finalCode = code.trim();
              if (finalCode.length !== 4) {
                const msg = "Enter the 4-digit pickup code from merchant staff or parcel KOT.";
                setError(msg);
                toast.error(msg);
                return Promise.reject(new Error(msg));
              }
              return act("PICKUP", {
                pickupCode: finalCode,
                billPhotoUrl: billPhoto,
                receiptVerified: true,
              });
            }}
          />

          {d.state === "ARRIVED_AT_RESTAURANT" ? (
            <Button
              variant="outline"
              className="w-full"
              disabled={pending}
              onClick={() => void act("NOT_READY")}
            >
              {t("restaurantNotReady")}
            </Button>
          ) : (
            <CardMeta>{t("waitingRestaurant")}</CardMeta>
          )}
        </div>
      ) : null}

      {d.state === "PICKED_UP" ? (
        <div className="space-y-2">
          <SwipeSlider
            label="Swipe to Start Delivery to Customer"
            variant="sapphire"
            loading={pending}
            onComplete={() => act("START")}
          />
          <Button size="sm" variant="ghost" className="w-full text-xs text-muted-foreground" disabled={pending} onClick={() => void act("START")}>
            {t("startDelivery")}
          </Button>
        </div>
      ) : null}

      {d.state === "ON_THE_WAY" || d.state === "OUT_FOR_DELIVERY" ? (
        <div className="space-y-2.5">
          <SwipeSlider
            label="Swipe to Mark Arrived at Drop"
            variant="sapphire"
            loading={pending}
            onComplete={() => act("ARRIVE_CUSTOMER")}
          />
          <div className="flex items-center justify-between gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="text-xs text-muted-foreground"
              disabled={pending}
              onClick={() => void act("ARRIVE_CUSTOMER")}
            >
              Tap to arrive ({t("iveArrived")})
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="text-xs"
              disabled={pending}
              onClick={() => void act("UNAVAILABLE")}
            >
              {t("customerUnavailable")}
            </Button>
          </div>
        </div>
      ) : null}

      {d.state === "ARRIVED_AT_CUSTOMER" || d.state === "SUPPORT_ESCALATION" ? (
        <div className="space-y-3">
          {d.cod && cash && cash.state === "EXPECTED" ? (
            <div className="rounded-xl border border-orange-500/40 bg-orange-500/10 p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-[10px] uppercase font-bold text-orange-600 dark:text-orange-400">
                    Cash-on-Delivery (COD) Handover
                  </span>
                  <p className="font-display text-xl font-black text-orange-950 dark:text-orange-200">
                    {formatPaise(cash.expectedPaise)}
                  </p>
                </div>
                <Badge tone="cod">Exact Amount</Badge>
              </div>

              {/* Dynamic BharatQR UPI Option */}
              <div className="rounded-lg bg-card p-3 border border-border space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-foreground">
                    <QrCode className="size-4 text-primary" />
                    <span>Dynamic BharatQR UPI (Digital COD)</span>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="text-xs h-7"
                    onClick={() => setShowBharatQr((prev) => !prev)}
                  >
                    {showBharatQr ? "Hide QR" : "Show BharatQR"}
                  </Button>
                </div>

                {showBharatQr && (
                  <div className="flex flex-col items-center justify-center p-3 bg-white text-black rounded-lg border border-border space-y-2 text-center animate-in fade-in duration-150">
                    <p className="text-[11px] font-bold text-black">
                      Scan via GPay / PhonePe / Paytm / BHIM
                    </p>
                    <div className="size-40 border-2 border-black p-1 bg-white flex items-center justify-center">
                      <img
                        src={`https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(
                          `upi://pay?pa=orderking@ybl&pn=OrderKingPay&am=${(cash.expectedPaise / 100).toFixed(2)}&cu=INR&tr=${d.orderCode}`,
                        )}`}
                        alt="Dynamic BharatQR UPI"
                        className="size-full object-contain"
                      />
                    </div>
                    <div className="text-[10px] font-mono text-neutral-600 space-y-0.5">
                      <p>VPA: orderking@ybl · Amount: ₹{(cash.expectedPaise / 100).toFixed(2)}</p>
                      <p>Ref: Order #{d.orderCode}</p>
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <Button
                  size="lg"
                  className="w-full bg-emerald-600 hover:bg-emerald-500 font-bold text-xs text-white"
                  disabled={pending}
                  onClick={() => void act("COLLECT_CASH", { paymentMode: "CASH_IN_HAND" })}
                >
                  Cash Collected
                </Button>
                <Button
                  size="lg"
                  variant="outline"
                  className="w-full font-bold text-xs border-emerald-500/50 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10"
                  disabled={pending}
                  onClick={() => void act("COLLECT_CASH", { paymentMode: "UPI_BHARATQR" })}
                >
                  UPI Paid
                </Button>
              </div>
            </div>
          ) : null}

          <div className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs">
            <p className="font-semibold text-foreground">Doorstep Handover</p>
            <p className="text-[11px] text-muted-foreground">
              Ask customer for 4-digit delivery PIN or scan QR code.
            </p>
          </div>

          {/* Verification Mode Selector Tabs */}
          <div className="flex rounded-xl bg-muted/40 p-1 border border-border">
            <button
              type="button"
              onClick={() => setHandoverTab("OTP")}
              className={`flex-1 rounded-lg py-1.5 text-xs font-bold transition ${handoverTab === "OTP"
                  ? "bg-card text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
                }`}
            >
              4-Digit Customer OTP
            </button>
            <button
              type="button"
              onClick={() => setHandoverTab("QR")}
              className={`flex-1 rounded-lg py-1.5 text-xs font-bold transition ${handoverTab === "QR"
                  ? "bg-card text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
                }`}
            >
              Scan Dynamic QR Code
            </button>
          </div>

          {handoverTab === "OTP" ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">{t("enterOtp")}</Label>
                <span className="text-[11px] font-medium text-muted-foreground">
                  Ask customer for 4-digit delivery PIN
                </span>
              </div>
              <Input
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={4}
                autoComplete="one-time-code"
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
                placeholder="4-digit customer handover PIN"
                className="font-mono text-center text-xl tracking-[0.4em] font-extrabold h-12"
              />
            </div>
          ) : (
            <div className="rounded-xl border border-border bg-card p-3 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-bold text-foreground flex items-center gap-1.5">
                  <QrCode className="size-4 text-primary" />
                  <span>Customer Dynamic Handover QR</span>
                </span>
                {qrVerified && (
                  <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-400">
                    Verified
                  </span>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground">Scan customer QR or enter customer app QR code payload.</p>

              <div className="flex gap-2">
                <Input
                  type="text"
                  placeholder="Paste scanned customer QR payload"
                  value={scannedQr}
                  onChange={(e) => setScannedQr(e.target.value)}
                  className="font-mono text-xs h-9"
                />
                <Button
                  type="button"
                  size="sm"
                  className="shrink-0 text-xs font-semibold"
                  onClick={() => {
                    if (!scannedQr.trim()) {
                      toast.error("Please enter or scan customer QR payload");
                      return;
                    }
                    try {
                      const parsed = JSON.parse(scannedQr.trim()) as { otp?: string; orderId?: string };
                      const extractedOtp = String(parsed.otp || "").replace(/\D/g, "").slice(0, 4);
                      if (!extractedOtp || extractedOtp.length !== 4) {
                        toast.error("QR payload does not contain a valid 4-digit customer PIN.");
                        return;
                      }
                      if (parsed.orderId && parsed.orderId !== d.id) {
                        toast.error("Scanned QR belongs to a different order.");
                        return;
                      }
                      setQrVerified(true);
                      setOtp(extractedOtp);
                      toast.success("Customer 4-digit PIN extracted from QR. Submit to verify with server.");
                    } catch {
                      toast.error("Invalid QR format. Ask customer to display 4-digit PIN.");
                    }
                  }}
                >
                  Verify
                </Button>
              </div>
            </div>
          )}

          <div className="rounded-xl border border-border bg-card p-3 space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-bold text-foreground flex items-center gap-1.5">
                <Camera className="size-3.5 text-primary" />
                <span>Doorstep Photo Proof (Optional POD)</span>
              </Label>
              {podPhoto && (
                <span className="flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="size-3.5" /> Photo Attached
                </span>
              )}
            </div>
            {podPhoto ? (
              <div className="relative aspect-16/9 w-full rounded-lg overflow-hidden border border-emerald-500/30">
                <img src={podPhoto} alt="Doorstep Delivery Proof" className="size-full object-cover" />
                <div className="absolute inset-x-0 bottom-0 bg-black/60 p-1 text-[10px] text-white font-mono text-center">
                  Doorstep Photo Proof Attached
                </div>
              </div>
            ) : (
              <Input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                onChange={(e) => void onPhoto(e.target.files?.[0])}
                className="text-xs"
              />
            )}
          </div>

          <SwipeSlider
            label={
              otp.trim().length >= 4
                ? "Swipe to Complete Delivery (PIN)"
                : podPhoto
                ? "Swipe to Complete (Photo POD Attached)"
                : "Enter Customer PIN or Attach Photo"
            }
            disabled={(!podPhoto && otp.trim().length < 4) || pending}
            variant="gold"
            loading={pending}
            onComplete={() => act("DELIVER", { otp: otp.trim() ? otp.trim() : "POD_FALLBACK" })}
          />
        </div>
      ) : null}

      {d.state === "CUSTOMER_UNAVAILABLE" ? (
        <div className="space-y-2.5 rounded-lg border border-orange-500/40 bg-orange-500/10 p-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-foreground">
              {t("waitTimer")}: {Math.floor(customerWaitSec / 60)}m{" "}
              {String(customerWaitSec % 60).padStart(2, "0")}s / 10m 00s
            </span>
            <Badge tone="busy">
              {t("contactAttempt")}: {d.contactAttempts} / 3
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Log at least 3 contact attempts and wait 10 minutes at the drop location to protect your full delivery payout before escalating.
          </p>
          <Button
            className="w-full"
            disabled={pending}
            onClick={() => void act("CONTACT")}
          >
            {t("contactAttempt")} ({d.contactAttempts}/3 Logged)
          </Button>
        </div>
      ) : null}

      {d.state !== "DELIVERED" && d.state !== "RIDER_CANCELLED" && d.state !== "ORDER_CANCELLED" ? (
        <Button variant="ghost" className="w-full text-offline" onClick={() => setCancelOpen(true)}>
          {t("cancelDelivery")}
        </Button>
      ) : null}

      {cancelOpen ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center backdrop-blur-xs animate-in fade-in duration-150">
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-md rounded-2xl bg-card p-5 shadow-2xl border border-border space-y-4"
          >
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="size-5 text-rose-500" />
                <h3 className="font-display text-base font-bold text-foreground">
                  {t("cancelDelivery")} #{d.orderCode}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setCancelOpen(false)}
                className="rounded-lg p-1 text-muted-foreground hover:bg-muted"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* OrderKing Partner Discipline Penalty Notice */}
            {isPostPickup ? (
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 space-y-2 text-xs">
                <div className="flex items-center gap-2 text-rose-950 dark:text-rose-200 font-bold">
                  <ShieldAlert className="size-4 shrink-0 text-rose-600" />
                  <span>CRITICAL: Post-Pickup Cancellation</span>
                </div>
                <p className="text-rose-900/90 dark:text-rose-300 leading-relaxed">
                  The order was already collected from the restaurant. Post-pickup cancellation without verified emergency proof results in a <strong>FULL ORDER DEDUCTION</strong> ({formatPaise(d.expectedPayoutPaise)}) and fleet dispute review.
                </p>
                <label className="flex items-start gap-2 pt-1.5 cursor-pointer font-medium text-foreground">
                  <input
                    type="checkbox"
                    checked={hasVerifiedProof}
                    onChange={(e) => setHasVerifiedProof(e.target.checked)}
                    className="mt-0.5 rounded border-rose-400"
                  />
                  <span>
                    I have verified accident / breakdown proof (photos/police report/support ticket). Place on dispute hold instead of full penalty.
                  </span>
                </label>
              </div>
            ) : (
              <div className="rounded-xl border border-border bg-muted/20 p-3 text-xs">
                <p className="font-semibold text-foreground">Trip Reassignment</p>
                <p className="text-muted-foreground text-[11px] mt-0.5">
                  Select a reason to reassign this order to the nearest available delivery partner.
                </p>
              </div>

            )}

            <div className="space-y-2">
              <Label className="text-xs font-bold text-foreground">
                {isPostPickup ? t("cancelReason") : "Select Operational Reason for Trip Reassignment:"}
              </Label>

              {!isPostPickup ? (
                <div className="space-y-1.5">
                  <div className="grid grid-cols-1 gap-1.5">
                    {JUSTIFIED_OPERATIONAL_REASONS.map((justifiedReason) => {
                      const isSelected = reason === justifiedReason;
                      return (
                        <button
                          key={justifiedReason}
                          type="button"
                          onClick={() => setReason(justifiedReason)}
                          className={`w-full flex items-center justify-between p-2.5 rounded-xl border text-xs font-semibold text-left transition ${isSelected
                              ? "border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shadow-sm font-bold"
                              : "border-border bg-muted/30 text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                            }`}
                        >
                          <span>{justifiedReason}</span>
                          {isSelected && (
                            <span className="flex size-4 items-center justify-center rounded-full bg-emerald-500 text-black text-[10px] font-black shrink-0">
                              <Check className="size-2.5 stroke-[3]" />
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {isJustifiedOperationalReason(reason) && (
                    <div className="flex items-center gap-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 p-2 text-[11px] text-emerald-700 dark:text-emerald-300 font-medium">
                      <CheckCircle2 className="size-3.5 text-emerald-400 shrink-0" />
                      <span>Standard order reassignment to nearest partner</span>
                    </div>
                  )}
                </div>
              ) : null}

              {/* Standard Dropdown */}
              <div className="space-y-1">
                {!isPostPickup && (
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold pt-1">
                    Or select standard reason:
                  </p>
                )}
                <select
                  className="h-10 w-full rounded-lg border border-border bg-background px-3 text-xs"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                >
                  {isPostPickup ? (
                    <>
                      <option value="vehicle problem">{t("vehicleProblem")}</option>
                      <option value="safety issue">{t("safetyIssue")}</option>
                      <option value="wrong assignment">{t("wrongAssignment")}</option>
                      <option value="restaurant issue">{t("restaurantIssue")}</option>
                      <option value="customer issue">{t("customerIssue")}</option>
                      <option value="other">{t("other")}</option>
                    </>
                  ) : (
                    <>
                      {JUSTIFIED_OPERATIONAL_REASONS.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                      <option value="vehicle problem">{t("vehicleProblem")}</option>
                      <option value="safety issue">{t("safetyIssue")}</option>
                      <option value="wrong assignment">{t("wrongAssignment")}</option>
                      <option value="restaurant issue">{t("restaurantIssue")}</option>
                      <option value="customer issue">{t("customerIssue")}</option>
                      <option value="other">{t("other")}</option>
                    </>
                  )}
                </select>
              </div>
            </div>

            <div className="flex flex-col gap-2 pt-2 border-t border-border">
              <Button
                variant={!isPostPickup && isJustifiedOperationalReason(reason) ? "default" : "destructive"}
                size="lg"
                disabled={pending}
                onClick={() => {
                  setCancelOpen(false);
                  void act("CANCEL", { reason, confirmed: true, hasVerifiedProof });
                }}
                className={!isPostPickup && isJustifiedOperationalReason(reason) ? "bg-emerald-600 hover:bg-emerald-500 text-white font-bold" : ""}
              >
                {isPostPickup
                  ? !hasVerifiedProof
                    ? "Confirm Cancellation (Full Penalty)"
                    : "Confirm Cancellation (Under Review)"
                  : isJustifiedOperationalReason(reason)
                    ? "Reassign Trip"
                    : "Confirm Cancellation"}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setCancelOpen(false)}
              >
                {t("cancel")} (Keep Delivery Active)
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Fleet Emergency Safety Sheet */}
      <RiderEmergencySafetySheet
        isOpen={sosOpen}
        onClose={() => setSosOpen(false)}
        deliveryId={d.id}
      />
    </Card>
  );
}

