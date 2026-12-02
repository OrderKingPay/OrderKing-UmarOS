import { redirect, createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { VendorShell } from "@/components/vendor-shell";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { useT } from "@/components/use-t";
import { useVendor } from "@/components/use-vendor";
import { useClientState } from "@/lib/client-state";
import { cn } from "@/lib/utils";
import {
  addStaff,
  listStaff,
  getKingAiNotificationConfig,
  updateKingAiNotificationConfig,
  sendKingAiTestNotification,
  type KingAiNotificationSettings,
} from "@/lib/server/api-more";
import { getRestaurant, updateRestaurantProfile } from "@/lib/server/api-bootstrap";
import { quickThrottleKitchen } from "@/lib/server/api-orders";
import { can, type RestaurantRole } from "@/lib/rbac";
import {
  formatINR,
  rupeesToPaise,
} from "@/lib/money";
import { platformConfig } from "@/lib/platform-config";
import { useCommissionTokens } from "@orderking/ui";
import { INDIAN_LANGUAGE_CATALOG } from "@/lib/i18n";
import { KitchenKdsOperationsPanel } from "@/components/settings/kitchen-kds-operations-panel";
import { CatalogueStockControlsPanel } from "@/components/settings/catalogue-stock-controls-panel";
import { ThermalPrinterHardwarePanel } from "@/components/settings/thermal-printer-hardware-panel";
import { KingpaySoundboxSettingsPanel } from "@/components/settings/kingpay-soundbox-settings-panel";
import { PartnerLocationMap } from "@/components/onboarding/partner-location-map";
import {
  AlertTriangle,
  ArrowRightLeft,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  FileText,
  Globe,
  Mail,
  MapPin,
  MessageSquare,
  Percent,
  RefreshCw,
  Scale,
  Send,
  ShieldCheck,
  Sliders,
  Store,
  TrendingUp,
  Users,
  Volume2,
  VolumeX,
  Wrench,
} from "lucide-react";

export const Route = createFileRoute("/settings")({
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
  component: SettingsPage
});

export const ALL_INDIAN_LANGUAGES = INDIAN_LANGUAGE_CATALOG;

const LEGAL_SECTIONS = [
  {
    id: "commercial-terms",
    title: "1. Commercial Terms & Customer Refunds",
    badge: "Commercial Terms",
    body: [
      "Platform Role: OrderKing provides an online marketplace platform connecting restaurants with customers and delivery riders. The restaurant prepares, packages, and prices all food items.",
      "Order Fulfillment: The restaurant accepts orders within the prep window and prepares food within the standard (20 mins) or rush (35 mins) kitchen preparation time.",
      "Menu Pricing: Dish prices and packaging fees are set directly by the restaurant. Prices must match in-store or approved digital rates.",
      "Refunds & Disputes: If an item is missing or spoiled due to kitchen error, the refund is adjusted on the restaurant ledger with photographic proof. Spillages or delays during delivery transit are protected by the logistics network.",
    ],
  },
  {
    id: "privacy-dpdp",
    title: "2. Privacy & Customer Data Protection",
    badge: "DPDP Act, 2023",
    body: [
      "Business Information: OrderKing collects partner KYC details (PAN, optional GSTIN, FSSAI license, bank account and IFSC) strictly to verify your outlet, process daily payouts, and fulfill statutory tax requirements.",
      "Customer Details on Kitchen Tickets: Customer names, delivery instructions, and contact details on Kitchen Order Tickets (KOT) are provided only to prepare and pack orders. Contact numbers may not be stored or used for promotional marketing.",
      "Record Retention: Invoices and settlement records are safely archived in accordance with Indian financial reporting laws.",
    ],
  },
  {
    id: "fssai-undertaking",
    title: "3. Food Safety, FSSAI License & Packaging",
    badge: "Food Safety",
    body: [
      "Valid FSSAI License: Every partner kitchen must maintain an active 14-digit FSSAI license or registration certificate.",
      "Veg and Non-Veg Separation: Kitchens must maintain separate handling for vegetarian and non-vegetarian items, clearly marking each dish with green (Veg) or red (Non-Veg) labels.",
      "Tamper-Evident Packaging: All food containers must be securely sealed with tamper-evident tape or seals before handing over to the delivery partner.",
    ],
  },
  {
    id: "tax-settlement-policy",
    title: "4. Tax Remittance & Daily T+1 Settlements",
    badge: "Tax & Settlements",
    body: [
      "Settlement Formula: Net Payout = (Food Sales + Packaging - Restaurant Discounts) - Platform Commission (+18% GST) - Payment Gateway Fees (1.84% + 18% GST) - Statutory Taxes (0.5% TCS + 0.1% TDS) - Approved Refund Adjustments.",
      "5% Restaurant GST (Section 9(5) CGST): Orderkingpay directly collects and remits 5% restaurant GST to the government under Section 9(5) CGST; this is not deducted from your food earnings.",
      "TCS (Section 52 CGST) & TDS (Section 194-O Income Tax): 0.5% TCS is deposited with the government for credit in your GSTR-8; 0.1% TDS is deposited against your PAN with quarterly Form 16A certificates.",
    ],
  },
  {
    id: "grievance-redressal",
    title: "5. Partner Support & Grievance Contact",
    badge: "Support Contact",
    body: [
      `Official Partner Support Email: ${platformConfig.support.email} (Please mention your Restaurant ID or Order Number for fast assistance).`,
      `Partner Support Desk: Contact partner support at ${platformConfig.support.email} or submit a ticket from the Help Desk.`,
      "Resolution Time: Operational, menu, and payment queries are reviewed and addressed promptly within standard business support hours.",
    ],
  },
] as const;

function SettingsPage() {
  const t = useT();
  const vendor = useVendor();
  const qc = useQueryClient();
  const lang = useClientState((s) => s.lang);
  const setLang = useClientState((s) => s.setLang);
  const soundOn = useClientState((s) => s.soundOn);
  const setSoundOn = useClientState((s) => s.setSoundOn);

  const restQ = useQuery({
    queryKey: ["restaurant", vendor.restaurantId],
    queryFn: () => getRestaurant({ data: { restaurantId: vendor.restaurantId } }),
    enabled: Boolean(vendor.restaurantId),
  });

  const staffQ = useQuery({
    queryKey: ["staff", vendor.restaurantId],
    queryFn: () => listStaff({ data: { restaurantId: vendor.restaurantId } }),
    enabled: Boolean(vendor.restaurantId) && Boolean(vendor.role && can(vendor.role, "settings.staff")),
  });

  const setRestaurantId = useClientState((s) => s.setRestaurantId);
  const memberships = vendor.memberships;

  const notifQ = useQuery({
    queryKey: ["kingai-notif-config", vendor.restaurantId],
    queryFn: () => getKingAiNotificationConfig({ data: { restaurantId: vendor.restaurantId } }),
    enabled: Boolean(vendor.restaurantId),
  });

  const [email, setEmail] = useState("");
  const [role, setRole] = useState("STAFF");
  const [msg, setMsg] = useState<string | null>(null);
  const [openPolicyId, setOpenPolicyId] = useState<string | null>("commercial-terms");

  const [diagMsg, setDiagMsg] = useState<string | null>(null);
  type SettingsTab = "PROFILE" | "OPERATIONS" | "PRINTER" | "ALERTS" | "STAFF" | "LEGAL";
  const [activeTab, setActiveTab] = useState<SettingsTab>("PROFILE");

  // Partner Communications Engine State
  const [waEnabled, setWaEnabled] = useState<boolean | null>(null);
  const [waConsent, setWaConsent] = useState<boolean | null>(null);
  const [waPhone, setWaPhone] = useState<string | null>(null);

  const [smsEnabled, setSmsEnabled] = useState<boolean | null>(null);
  const [smsConsent, setSmsConsent] = useState<boolean | null>(null);
  const [smsPhone, setSmsPhone] = useState<string | null>(null);

  const [emailEnabled, setEmailEnabled] = useState<boolean | null>(null);
  const [emailConsent, setEmailConsent] = useState<boolean | null>(null);
  const [emailAddress, setEmailAddress] = useState<string | null>(null);

  const [notifSaving, setNotifSaving] = useState(false);
  const [notifMsg, setNotifMsg] = useState<string | null>(null);
  const [testDispatchMsg, setTestDispatchMsg] = useState<{ channel: string; text: string } | null>(null);
  const [testingChannel, setTestingChannel] = useState<string | null>(null);
  const [outletSwitchMsg, setOutletSwitchMsg] = useState<string | null>(null);
  const r = restQ.data?.restaurant;

  // Location & Map State for Active Outlet
  const [locAddress, setLocAddress] = useState<string | null>(null);
  const [locCity, setLocCity] = useState<string | null>(null);
  const [locServiceArea, setLocServiceArea] = useState<string | null>(null);
  const [locLat, setLocLat] = useState<number | null>(null);
  const [locLng, setLocLng] = useState<number | null>(null);
  const [locSaving, setLocSaving] = useState(false);
  const [locMsg, setLocMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    setLocAddress(null);
    setLocCity(null);
    setLocServiceArea(null);
    setLocLat(null);
    setLocLng(null);
    setLocMsg(null);
  }, [vendor.restaurantId]);

  const currentAddress = locAddress !== null ? locAddress : (r?.address ?? "");
  const currentCity = locCity !== null ? locCity : (r?.city ?? "");
  const currentServiceArea = locServiceArea !== null ? locServiceArea : (r?.service_area ?? "");
  const currentLat = locLat !== null ? locLat : (r?.lat != null ? Number(r.lat) : null);
  const currentLng = locLng !== null ? locLng : (r?.lng != null ? Number(r.lng) : null);
  const isVerifiedOutlet = r?.verification_status === "UNDER_REVIEW" || r?.verification_status === "VERIFIED";

  async function handleSaveOutletLocation() {
    if (!vendor.restaurantId) return;
    setLocSaving(true);
    setLocMsg(null);
    try {
      await updateRestaurantProfile({
        data: {
          restaurantId: vendor.restaurantId,
          address: currentAddress,
          city: currentCity,
          serviceArea: currentServiceArea,
          lat: currentLat ?? undefined,
          lng: currentLng ?? undefined,
        },
      });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["restaurant"] }),
        qc.invalidateQueries({ queryKey: ["vendor"] }),
        qc.invalidateQueries({ queryKey: ["bootstrap"] }),
      ]);
      setLocMsg({ type: "success", text: "Outlet address and dispatch map pin successfully updated." });
    } catch (err: any) {
      setLocMsg({ type: "error", text: err instanceof Error ? err.message : "Failed to update outlet location." });
    } finally {
      setLocSaving(false);
    }
  }

  // Commercial Commission Schedule & Negotiation State
  const commissionTokens = useCommissionTokens();
  const standardDeliveryBps = commissionTokens.standardDeliveryBps ?? platformConfig.commission.targetBps;
  const dineInBps = commissionTokens.dineInBps ?? 0;
  const contractedBps = r?.commission_bps ?? vendor.selected?.commissionBps ?? standardDeliveryBps;
  const effectiveBps = contractedBps;

  const cfg = notifQ.data?.config;
  const currentWaEnabled = waEnabled ?? cfg?.whatsappShiftReport.enabled ?? true;
  const currentWaConsent = waConsent ?? cfg?.whatsappShiftReport.consent ?? true;
  const currentWaPhone = waPhone !== null ? waPhone : (cfg?.whatsappShiftReport.destinationPhone || r?.phone || "");

  const currentSmsEnabled = smsEnabled ?? cfg?.smsKitchenEmergency.enabled ?? true;
  const currentSmsConsent = smsConsent ?? cfg?.smsKitchenEmergency.consent ?? true;
  const currentSmsPhone = smsPhone !== null ? smsPhone : (cfg?.smsKitchenEmergency.destinationPhone || r?.phone || "");

  const currentEmailEnabled = emailEnabled ?? cfg?.emailTaxDocuments.enabled ?? true;
  const currentEmailConsent = emailConsent ?? cfg?.emailTaxDocuments.consent ?? true;
  const currentEmailAddress = emailAddress !== null ? emailAddress : (cfg?.emailTaxDocuments.destinationEmail || r?.email || "");

  async function handleSaveKingAiNotifications() {
    if (!vendor.restaurantId) return;
    setNotifSaving(true);
    setNotifMsg(null);
    try {
      const payload: KingAiNotificationSettings = {
        whatsappShiftReport: {
          enabled: currentWaEnabled,
          consent: currentWaConsent,
          destinationPhone: currentWaPhone.trim(),
          dailyPl: true,
          gst95Remitted: true,
          netPayout: true,
          orderCount: true,
        },
        smsKitchenEmergency: {
          enabled: currentSmsEnabled,
          consent: currentSmsConsent,
          destinationPhone: currentSmsPhone.trim(),
          throttleAlert: true,
          criticalStockout: true,
        },
        emailTaxDocuments: {
          enabled: currentEmailEnabled,
          consent: currentEmailConsent,
          destinationEmail: currentEmailAddress.trim(),
          taxInvoices: true,
          form16AStatements: true,
        },
      };

      await updateKingAiNotificationConfig({
        data: {
          restaurantId: vendor.restaurantId,
          config: payload,
        },
      });
      await qc.invalidateQueries({ queryKey: ["kingai-notif-config", vendor.restaurantId] });
      setNotifMsg("Notification channels and alert preferences saved successfully.");
    } catch (err) {
      setNotifMsg(err instanceof Error ? err.message : "Failed to save notification preferences");
    } finally {
      setNotifSaving(false);
    }
  }

  async function handleTestNotification(channel: "whatsapp" | "sms" | "email") {
    if (!vendor.restaurantId) return;
    setTestingChannel(channel);
    setTestDispatchMsg(null);
    try {
      const dest =
        channel === "whatsapp"
          ? currentWaPhone
          : channel === "sms"
            ? currentSmsPhone
            : currentEmailAddress;
      if (!dest.trim()) {
        throw new Error(`Please provide a destination ${channel === "email" ? "email" : "phone number"} first.`);
      }
      const res = await sendKingAiTestNotification({
        data: {
          restaurantId: vendor.restaurantId,
          channel,
          destination: dest.trim(),
        },
      });
      setTestDispatchMsg({
        channel,
        text: res.message,
      });
      await qc.invalidateQueries({ queryKey: ["ntf"] });
    } catch (err) {
      setTestDispatchMsg({
        channel,
        text: err instanceof Error ? err.message : `Failed to dispatch ${channel} test alert`,
      });
    } finally {
      setTestingChannel(null);
    }
  }

  function handleSwitchOutlet(targetRestaurantId: string, name: string) {
    if (targetRestaurantId === vendor.restaurantId) return;
    setRestaurantId(targetRestaurantId);
    void qc.invalidateQueries();
    setOutletSwitchMsg(`Active kitchen switched to: ${name} (${targetRestaurantId}).`);
  }


  async function handleSelfHealOutlet() {
    if (!vendor.restaurantId) return;
    setDiagMsg(null);
    try {
      await quickThrottleKitchen({ data: { restaurantId: vendor.restaurantId, mode: "RESUME" } });
      await quickThrottleKitchen({ data: { restaurantId: vendor.restaurantId, mode: "NORMAL" } });
      setSoundOn(true);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["restaurant"] }),
        qc.invalidateQueries({ queryKey: ["dashboard"] }),
      ]);
      setDiagMsg(
        "Kitchen restored: Emergency pause cleared, prep time set to standard 20m, and kitchen alerts enabled.",
      );
    } catch (err) {
      setDiagMsg(err instanceof Error ? err.message : "Self-service recovery failed");
    }
  }

  const fssaiReady = Boolean(r?.fssai_number && String(r.fssai_number).length === 14);
  const bankReady = Boolean(r?.bank_account && r?.bank_ifsc);
  const panReady = Boolean(r?.pan && String(r.pan).length === 10);

  return (
    <VendorShell
      title={t("nav.settings")}
      dataLabel={vendor.dataLabel}
      restaurantName={vendor.selected?.restaurantName}
    >
      <div className="space-y-4">
        {/* Restaurant Partner Settings Navigation Tabs */}
        <div className="flex items-center gap-2 overflow-x-auto border-b border-gray-200 pb-3">
          {[
            { id: "PROFILE", label: "Outlet Profile & Switcher" },
            { id: "OPERATIONS", label: "Operations & Prep" },
            { id: "PRINTER", label: "Printer & Hardware" },
            { id: "ALERTS", label: "Alerts & Soundbox" },
            { id: "STAFF", label: "Staff Management" },
            { id: "LEGAL", label: "Legal & Policies" },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id as SettingsTab)}
              className={`rounded-xl px-4 py-2 text-xs font-bold transition whitespace-nowrap ${activeTab === tab.id
                  ? "bg-[#E23744] text-white shadow-sm"
                  : "bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 hover:text-gray-900"
                }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* TAB 1: OUTLET PROFILE */}
        {activeTab === "PROFILE" && (
          <div className="space-y-4">
            {/* Multi-Outlet Locations & Switcher */}
            <Card className="border-gray-200 bg-white shadow-xs p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-200 pb-3">
                <div className="flex items-center gap-2.5">
                  <Building2 className="size-5 text-emerald-700" />
                  <div>
                    <h2 className="font-display text-base font-bold text-gray-900">
                      Multi-Outlet Locations &amp; Switcher
                    </h2>
                    <p className="text-xs text-gray-500">
                      Switch between active outlets and cloud kitchens without logging out.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 self-start sm:self-center">
                  <span className="text-[10px] font-mono text-emerald-700 bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-1 rounded">
                    {memberships.length} {memberships.length === 1 ? "OUTLET" : "OUTLETS"}
                  </span>
                </div>
              </div>

              {outletSwitchMsg ? (
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-50 p-3 text-xs text-emerald-800 flex items-center gap-2">
                  <CheckCircle2 className="size-4 shrink-0 text-emerald-700" />
                  <span>{outletSwitchMsg}</span>
                </div>
              ) : null}

              {/* Quick Select Router Bar */}
              {memberships.length > 1 ? (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-xl border border-gray-200 bg-gray-50">
                  <div className="flex items-center gap-2">
                    <Store className="size-4 text-emerald-700" />
                    <span className="text-xs font-semibold text-gray-800">Quick Location Switcher:</span>
                  </div>
                  <select
                    className="h-9 rounded-lg border border-gray-200 bg-white shadow-xs px-3 text-xs font-semibold text-emerald-800 outline-none focus:border-emerald-500"
                    value={vendor.restaurantId ?? ""}
                    onChange={(e) => {
                      const m = memberships.find((x: any) => x.restaurantId === e.target.value);
                      if (m) handleSwitchOutlet(m.restaurantId, m.restaurantName);
                    }}
                  >
                    {memberships.map((m: any) => (
                      <option key={m.restaurantId} value={m.restaurantId}>
                        {m.restaurantName} ({m.role}) — {m.restaurantId}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              {/* Detailed Branch Matrix */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {memberships.map((m: any) => {
                  const isActive = m.restaurantId === vendor.restaurantId;
                  return (
                    <div
                      key={m.restaurantId}
                      className={`rounded-xl border p-4 space-y-3 transition ${isActive
                          ? "border-emerald-500/50 bg-emerald-50 shadow-[0_0_15px_rgba(16,185,129,0.1)]"
                          : "border-gray-200 bg-gray-50 hover:border-gray-300"
                        }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="font-bold text-sm text-gray-900 flex items-center gap-1.5">
                            <Store className="size-4 text-gray-500" />
                            <span>{m.restaurantName}</span>
                          </div>
                          <div className="text-[11px] font-mono text-gray-500 mt-0.5">
                            ID: {m.restaurantId}
                            {m.outletId ? ` · Outlet: ${m.outletId}` : ""}
                          </div>
                        </div>
                        {isActive ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 border border-emerald-500/40 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                            <CheckCircle2 className="size-3" /> ACTIVE
                          </span>
                        ) : (
                          <span className="rounded bg-gray-100 px-2 py-0.5 text-[10px] font-mono text-gray-500">
                            {m.role}
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-[11px] border-t border-gray-200/80 pt-2">
                        <div>
                          <span className="text-gray-500">Role: </span>
                          <span className="font-mono text-gray-800">{m.role}</span>
                        </div>
                        <div>
                          <span className="text-gray-500">Status: </span>
                          <span className="font-mono text-emerald-700">{m.verificationStatus}</span>
                        </div>
                        <div>
                          <span className="text-gray-500">Delivery Commission: </span>
                          <span className="font-mono text-gray-800">{m.commissionBps / 100}%</span>
                        </div>
                        <div>
                          <span className="text-gray-500">Ledger: </span>
                          <span className="font-mono text-emerald-700">{m.dataLabel}</span>
                        </div>
                      </div>

                      {!isActive ? (
                        <Button
                          size="sm"
                          onClick={() => handleSwitchOutlet(m.restaurantId, m.restaurantName)}
                          className="w-full h-8 text-xs bg-gray-100 hover:bg-[#E23744] hover:text-white text-gray-800 transition"
                        >
                          <ArrowRightLeft className="mr-1.5 size-3.5" />
                          Switch to This Location
                        </Button>
                      ) : (
                        <div className="text-[11px] text-center font-medium text-emerald-700 py-1 bg-emerald-500/10 rounded-lg">
                          Currently Managing This Location
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </Card>

            {/* Restaurant Health & Operational Readiness */}
            {vendor.restaurantId ? (
              <Card className="border-gray-200 bg-white shadow-xs p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-gray-200 pb-3">
                  <div className="flex items-center gap-2.5">
                    <Cpu className="size-5 text-emerald-700" />
                    <div>
                      <h2 className="font-display text-base font-bold text-gray-900">
                        Restaurant Health &amp; Operational Readiness
                      </h2>
                      <p className="text-xs text-gray-500">
                        Real-time readiness checks for your food safety license, payout bank account, and kitchen status. Reset order flow and restore kitchen bells with a single tap.
                      </p>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => void handleSelfHealOutlet()}
                    className="bg-[#E23744] hover:bg-[#d32f2f] text-white font-bold text-xs shrink-0"
                  >
                    <Wrench className="mr-1.5 size-3.5" />
                    Restore Online &amp; Reset Prep Time
                  </Button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 text-xs">
                  <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
                    <div className="text-[10px] font-mono text-gray-500">14-DIGIT FSSAI LICENSE</div>
                    <div className={`font-bold mt-1 ${fssaiReady ? "text-emerald-700" : "text-orange-700"}`}>
                      {fssaiReady ? `Verified (${r?.fssai_number})` : "Action Needed in KYC"}
                    </div>
                  </div>
                  <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
                    <div className="text-[10px] font-mono text-gray-500">PAYOUT BANK ACCOUNT</div>
                    <div className={`font-bold mt-1 ${bankReady ? "text-emerald-700" : "text-orange-700"}`}>
                      {bankReady ? `Ready (${r?.bank_ifsc})` : "Action Needed in KYC"}
                    </div>
                  </div>
                  <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
                    <div className="text-[10px] font-mono text-gray-500">PAN (TDS §194-O)</div>
                    <div className={`font-bold mt-1 ${panReady ? "text-emerald-700" : "text-orange-700"}`}>
                      {panReady ? `Linked (${r?.pan})` : "Action Needed in KYC"}
                    </div>
                  </div>
                  <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
                    <div className="text-[10px] font-mono text-gray-500">KITCHEN STATUS</div>
                    <div className={`font-bold mt-1 ${r?.emergency_closed ? "text-rose-600" : "text-emerald-700"}`}>
                      {r?.emergency_closed ? "Paused (Tap to Restore)" : "Active & Accepting Orders"}
                    </div>
                  </div>
                </div>

                {diagMsg ? (
                  <div className="text-xs text-emerald-700 flex items-center gap-1.5">
                    <CheckCircle2 className="size-4" />
                    <span>{diagMsg}</span>
                  </div>
                ) : null}
              </Card>
            ) : null}

            {/* Outlet Address & Dispatch Map Pin */}
            {vendor.restaurantId ? (
              <Card className="border-gray-200 bg-white shadow-xs p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-gray-200 pb-3">
                  <div className="flex items-center gap-2.5">
                    <MapPin className="size-5 text-[#E23744]" />
                    <div>
                      <h2 className="font-display text-base font-bold text-gray-900">
                        Outlet Address &amp; Dispatch Map Pin
                      </h2>
                      <p className="text-xs text-gray-500">
                        Manage your kitchen entrance pin for delivery partner pickups. {isVerifiedOutlet ? "You can fine-tune your delivery pin within 1 km (1,000 m) of your registered address. For relocation beyond 1 km, contact Partner Support (partners@orderkingpay.com)." : "Set your exact outlet coordinates and address."}
                      </p>
                    </div>
                  </div>
                  {isVerifiedOutlet && (
                    <span className="self-start sm:self-center text-[10px] font-mono text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-md font-bold">
                      1 KM GEOFENCE ENFORCED
                    </span>
                  )}
                </div>

                {locMsg && (
                  <div
                    className={cn(
                      "rounded-lg p-3 text-xs flex items-center gap-2 border",
                      locMsg.type === "success"
                        ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                        : "bg-rose-50 text-rose-800 border-rose-200"
                    )}
                  >
                    {locMsg.type === "success" ? (
                      <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />
                    ) : (
                      <AlertTriangle className="size-4 shrink-0 text-rose-600" />
                    )}
                    <span>{locMsg.text}</span>
                  </div>
                )}

                {/* Interactive Map */}
                <PartnerLocationMap
                  pinLat={currentLat}
                  pinLng={currentLng}
                  anchorLat={r?.lat != null ? Number(r.lat) : currentLat}
                  anchorLng={r?.lng != null ? Number(r.lng) : currentLng}
                  lockAnchor={isVerifiedOutlet}
                  maxRadiusKm={1}
                  onLocationChange={(loc) => {
                    setLocLat(loc.lat);
                    setLocLng(loc.lng);
                    if (loc.address && !currentAddress) setLocAddress(loc.address);
                    if (loc.city && !currentCity) setLocCity(loc.city);
                    if (loc.pincode && !currentServiceArea) setLocServiceArea(loc.pincode);
                  }}
                  onResetAnchor={() => {
                    if (!isVerifiedOutlet) {
                      setLocLat(null);
                      setLocLng(null);
                    }
                  }}
                />

                {/* Address & City Inputs */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
                  <div className="sm:col-span-2">
                    <Label className="text-xs font-semibold text-gray-700">Street Address</Label>
                    <Input
                      value={currentAddress}
                      onChange={(e) => setLocAddress(e.target.value)}
                      placeholder="Shop No., Building, Street Name"
                      className="mt-1 bg-white border-gray-300 text-xs h-10"
                    />
                  </div>
                  <div>
                    <Label className="text-xs font-semibold text-gray-700">City / Town</Label>
                    <Input
                      value={currentCity}
                      onChange={(e) => setLocCity(e.target.value)}
                      placeholder="City"
                      className="mt-1 bg-white border-gray-300 text-xs h-10"
                    />
                  </div>
                </div>

                <div className="flex justify-end pt-2 border-t border-gray-100">
                  <Button
                    size="sm"
                    disabled={locSaving}
                    onClick={handleSaveOutletLocation}
                    className="bg-[#E23744] hover:bg-rose-700 text-white font-bold text-xs cursor-pointer"
                  >
                    {locSaving ? "Saving..." : "Save Outlet Location"}
                  </Button>
                </div>
              </Card>
            ) : null}
            {/* Partner Commission & Revenue Rates */}
            <Card className="border-gray-200 bg-white shadow-xs p-5 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-200 pb-3">
                <div className="flex items-center gap-2.5">
                  <Scale className="size-5 text-emerald-700" />
                  <div>
                    <h2 className="font-display text-base font-bold text-gray-900">
                      Partner Commission &amp; Revenue Rates
                    </h2>
                    <p className="text-xs text-gray-500">
                      Configurable commercial fee schedule per outlet. The standard delivery rate is {(standardDeliveryBps / 100).toFixed(0)}%, funding logistics, rider fleet payouts, and order tracking. Dine-in and takeaway rate is {dineInBps === 0 ? "0%" : `${(dineInBps / 100).toFixed(0)}%`}, with outlet-specific rates configurable from 0% to 35% via admin settings.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 self-start sm:self-center">
                  <span className="text-[10px] font-mono text-emerald-700 bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-1 rounded">
                    STANDARD: {(standardDeliveryBps / 100).toFixed(1)}% ({standardDeliveryBps} BPS) · OUTLET: {(effectiveBps / 100).toFixed(1)}%
                  </span>
                </div>
              </div>

              {/* Key Rates Overview */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-xl border border-gray-200 bg-gray-50 p-3.5 space-y-1">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-gray-500">Standard Delivery Rate</div>
                  <div className="text-2xl font-bold font-display text-emerald-700">
                    {(standardDeliveryBps / 100).toFixed(1)}%
                  </div>
                  <div className="text-[11px] text-gray-500">
                    Standard full-service delivery tier funding rider logistics
                  </div>
                </div>

                <div className="rounded-xl border border-emerald-500/30 bg-emerald-50 p-3.5 space-y-1">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-emerald-800">Active Outlet Rate</div>
                  <div className="text-2xl font-bold font-display text-gray-900 flex items-baseline gap-1.5">
                    <span>{(effectiveBps / 100).toFixed(1)}%</span>
                    <span className="text-xs font-mono text-emerald-700 font-normal">({effectiveBps} bps)</span>
                  </div>
                  <div className="text-[11px] text-gray-700">
                    {effectiveBps === dineInBps
                      ? `${dineInBps === 0 ? "0%" : `${(dineInBps / 100).toFixed(0)}%`} Dine-In Rate`
                      : effectiveBps === standardDeliveryBps
                        ? `${(standardDeliveryBps / 100).toFixed(0)}% Standard Delivery (Default)`
                        : `${(effectiveBps / 100).toFixed(1)}% Negotiated Tier for this Outlet`}
                  </div>
                </div>

                <div className="rounded-xl border border-gray-200 bg-gray-50 p-3.5 space-y-1">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-gray-500">Dine-In Commission</div>
                  <div className="text-2xl font-bold font-display text-emerald-700">
                    {(dineInBps / 100).toFixed(1)}%
                  </div>
                  <div className="text-[11px] text-gray-500">
                    Configured rate: {dineInBps === 0 ? "0%" : `${(dineInBps / 100).toFixed(0)}%`} on in-house dining and self-pickup orders
                  </div>
                </div>
              </div>

              {/* Commercial Payout Schedule & Statutory Policy */}
              <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 space-y-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="size-4 text-emerald-700" />
                  <span className="font-bold text-xs text-gray-900">
                    Commercial Payout Terms & Statutory Policy
                  </span>
                </div>
                <p className="text-xs text-gray-600 leading-relaxed">
                  Delivery orders are settled in strict accordance with your executed partner agreement. Statutory taxes are governed by Section 9(5) of the CGST Act 2017 (OrderKing directly collects and remits 5% GST to the Government on restaurant food sales; zero merchant tax liability). Withholding tax (0.1% TDS under Section 194-O and 0.5% TCS under Section 52) is deposited directly against your registered PAN and GSTIN.
                </p>
                <div className="pt-2 flex flex-wrap items-center gap-3 text-xs text-gray-500">
                  <span className="inline-flex items-center gap-1 font-semibold text-gray-900">
                    <CheckCircle2 className="size-3.5 text-emerald-600" /> Daily T+1 Automated Transfers
                  </span>
                  <span>·</span>
                  <span className="inline-flex items-center gap-1 font-semibold text-gray-900">
                    <CheckCircle2 className="size-3.5 text-emerald-600" /> SAC 996331 Restaurant Services
                  </span>
                  <span>·</span>
                  <span className="inline-flex items-center gap-1 font-semibold text-gray-900">
                    <CheckCircle2 className="size-3.5 text-emerald-600" /> Unique Bank UTR per Batch
                  </span>
                </div>
              </div>

              {/* Direct Settlements Link */}
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-bold text-gray-900">View Daily Itemized Settlement Ledgers</div>
                  <div className="text-[11px] text-gray-600 mt-0.5">
                    Order-by-order financial breakdown, packaging fees, tax credits, and downloadable monthly GSTR-1 summaries.
                  </div>
                </div>
                <Button asChild size="sm" className="bg-[#E23744] hover:bg-[#d32f2f] text-white font-bold text-xs rounded-xl shrink-0">
                  <Link to="/settlements">Open Settlements Tab →</Link>
                </Button>
              </div>
            </Card>
          </div>
        )}

        {/* TAB 2: OPERATIONS & PREP */}
        {activeTab === "OPERATIONS" && (
          <div className="space-y-4">
            {/* Kitchen & KDS Operations Customization Panel */}
            {vendor.restaurantId ? (
              <KitchenKdsOperationsPanel
                restaurantId={vendor.restaurantId}
                initialPrepMinutes={r?.prep_minutes}
                initialPeakPrepMinutes={r?.peak_prep_minutes}
                initialPackingPaise={r?.packing_paise}
                initialMinOrderPaise={r?.min_order_paise}
              />
            ) : null}

            {/* Menu Catalogue & Inventory Controls */}
            {vendor.restaurantId ? (
              <CatalogueStockControlsPanel
                restaurantId={vendor.restaurantId}
              />
            ) : null}
          </div>
        )}

        {/* TAB 3: PRINTER & HARDWARE */}
        {activeTab === "PRINTER" && (
          <div className="space-y-4">
            <ThermalPrinterHardwarePanel
              restaurantId={vendor.restaurantId}
              restaurantName={vendor.selected?.restaurantName}
            />
          </div>
        )}

        {/* TAB 4: ALERTS & SOUNDBOX */}
        {activeTab === "ALERTS" && (
          <div className="space-y-4">
            {/* KingPay Soundbox Audio Announcement Engine */}
            {vendor.restaurantId ? (
              <KingpaySoundboxSettingsPanel
                restaurantId={vendor.restaurantId}
              />
            ) : null}

            {/* Daily Sales Reports & Kitchen Alerts */}
            {vendor.restaurantId ? (
              <Card className="border-gray-200 bg-white shadow-xs p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-200 pb-3">
                  <div className="flex items-center gap-2.5">
                    <MessageSquare className="size-5 text-emerald-700" />
                    <div>
                      <h2 className="font-display text-base font-bold text-gray-900">
                        Daily Sales Reports &amp; Kitchen Alerts
                      </h2>
                      <p className="text-xs text-gray-500">
                        Configure evening WhatsApp summaries, critical SMS kitchen alerts, and monthly tax statements with ease.
                      </p>
                    </div>
                  </div>
                  <span className="text-[10px] font-mono text-emerald-700 bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-1 rounded self-start sm:self-center">
                    REAL-TIME DISPATCH
                  </span>
                </div>

                {/* Test Dispatch Feedback */}
                {testDispatchMsg ? (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-50 p-3 text-xs text-emerald-800 flex items-start gap-2">
                    <CheckCircle2 className="size-4 shrink-0 text-emerald-700 mt-0.5" />
                    <div>
                      <div className="font-bold uppercase tracking-wider text-[10px] text-emerald-700">
                        {testDispatchMsg.channel} Test Dispatch Result
                      </div>
                      <div className="mt-0.5">{testDispatchMsg.text}</div>
                    </div>
                  </div>
                ) : null}

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                  {/* Channel 1: WhatsApp Shift Report */}
                  <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 space-y-3 flex flex-col justify-between">
                    <div className="space-y-3">
                      <div className="flex items-center justify-between border-b border-gray-200/80 pb-2.5">
                        <div className="flex items-center gap-2">
                          <MessageSquare className="size-4 text-emerald-700" />
                          <span className="font-bold text-sm text-gray-900">WhatsApp Shift Summary</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setWaEnabled(!currentWaEnabled)}
                          className={`text-[10px] font-mono px-2 py-0.5 rounded border cursor-pointer ${
                            currentWaEnabled
                              ? "text-emerald-700 bg-emerald-500/10 border-emerald-500/30"
                              : "text-gray-500 bg-gray-100 border-gray-300"
                          }`}
                        >
                          {currentWaEnabled ? "ACTIVE · 23:00 IST" : "PAUSED"}
                        </button>
                      </div>

                      <p className="text-xs text-gray-500 leading-relaxed">
                        Nightly closing summary sent directly to WhatsApp: gross food revenue, 5% food GST remitted by Order King, delivered order count, and estimated net payouts.
                      </p>

                      <div className="space-y-1.5 pt-1">
                        <Label className="text-xs text-gray-700">Destination WhatsApp Number</Label>
                        <Input
                          type="tel"
                          value={currentWaPhone}
                          onChange={(e) => setWaPhone(e.target.value)}
                          placeholder="10-digit mobile number"
                          className="h-9 text-xs bg-white border-gray-200 font-mono"
                        />
                      </div>

                      {/* Consent Checkbox */}
                      <label className="flex items-start gap-2 pt-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={currentWaConsent}
                          onChange={(e) => setWaConsent(e.target.checked)}
                          className="mt-1 size-3.5 rounded border-gray-300 bg-white text-emerald-500 focus:ring-emerald-500"
                        />
                        <span className="text-[11px] text-gray-700 leading-tight">
                          I consent to receive automated evening shift reports via Order King WhatsApp Business API in accordance with the DPDP Act 2023.
                        </span>
                      </label>

                      {/* Shift Report Inclusions */}
                      <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono text-gray-500 bg-white/60 p-2.5 rounded-lg border border-gray-200/60">
                        <div className="text-emerald-700 flex items-center gap-1"><Check className="size-3 shrink-0" /> Net Sales &amp; Revenue</div>
                        <div className="text-emerald-700 flex items-center gap-1"><Check className="size-3 shrink-0" /> 5% Food GST Remitted</div>
                        <div className="text-emerald-700 flex items-center gap-1"><Check className="size-3 shrink-0" /> Estimated Net Payout</div>
                        <div className="text-emerald-700 flex items-center gap-1"><Check className="size-3 shrink-0" /> Delivered Order Count</div>
                      </div>
                    </div>

                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={testingChannel === "whatsapp"}
                      onClick={() => void handleTestNotification("whatsapp")}
                      className="w-full text-xs border-gray-300 hover:border-emerald-500/50 hover:bg-emerald-50"
                    >
                      <Send className="mr-1.5 size-3.5 text-emerald-700" />
                      {testingChannel === "whatsapp" ? "Dispatching WhatsApp..." : "Send Test WhatsApp Report"}
                    </Button>
                  </div>

                  {/* Channel 2: SMS Kitchen Alerts */}
                  <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 space-y-3 flex flex-col justify-between">
                    <div className="space-y-3">
                      <div className="flex items-center justify-between border-b border-gray-200/80 pb-2.5">
                        <div className="flex items-center gap-2">
                          <AlertTriangle className="size-4 text-orange-700" />
                          <span className="font-bold text-sm text-gray-900">SMS Rush &amp; Kitchen Alerts</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setSmsEnabled(!currentSmsEnabled)}
                          className={`text-[10px] font-mono px-2 py-0.5 rounded border cursor-pointer ${
                            currentSmsEnabled
                              ? "text-orange-700 bg-orange-500/10 border-orange-500/30"
                              : "text-gray-500 bg-gray-100 border-gray-300"
                          }`}
                        >
                          {currentSmsEnabled ? "PRIORITY SMS ON" : "PAUSED"}
                        </button>
                      </div>

                      <p className="text-xs text-gray-500 leading-relaxed">
                        Immediate transactional SMS alerts for critical kitchen events: rush surge buffers, emergency pauses, and 86 dish stockouts.
                      </p>

                      <div className="space-y-1.5 pt-1">
                        <Label className="text-xs text-gray-700">Destination Mobile Number</Label>
                        <Input
                          type="tel"
                          value={currentSmsPhone}
                          onChange={(e) => setSmsPhone(e.target.value)}
                          placeholder="10-digit mobile number"
                          className="h-9 text-xs bg-white border-gray-200 font-mono"
                        />
                      </div>

                      {/* Consent Checkbox */}
                      <label className="flex items-start gap-2 pt-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={currentSmsConsent}
                          onChange={(e) => setSmsConsent(e.target.checked)}
                          className="mt-1 size-3.5 rounded border-gray-300 bg-white text-orange-500 focus:ring-orange-500"
                        />
                        <span className="text-[11px] text-gray-700 leading-tight">
                          I consent to receive priority transactional SMS alerts for kitchen throttles and dish stockouts.
                        </span>
                      </label>

                      {/* SMS Inclusions */}
                      <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono text-gray-500 bg-white/60 p-2.5 rounded-lg border border-gray-200/60">
                        <div className="text-orange-700 flex items-center gap-1"><Check className="size-3 shrink-0" /> Kitchen Rush Surge Alert</div>
                        <div className="text-orange-700 flex items-center gap-1"><Check className="size-3 shrink-0" /> Sold-Out (86) Dish Alert</div>
                        <div className="text-orange-700 flex items-center gap-1"><Check className="size-3 shrink-0" /> Prep Buffer Adjustments</div>
                        <div className="text-orange-700 flex items-center gap-1"><Check className="size-3 shrink-0" /> Emergency Pause Alert</div>
                      </div>
                    </div>

                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={testingChannel === "sms"}
                      onClick={() => void handleTestNotification("sms")}
                      className="w-full text-xs border-gray-300 hover:border-orange-400 hover:bg-orange-50"
                    >
                      <Send className="mr-1.5 size-3.5 text-orange-700" />
                      {testingChannel === "sms" ? "Dispatching SMS..." : "Send Test SMS Alert"}
                    </Button>
                  </div>

                  {/* Channel 3: Email Tax Invoices & Statements */}
                  <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 space-y-3 flex flex-col justify-between">
                    <div className="space-y-3">
                      <div className="flex items-center justify-between border-b border-gray-200/80 pb-2.5">
                        <div className="flex items-center gap-2">
                          <Mail className="size-4 text-sky-700" />
                          <span className="font-bold text-sm text-gray-900">Email Tax &amp; Statements</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setEmailEnabled(!currentEmailEnabled)}
                          className={`text-[10px] font-mono px-2 py-0.5 rounded border cursor-pointer ${
                            currentEmailEnabled
                              ? "text-sky-800 bg-sky-50 border-sky-200"
                              : "text-gray-500 bg-gray-100 border-gray-300"
                          }`}
                        >
                          {currentEmailEnabled ? "MONTHLY STATEMENTS" : "PAUSED"}
                        </button>
                      </div>

                      <p className="text-xs text-gray-500 leading-relaxed">
                        Automated monthly email delivery of GST Sec 9(5) tax invoices, settlement reconciliation ledgers, and quarterly Form 16A TDS certificates.
                      </p>

                      <div className="space-y-1.5 pt-1">
                        <Label className="text-xs text-gray-700">Destination Accounts / Finance Email</Label>
                        <Input
                          type="email"
                          value={currentEmailAddress}
                          onChange={(e) => setEmailAddress(e.target.value)}
                          placeholder="accounts@yourrestaurant.in"
                          className="h-9 text-xs bg-white border-gray-200 font-mono"
                        />
                      </div>

                      {/* Consent Checkbox */}
                      <label className="flex items-start gap-2 pt-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={currentEmailConsent}
                          onChange={(e) => setEmailConsent(e.target.checked)}
                          className="mt-1 size-3.5 rounded border-gray-300 bg-white text-sky-500 focus:ring-sky-500"
                        />
                        <span className="text-[11px] text-gray-700 leading-tight">
                          I consent to receive monthly tax invoices, GSTR-8 statements, and Form 16A certificates via email.
                        </span>
                      </label>

                      {/* Email Inclusions */}
                      <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono text-gray-500 bg-white/60 p-2.5 rounded-lg border border-gray-200/60">
                        <div className="text-sky-700 font-medium flex items-center gap-1"><Check className="size-3 shrink-0" /> Monthly Tax Invoices</div>
                        <div className="text-sky-700 font-medium flex items-center gap-1"><Check className="size-3 shrink-0" /> Form 16A (TDS §194-O)</div>
                        <div className="text-sky-700 font-medium flex items-center gap-1"><Check className="size-3 shrink-0" /> GSTR-8 Credit Ledgers</div>
                        <div className="text-sky-700 font-medium flex items-center gap-1"><Check className="size-3 shrink-0" /> Sec 9(5) GST Statements</div>
                      </div>
                    </div>

                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={testingChannel === "email"}
                      onClick={() => void handleTestNotification("email")}
                      className="w-full text-xs border-gray-300 hover:border-sky-500/50 hover:bg-sky-50"
                    >
                      <Send className="mr-1.5 size-3.5 text-sky-700" />
                      {testingChannel === "email" ? "Dispatching Email..." : "Send Test Tax Statement Email"}
                    </Button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-gray-200">
                  <div className="text-xs text-emerald-700 font-medium">
                    {notifMsg ?? ""}
                  </div>
                  <Button
                    size="sm"
                    disabled={notifSaving}
                    onClick={() => void handleSaveKingAiNotifications()}
                    className="bg-[#E23744] hover:bg-[#d32f2f] text-white text-xs font-semibold px-4"
                  >
                    {notifSaving ? "Saving Notification Preferences..." : "Save Notification Preferences"}
                  </Button>
                </div>
              </Card>
            ) : null}
            {/* Pan-India 23-Language Switcher & Kitchen Audio Ring Alerts */}
            <Card className="space-y-3 border-gray-200 bg-white shadow-xs p-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-gray-200 pb-3">
                <div className="flex items-center gap-2">
                  <Globe className="size-4 text-emerald-700" />
                  <div>
                    <h2 className="font-display text-base font-bold text-gray-900">
                      All 22 Scheduled Languages of India + English ({ALL_INDIAN_LANGUAGES.length} Languages)
                    </h2>
                    <p className="text-xs text-gray-500">
                      Switch your partner portal, kitchen voice announcements, and partner assistant into your preferred language:
                    </p>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant={soundOn ? "primary" : "secondary"}
                  onClick={() => setSoundOn(!soundOn)}
                  className="text-xs shrink-0"
                >
                  {soundOn ? (
                    <>
                      <Volume2 className="mr-1.5 size-4" /> Kitchen Alert Bell Active
                    </>
                  ) : (
                    <>
                      <VolumeX className="mr-1.5 size-4" /> Kitchen Alert Bell Muted
                    </>
                  )}
                </Button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2 pt-1">
                {ALL_INDIAN_LANGUAGES.map((item) => {
                  const active = lang === item.code;
                  return (
                    <button
                      key={item.code}
                      type="button"
                      onClick={() => setLang(item.code)}
                      className={`rounded-xl border p-2.5 text-left transition ${active
                          ? "border-emerald-500 bg-emerald-500/15 text-gray-900"
                          : "border-gray-200 bg-gray-50 text-gray-700 hover:border-gray-300"
                        }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-sm">{item.native}</span>
                        <span className="text-[10px] font-mono uppercase text-emerald-700">{item.code}</span>
                      </div>
                      <div className="text-[11px] text-gray-500 mt-0.5">{item.label} · {item.region}</div>
                    </button>
                  );
                })}
              </div>
            </Card>
          </div>
        )}

        {/* TAB 5: STAFF MANAGEMENT */}
        {activeTab === "STAFF" && (
          <div className="space-y-4">
            {/* Role-Based Staff Access Management */}
            {vendor.role && can(vendor.role, "settings.staff") ? (
              <Card className="space-y-3 border-gray-200 bg-white shadow-xs p-5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Users className="size-4 text-emerald-700" />
                    <h2 className="font-display text-base font-bold text-gray-900">{t("settings.staff")}</h2>
                  </div>
                  <span className="text-[11px] font-mono text-gray-500">STAFF ACCESS CONTROL</span>
                </div>
                <ul className="text-xs divide-y divide-gray-200">
                  {staffQ.data?.staff.map((s) => (
                    <li key={s.id} className="flex justify-between py-2.5 text-gray-800">
                      <span>{s.email ?? s.user_id}</span>
                      <span className="font-mono text-emerald-700">{s.role}</span>
                    </li>
                  ))}
                </ul>
                <div className="grid gap-2.5 md:grid-cols-[1fr_180px_auto] pt-2">
                  <div>
                    <Label className="text-xs text-gray-700">{t("auth.email")}</Label>
                    <Input
                      value={email}
                      placeholder="staff@yourrestaurant.in"
                      onChange={(e) => setEmail(e.target.value)}
                      className="border-gray-200 bg-white text-xs h-10"
                    />
                  </div>
                  <div>
                    <Label className="text-xs text-gray-700">{t("settings.role")}</Label>
                    <select
                      className="h-10 w-full rounded-md border border-gray-200 bg-white px-2.5 text-xs text-gray-900"
                      value={role}
                      onChange={(e) => setRole(e.target.value)}
                    >
                      <option value="STAFF">STAFF (Front of House)</option>
                      <option value="CHEF">CHEF (Kitchen KDS Only)</option>
                      <option value="CASHIER">CASHIER (Billing & Dining POS)</option>
                      <option value="MANAGER">MANAGER (Operations & Menu)</option>
                      <option value="ACCOUNTANT">ACCOUNTANT (Settlements & Tax)</option>
                      <option value="MULTI_OUTLET_MANAGER">MULTI_OUTLET_MANAGER (Multi-Branch)</option>
                    </select>
                  </div>
                  <Button
                    className="self-end h-10 bg-[#E23744] hover:bg-[#d32f2f] text-white font-bold text-xs"
                    onClick={() =>
                      void addStaff({
                        data: {
                          restaurantId: vendor.restaurantId,
                          email,
                          role: role as RestaurantRole,
                        },
                      })
                        .then(() => {
                          setMsg("Staff member role updated.");
                          setEmail("");
                          void qc.invalidateQueries({ queryKey: ["staff"] });
                        })
                        .catch((e) => setMsg(e instanceof Error ? e.message : "Failed"))
                    }
                  >
                    {t("settings.add")}
                  </Button>
                </div>
                {msg ? <p className="text-xs text-emerald-700">{msg}</p> : null}
              </Card>
            ) : (
              <Card className="border-gray-200 bg-white shadow-xs p-5 text-xs text-gray-600">
                Staff access management is restricted to outlet Owners and Managers.
              </Card>
            )}
          </div>
        )}

        {/* TAB 6: STATUTORY & LEGAL POLICIES */}
        {activeTab === "LEGAL" && (
          <div className="space-y-4">
            {/* Restaurant Partner Standards & Charter */}
            <Card id="partner-charter" className="border-gray-200 bg-white shadow-xs p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-gray-200 pb-3">
                <div className="flex items-center gap-2.5">
                  <ShieldCheck className="size-5 text-emerald-700" />
                  <div>
                    <h2 className="font-display text-base font-bold text-gray-900">
                      Restaurant Partner Charter &amp; Standards
                    </h2>
                    <p className="text-xs text-gray-500">
                      Commercial transparency, guest privacy protection, culinary safety guidelines, and dedicated partner care.
                    </p>
                  </div>
                </div>
                <span className="text-[10px] font-mono text-emerald-700 bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-1 rounded self-start sm:self-center">
                  PARTNER CHARTER
                </span>
              </div>

              <div className="space-y-2.5">
                {LEGAL_SECTIONS.map((sec) => {
                  const isOpen = openPolicyId === sec.id;
                  return (
                    <div
                      key={sec.id}
                      className="rounded-xl border border-gray-200 bg-gray-50 overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() => setOpenPolicyId(isOpen ? null : sec.id)}
                        className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-white/60 transition"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <FileText className="size-4 text-emerald-700 shrink-0" />
                          <span className="text-xs sm:text-sm font-semibold text-gray-900 truncate">
                            {sec.title}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="hidden sm:inline-block rounded border border-gray-200 bg-white shadow-xs px-2 py-0.5 text-[10px] font-mono text-gray-500">
                            {sec.badge}
                          </span>
                          {isOpen ? (
                            <ChevronUp className="size-4 text-gray-500" />
                          ) : (
                            <ChevronDown className="size-4 text-gray-500" />
                          )}
                        </div>
                      </button>
                      {isOpen ? (
                        <div className="px-4 pb-4 pt-1 border-t border-gray-200/80 space-y-2 text-xs text-gray-700 leading-relaxed">
                          {sec.body.map((paragraph, idx) => (
                            <p key={idx}>{paragraph}</p>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </Card>
          </div>
        )}
      </div>
    </VendorShell>
  );
}
