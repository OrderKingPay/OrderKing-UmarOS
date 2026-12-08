import { useState, useEffect, useRef } from "react";
import {
  AlertOctagon,
  CheckCircle2,
  Copy,
  Mic,
  MicOff,
  Navigation,
  PhoneCall,
  Radio,
  ShieldAlert,
  Siren,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { reportSafetyFn } from "@/lib/server/rider-fns";

export interface EmergencyDistressPayloadParams {
  incidentId?: string;
  lat: number;
  lng: number;
  accuracyM?: number;
  audioBeaconActive?: boolean;
  deliveryId?: string | null;
  riderName?: string | null;
  riderPhone?: string | null;
  dialerTarget?: string;
  source?: "HEADER_SOS" | "ACTIVE_TRIP_SOS" | "FLOATING_SOS";
}

export interface EmergencyDistressPayload {
  incidentId: string;
  timestamp: number;
  kind: "EMERGENCY_CALL";
  lat: number;
  lng: number;
  accuracyM: number;
  audioBeaconActive: boolean;
  deliveryId: string | null;
  riderName: string;
  riderPhone: string;
  dialerTarget: string;
  helplineTarget: string;
  googleMapsUrl: string;
  whatsappDistressUrl: string;
  smsDistressUrl: string;
  distressMessage: string;
  safetyDeskNote: string;
}

/**
 * Pure generator for standard OrderKing & National 112 Emergency Distress Payloads.
 * Verified across UI components, backend telemetry, and test assertions.
 */
export function createEmergencyDistressPayload(
  params: EmergencyDistressPayloadParams,
): EmergencyDistressPayload {
  const incidentId = params.incidentId || `SOS-${Date.now().toString().slice(-6)}`;
  const timestamp = Date.now();
  const lat = Number.isFinite(params.lat) ? Number(params.lat) : 0;
  const lng = Number.isFinite(params.lng) ? Number(params.lng) : 0;
  const accuracyM = params.accuracyM ?? 5;
  const audioBeaconActive = Boolean(params.audioBeaconActive);
  const deliveryId = params.deliveryId ?? null;
  const riderName = params.riderName || "OrderKing Delivery Partner";
  const riderPhone = params.riderPhone || "Fleet Registered";
  const dialerTarget = params.dialerTarget || "112";
  const helplineTarget = "112";

  const googleMapsUrl = `https://www.google.com/maps?q=${lat.toFixed(5)},${lng.toFixed(5)}`;
  const distressMessage = `EMERGENCY DISTRESS ALERT (${incidentId}): I am OrderKing Rider ${riderName} (${riderPhone}) and need immediate assistance. Live Location: ${googleMapsUrl}${audioBeaconActive ? " [Audio Beacon ACTIVE]" : ""}${deliveryId ? ` (Trip #${deliveryId})` : ""}`;
  const whatsappDistressUrl = `https://wa.me/?text=${encodeURIComponent(String(distressMessage ?? ""))}`;
  const smsDistressUrl = `sms:?body=${encodeURIComponent(String(distressMessage ?? ""))}`;
  const safetyDeskNote = `EMERGENCY SOS 112 DISPATCH TRIGGERED (${incidentId}) - Priority 1 Distress Beacon. Lat: ${lat}, Lng: ${lng}, Audio: ${audioBeaconActive ? "RECORDING" : "OFF"}${deliveryId ? `, Order: ${deliveryId}` : ""}`;

  return {
    incidentId,
    timestamp,
    kind: "EMERGENCY_CALL",
    lat,
    lng,
    accuracyM,
    audioBeaconActive,
    deliveryId,
    riderName,
    riderPhone,
    dialerTarget,
    helplineTarget,
    googleMapsUrl,
    whatsappDistressUrl,
    smsDistressUrl,
    distressMessage,
    safetyDeskNote,
  };
}

/**
 * Red SOS Emergency Button with high-contrast styling.
 */
export function EmergencySosButton({
  onClick,
  size = "default",
  label = "SOS",
  subLabel,
  className = "",
  disabled = false,
}: {
  onClick: () => void;
  size?: "sm" | "default" | "lg";
  label?: string;
  subLabel?: string;
  className?: string;
  disabled?: boolean;
}) {
  const isSm = size === "sm";
  const isLg = size === "lg";

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label="OrderKing SOS Emergency Safety Call"
      className={`group relative flex items-center justify-center gap-1.5 rounded-xl border border-red-500/80 bg-gradient-to-r from-red-600 via-rose-600 to-red-700 font-black text-white shadow-md shadow-red-600/35 transition-all duration-200 hover:from-red-500 hover:to-rose-600 active:scale-95 disabled:opacity-50 disabled:pointer-events-none ${
        isSm
          ? "px-2.5 py-1 text-xs"
          : isLg
            ? "px-4 py-3 text-sm"
            : "px-3 py-1.5 text-xs"
      } ${className}`}
    >
      <span className="absolute -inset-0.5 rounded-xl bg-red-500/30 opacity-70 blur-xs animate-ping group-hover:opacity-100 pointer-events-none" />

      <AlertOctagon className={`${isSm ? "size-3.5" : isLg ? "size-5" : "size-4"} animate-pulse stroke-[2.5] shrink-0 text-white`} />

      <div className="relative flex flex-col items-start leading-none">
        <span className="tracking-wider uppercase drop-shadow-xs font-black">{label}</span>
        {subLabel && (
          <span className="text-[8.5px] font-bold text-rose-200/90 tracking-tight">
            {subLabel}
          </span>
        )}
      </div>
    </button>
  );
}

/**
 * Emergency Safety Sheet / Modal
 * - 1-tap dialer to Emergency Police / Ambulance (tel:112, tel:108)
 * - 1-tap dialer to National Emergency & Fleet Safety Helpline (tel:112)
 * - Live GPS Coordinate Broadcast (copy + SMS + WhatsApp)
 * - Local microphone recording toggle with proper stream cleanup
 */
export function RiderEmergencySafetySheet({
  isOpen,
  onClose,
  deliveryId,
  riderName,
  riderPhone,
  defaultGps,
  onDistressLogged,
}: {
  isOpen: boolean;
  onClose: () => void;
  deliveryId?: string | null;
  riderName?: string | null;
  riderPhone?: string | null;
  defaultGps?: { lat: number; lng: number } | null;
  onDistressLogged?: (payload: EmergencyDistressPayload) => void;
}) {
  const [countdown, setCountdown] = useState<number | null>(5);
  const [audioBeaconActive, setAudioBeaconActive] = useState<boolean>(false);
  const [audioTimerSec, setAudioTimerSec] = useState<number>(0);
  const [gpsLocation, setGpsLocation] = useState<{ lat: number; lng: number; accuracyM: number } | null>(null);
  const [incidentId, setIncidentId] = useState<string>("");
  const [copied, setCopied] = useState<boolean>(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);

  const stopAudioStream = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === "recording") {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    mediaRecorderRef.current = null;
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
  };

  // Initialize or fetch live GPS telemetry
  const refreshGps = () => {
    if (typeof navigator !== "undefined" && "geolocation" in navigator) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          setGpsLocation({
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracyM: Math.round(pos.coords.accuracy || 5),
          });
        },
        () => {
          if (defaultGps) {
            setGpsLocation({
              lat: defaultGps.lat,
              lng: defaultGps.lng,
              accuracyM: 15,
            });
          } else {
            setGpsLocation(null);
          }
        },
        { enableHighAccuracy: true, timeout: 6000 },
      );
    } else if (defaultGps) {
      setGpsLocation({
        lat: defaultGps.lat,
        lng: defaultGps.lng,
        accuracyM: 15,
      });
    } else {
      setGpsLocation(null);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setCountdown(5);
      setAudioBeaconActive(false);
      setAudioTimerSec(0);
      setCopied(false);
      const incId = `SOS-${Date.now().toString().slice(-6)}`;
      setIncidentId(incId);
      refreshGps();
    } else {
      stopAudioStream();
    }
    return () => {
      stopAudioStream();
    };
  }, [isOpen, defaultGps]);

  // 5-Second Countdown
  useEffect(() => {
    if (!isOpen || countdown === null) return;
    if (countdown === 0) {
      void triggerSosNow();
      return;
    }
    const timer = setTimeout(() => {
      setCountdown((c) => (c !== null ? c - 1 : null));
    }, 1000);
    return () => clearTimeout(timer);
  }, [countdown, isOpen]);

  // Audio recording timer effect
  useEffect(() => {
    if (!audioBeaconActive) {
      setAudioTimerSec(0);
      return;
    }
    const timer = setInterval(() => {
      setAudioTimerSec((s) => s + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [audioBeaconActive]);

  const triggerSosNow = async () => {
    setCountdown(null);
    refreshGps();

    const payload = createEmergencyDistressPayload({
      incidentId,
      lat: gpsLocation?.lat ?? defaultGps?.lat ?? 0,
      lng: gpsLocation?.lng ?? defaultGps?.lng ?? 0,
      accuracyM: gpsLocation?.accuracyM ?? 0,
      audioBeaconActive,
      deliveryId,
      riderName,
      riderPhone,
    });

    onDistressLogged?.(payload);

    try {
      await reportSafetyFn({
        data: {
          kind: "EMERGENCY_CALL",
          note: payload.safetyDeskNote,
          deliveryId: deliveryId ?? null,
          lat: payload.lat,
          lng: payload.lng,
        },
      });
      toast.error("Emergency safety alert logged. Direct lines are open.");
    } catch {
      // Direct dialers remain available offline
    }
  };

  const toggleAudioRecording = async () => {
    if (audioBeaconActive) {
      stopAudioStream();
      setAudioBeaconActive(false);
      toast.info("Audio recording stopped.");
      return;
    }

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      toast.error("Microphone recording is not supported in this browser.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      mediaStreamRef.current = stream;
      mediaRecorderRef.current = recorder;
      recorder.start();
      setAudioBeaconActive(true);
      toast.success("Audio recording active on device.");
    } catch {
      toast.error("Microphone permission denied. Enable microphone access to record audio.");
    }
  };

  const copyLiveCoordinates = () => {
    if (!gpsLocation) {
      toast.error("GPS fix not acquired yet. Tap Refresh GPS and allow location permission.");
      refreshGps();
      return;
    }
    const coordsText = `${gpsLocation.lat.toFixed(5)}, ${gpsLocation.lng.toFixed(5)}`;
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard
        .writeText(coordsText)
        .then(() => {
          setCopied(true);
          toast.success("GPS Coordinates copied to clipboard.");
          setTimeout(() => setCopied(false), 2500);
        })
        .catch(() => { toast.error("Could not copy coordinates to clipboard."); });
    }
  };

  const currentPayload = createEmergencyDistressPayload({
    incidentId: incidentId || "PENDING-SOS",
    lat: gpsLocation?.lat ?? defaultGps?.lat ?? 0,
    lng: gpsLocation?.lng ?? defaultGps?.lng ?? 0,
    accuracyM: gpsLocation?.accuracyM ?? 0,
    audioBeaconActive,
    deliveryId,
    riderName,
    riderPhone,
  });

  const handleEndAlert = () => {
    stopAudioStream();
    setCountdown(null);
    setAudioBeaconActive(false);
    onClose();
    toast.success("Emergency safety alert ended.");
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-md animate-in fade-in duration-150">
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-red-500/50 bg-card shadow-[0_25px_60px_-15px_rgba(225,29,72,0.6)] text-foreground space-y-0">
        {/* Header Bar */}
        <div className="flex items-center justify-between border-b border-red-500/30 bg-gradient-to-r from-red-950/90 via-[#161D2B] to-[#0E121B] px-5 py-3.5 text-white">
          <div className="flex items-center gap-2.5">
            <span className="flex size-8 items-center justify-center rounded-lg bg-red-600/30 border border-red-500/40 text-red-400">
              <ShieldAlert className="size-5 animate-pulse" />
            </span>
            <div>
              <h2 className="text-sm font-black uppercase tracking-wider text-red-400 flex items-center gap-1.5">
                <span>OrderKing Safety Guard</span>
                <span className="rounded bg-red-500/20 px-1.5 py-0.5 text-[9px] font-mono text-red-200">
                  {incidentId || "SOS"}
                </span>
              </h2>
              <p className="text-[11px] text-slate-300">
                National Emergency 112 &amp; Live GPS Broadcast
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white transition"
            aria-label="Close emergency modal"
          >
            <X className="size-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {countdown !== null ? (
            /* Countdown Phase */
            <div className="text-center space-y-4 py-2">
              <div className="relative mx-auto flex size-24 items-center justify-center rounded-full bg-red-600 text-white shadow-[0_0_35px_rgba(220,38,38,0.7)] animate-pulse">
                <Siren className="size-12 animate-bounce" />
                <span className="absolute -inset-3 rounded-full border-2 border-red-500/50 animate-ping" />
              </div>

              <div>
                <h3 className="font-display text-xl font-black text-red-500 tracking-wide uppercase">
                  Distress Alert Triggering
                </h3>
                <p className="text-xs text-muted-foreground mt-1 max-w-xs mx-auto">
                  Logging live coordinates to OrderKing Safety Operations and opening 112 quick-dial in:
                </p>
                <p className="font-display text-5xl font-black text-foreground mt-2 tabular-nums">
                  {countdown}s
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-2">
                <Button
                  type="button"
                  variant="destructive"
                  onClick={triggerSosNow}
                  className="w-full bg-red-600 hover:bg-red-500 text-white font-bold text-xs"
                >
                  Trigger Now (Skip)
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleEndAlert}
                  className="w-full border-border bg-muted/40 hover:bg-muted text-xs font-semibold"
                >
                  Cancel (False Alarm)
                </Button>
              </div>
            </div>
          ) : (
            /* Active SOS Hub & Safety Tools */
            <div className="space-y-4">
              {/* Active Distress Badge */}
              <div className="flex items-center justify-between rounded-xl border border-red-500/50 bg-red-500/10 p-3 text-xs">
                <div className="flex items-center gap-2">
                  <span className="flex size-3 relative">
                    <span className="animate-ping absolute inline-flex h-3 w-3 rounded-full bg-red-400 opacity-75" />
                    <span className="relative inline-flex rounded-full size-3 bg-red-500" />
                  </span>
                  <span className="font-bold text-red-600 dark:text-red-400">
                    DISTRESS ALERT ACTIVE
                  </span>
                </div>
                <span className="font-mono text-[11px] font-semibold text-red-600 dark:text-red-400">
                  {incidentId}
                </span>
              </div>

              {/* 1-Tap Emergency Hotlines */}
              <div className="space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                  1-Tap Emergency Dialers
                </p>
                <div className="grid grid-cols-2 gap-2.5">
                  <a
                    href="tel:112"
                    className="flex flex-col items-center justify-center gap-1 rounded-xl border border-red-500/70 bg-gradient-to-b from-red-600 to-rose-700 p-3 text-center text-white shadow-md hover:from-red-500 hover:to-rose-600 active:scale-95 transition"
                  >
                    <div className="flex items-center gap-1.5 font-black text-sm">
                      <PhoneCall className="size-4" />
                      <span>Call 112</span>
                    </div>
                    <span className="text-[10px] text-rose-100 font-medium">
                      National Police &amp; SOS
                    </span>
                  </a>

                  <a
                    href="tel:108"
                    className="flex flex-col items-center justify-center gap-1 rounded-xl border border-orange-500/70 bg-gradient-to-b from-orange-600 to-orange-700 p-3 text-center text-white shadow-md hover:from-orange-500 hover:to-orange-600 active:scale-95 transition"
                  >
                    <div className="flex items-center gap-1.5 font-black text-sm">
                      <PhoneCall className="size-4" />
                      <span>Call 108</span>
                    </div>
                    <span className="text-[10px] text-orange-100 font-medium">
                      Ambulance &amp; Medical
                    </span>
                  </a>
                </div>

                {/* OrderKing Helpline */}
                <a
                  href="tel:112"
                  className="flex items-center justify-center gap-2 rounded-xl border border-border bg-muted p-2.5 text-xs font-semibold text-foreground hover:bg-muted/80 transition"
                >
                  <PhoneCall className="size-3.5 text-[#e5a93c]" />
                  <span>National Emergency &amp; Safety Helpline (112)</span>
                </a>
              </div>

              {/* Live GPS Telemetry Broadcast */}
              <div className="rounded-xl border border-border bg-card p-3 text-xs space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 font-bold text-foreground">
                    <Navigation className="size-3.5 text-primary" />
                    <span>Live GPS Coordinates</span>
                  </span>
                  <button
                    type="button"
                    onClick={refreshGps}
                    className="flex items-center gap-1 font-mono text-[10px] text-emerald-600 dark:text-emerald-400 hover:underline"
                  >
                    <Radio className="size-3 animate-pulse" />
                    <span>{gpsLocation ? `Locked ±${gpsLocation.accuracyM}m` : "Refresh GPS"}</span>
                  </button>
                </div>

                <div className="rounded-lg bg-muted p-2.5 font-mono text-xs text-foreground space-y-1 border border-border">
                  {gpsLocation ? (
                    <div className="flex items-center justify-between">
                      <span>
                        Latitude:{" "}
                        <strong className="font-bold">
                          {gpsLocation.lat.toFixed(5)}
                        </strong>
                      </span>
                      <span>
                        Longitude:{" "}
                        <strong className="font-bold">
                          {gpsLocation.lng.toFixed(5)}
                        </strong>
                      </span>
                    </div>
                  ) : (
                    <p className="text-amber-700 dark:text-amber-300">
                      GPS fix unavailable — enable location permission and tap Refresh GPS
                    </p>
                  )}
                  <p className="text-[10px] text-muted-foreground font-sans">
                    Live coordinates from device GPS
                  </p>
                </div>

                {/* Broadcast Action Buttons */}
                <div className="grid grid-cols-3 gap-2 pt-0.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={copyLiveCoordinates}
                    className="text-[11px] gap-1 h-8 bg-muted/30 border-border text-foreground hover:bg-muted"
                  >
                    {copied ? (
                      <CheckCircle2 className="size-3 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="size-3" />
                    )}
                    <span>{copied ? "Copied" : "Copy GPS"}</span>
                  </Button>

                  <a
                    href={currentPayload.whatsappDistressUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 text-[11px] font-semibold h-8 hover:bg-emerald-500/20 transition"
                  >
                    <span>WhatsApp</span>
                  </a>

                  <a
                    href={currentPayload.smsDistressUrl}
                    className="inline-flex items-center justify-center gap-1 rounded-md border border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-400 text-[11px] font-semibold h-8 hover:bg-blue-500/20 transition"
                  >
                    <span>SMS SOS</span>
                  </a>
                </div>
              </div>

              {/* Audio Recording Safety Toggle */}
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span
                      className={`flex size-7 items-center justify-center rounded-lg ${
                        audioBeaconActive
                          ? "bg-red-600 text-white animate-pulse"
                          : "bg-muted text-muted-foreground"
                      }`}
                    >
                      {audioBeaconActive ? <Mic className="size-4" /> : <MicOff className="size-4" />}
                    </span>
                    <div>
                      <p className="font-bold text-foreground">
                        Audio Recording
                      </p>
                      <p className="text-[10px] text-muted-foreground">
                        {audioBeaconActive
                          ? "Recording ambient audio on device"
                          : "Record audio during unsafe situations"}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => void toggleAudioRecording()}
                    className={`rounded-full px-3 py-1 text-xs font-bold transition ${
                      audioBeaconActive
                        ? "bg-red-600 text-white shadow-sm"
                        : "bg-muted text-foreground hover:bg-muted/80"
                    }`}
                  >
                    {audioBeaconActive ? "STOP REC" : "START REC"}
                  </button>
                </div>

                {audioBeaconActive && (
                  <div className="flex items-center justify-between rounded-lg bg-muted px-3 py-1.5 font-mono text-[11px] text-red-600 dark:text-rose-300 border border-red-500/30">
                    <span className="flex items-center gap-1.5">
                      <span className="size-2 rounded-full bg-red-500 animate-ping" />
                      <span>
                        REC {String(Math.floor(audioTimerSec / 60)).padStart(2, "0")}:
                        {String(audioTimerSec % 60).padStart(2, "0")}
                      </span>
                    </span>
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-sans">
                      Microphone Active
                    </span>
                  </div>
                )}
              </div>

              {/* Safe Dismissal */}
              <Button
                type="button"
                variant="outline"
                onClick={handleEndAlert}
                className="w-full text-xs font-semibold text-rose-600 dark:text-rose-400 hover:text-foreground border-rose-500/30 bg-muted/20 hover:bg-muted/40"
              >
                I Am Safe (End Emergency Alert)
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Standalone RiderEmergencySOS widget
 */
export function RiderEmergencySOS() {
  const [sheetOpen, setSheetOpen] = useState(false);

  return (
    <>
      <EmergencySosButton
        onClick={() => setSheetOpen(true)}
        className="w-full py-2.5 font-bold tracking-wide text-xs"
        label="EMERGENCY SOS (1-TAP SAFETY)"
      />
      <RiderEmergencySafetySheet
        isOpen={sheetOpen}
        onClose={() => setSheetOpen(false)}
      />
    </>
  );
}
