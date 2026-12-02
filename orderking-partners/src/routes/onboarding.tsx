import { redirect, createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useState, useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { OrderKingMark } from "@/components/mark";
import { signOut } from "@/lib/auth/client";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { useVendor } from "@/components/use-vendor";
import {
  createRestaurantDraft,
  getRestaurant,
  submitForReview,
  updateRestaurantProfile,
  uploadDocument,
} from "@/lib/server/api-bootstrap";
import { useClientState } from "@/lib/client-state";
import { searchRealPlaces } from "@/lib/osm-geocoder";
import {
  validateFssai,
  validatePan,
  validateGstin,
  validateIfsc,
  validateBankAccount,
} from "@/lib/merchant-kyc";
import type { OnboardingFeeOption } from "@/lib/money";
import { PartnerLocationMap } from "@/components/onboarding/partner-location-map";
import {
  ShieldCheck,
  ArrowRight,
  CheckCircle2,
  Banknote,
  Store,
  FileCheck,
  AlertCircle,
  RefreshCw,
  MapPin,
  FileText,
  Clock,
  UtensilsCrossed,
  Check,
} from "lucide-react";

export const Route = createFileRoute("/onboarding")({
  beforeLoad: ({ context }) => {
    if (typeof window !== "undefined" && !context?.sessionUser?.id) {
      throw redirect({ to: "/login", search: { mode: "up" } });
    }
  },
  component: OnboardingPage,
});

export const ORDERKING_ONBOARDING_DRAFT_KEY = "orderking_partner_onboarding_draft";
export const ORDERKING_LOCAL_ONLY_KEY = "orderking_partner_onboarding_local_only";

export function formatFriendlyError(err: unknown, defaultMsg: string): string {
  if (!err) return defaultMsg;
  const raw = err instanceof Error ? err.message : String(err);
  if (/Invalid URL string|Failed to construct 'URL'/i.test(raw)) {
    return "Server connection is initializing or service URL is unreachable. Your onboarding draft is safely saved locally.";
  }
  if (/Failed to fetch|NetworkError|network/i.test(raw)) {
    return "Network connection issue detected. Your onboarding progress is safely saved locally.";
  }
  if (/Unauthorized|401|session/i.test(raw)) {
    return "Session requires verification. Your progress is preserved locally.";
  }
  return raw || defaultMsg;
}

export function persistDraftLocally(data: {
  restaurantId?: string | null;
  form: Record<string, any>;
  exemptFromGst?: boolean;
  onboardingFeeOption?: OnboardingFeeOption;
  amortizedConsent?: boolean;
  executionMethod?: "CLICKWRAP" | "AADHAAR_ESIGN";
  clickwrapSignatoryName?: string;
  clickwrapDesignation?: string;
  clickwrapConsent?: boolean;
  covenantsAccepted?: boolean;
  foodSafetyUndertakingAccepted?: boolean;
  privacyAndTaxAccepted?: boolean;
}) {
  if (typeof window === "undefined") return;
  try {
    const payload = {
      restaurantId: data.restaurantId,
      ...data.form,
      exemptFromGst: data.exemptFromGst ?? true,
      onboardingFeeOption: data.onboardingFeeOption,
      amortizedConsent: data.amortizedConsent,
      executionMethod: data.executionMethod,
      clickwrapSignatoryName: data.clickwrapSignatoryName,
      clickwrapDesignation: data.clickwrapDesignation,
      clickwrapConsent: data.clickwrapConsent,
      covenantsAccepted: data.covenantsAccepted,
      foodSafetyUndertakingAccepted: data.foodSafetyUndertakingAccepted,
      privacyAndTaxAccepted: data.privacyAndTaxAccepted,
      savedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(ORDERKING_ONBOARDING_DRAFT_KEY, JSON.stringify(payload));
  } catch {}
}

function OnboardingPage() {
  const qc = useQueryClient();
  const vendor = useVendor();
  const navigate = useNavigate();
  const commissionTokens = (vendor as any)?.customization?.commissionConfig;
  const stdDeliveryPct = (((commissionTokens?.standardDeliveryBps ?? 2800)) / 100).toFixed(0);
  const dineInPct = (commissionTokens?.dineInBps ?? 0) === 0 ? "0%" : `${Math.round((commissionTokens?.dineInBps ?? 0) / 100)}%`;

  const isRealServerRestaurant = Boolean(
    vendor.restaurantId && !vendor.restaurantId.startsWith("local_")
  );

  const restQ = useQuery({
    queryKey: ["restaurant", vendor.restaurantId],
    queryFn: () => getRestaurant({ data: { restaurantId: vendor.restaurantId } }),
    enabled: isRealServerRestaurant,
  });

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [hasGst, setHasGst] = useState(false);
  const [acceptTerms, setAcceptTerms] = useState(true);

  // Restaurant Partner Registration Fields
  const [form, setForm] = useState({
    name: "",
    displayName: "",
    ownerName: "",
    designation: "Sole Proprietor / Authorized Signatory",
    phone: "",
    email: "",
    city: "",
    address: "",
    landmark: "",
    pincode: "",
    state: "",
    lat: "",
    lng: "",
    hasDelivery: true,
    hasDining: true,
    hasTakeaway: true,
    cuisine: "",
    diet: "NONVEG",
    description: "",
    prepMinutes: "20",
    packingPaise: "0",
    gstin: "",
    fssaiNumber: "",
    fssaiExpiryDate: "",
    fssaiDocName: "",
    fssaiDocDataUrl: "",
    fssaiDocType: "",
    pan: "",
    panName: "",
    panDocName: "",
    panDocDataUrl: "",
    panDocType: "",
    gstDocName: "",
    holder: "",
    bankName: "",
    bankAccount: "",
    confirmBankAccount: "",
    bankIfsc: "",
    accountType: "CURRENT",
    bankDocName: "",
    bankDocDataUrl: "",
    bankDocType: "",
    openingTime: "10:00",
    closingTime: "23:00",
  });

  const [detectingGps, setDetectingGps] = useState(false);
  const [gpsDetected, setGpsDetected] = useState(false);
  const [showManualCoords, setShowManualCoords] = useState(false);
  const autoFilledAddressRef = useRef<string>("");

  // Load from local draft
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = window.localStorage.getItem(ORDERKING_ONBOARDING_DRAFT_KEY);
      if (raw) {
        const d = JSON.parse(raw);
        setForm((prev) => ({
          ...prev,
          name: prev.name || d.name || "",
          displayName: prev.displayName || d.displayName || d.name || "",
          ownerName: prev.ownerName || d.ownerName || "",
          designation: prev.designation || d.designation || "Sole Proprietor / Authorized Signatory",
          phone: prev.phone || d.phone || "",
          email: prev.email || d.email || "",
          city: prev.city || d.city || "",
          address: prev.address || d.address || "",
          landmark: prev.landmark || d.landmark || "",
          pincode: prev.pincode || d.pincode || "",
          state: prev.state || d.state || "",
          lat: prev.lat || d.lat || "",
          lng: prev.lng || d.lng || "",
          cuisine: prev.cuisine || d.cuisine || "",
          diet: prev.diet || d.diet || "NONVEG",
          prepMinutes: d.prepMinutes || prev.prepMinutes || "20",
          packingPaise: d.packingPaise !== undefined && d.packingPaise !== "" ? String(d.packingPaise) : prev.packingPaise,
          fssaiNumber: prev.fssaiNumber || d.fssaiNumber || "",
          fssaiExpiryDate: prev.fssaiExpiryDate || d.fssaiExpiryDate || "",
          pan: prev.pan || d.pan || "",
          panName: prev.panName || d.panName || d.holder || d.ownerName || "",
          gstin: prev.gstin || d.gstin || "",
          bankAccount: prev.bankAccount || d.bankAccount || "",
          confirmBankAccount: prev.confirmBankAccount || d.confirmBankAccount || d.bankAccount || "",
          bankIfsc: prev.bankIfsc || d.bankIfsc || "",
          bankName: prev.bankName || d.bankName || "",
          holder: prev.holder || d.holder || d.ownerName || "",
          accountType: prev.accountType || d.accountType || "CURRENT",
          openingTime: prev.openingTime || d.openingTime || "10:00",
          closingTime: prev.closingTime || d.closingTime || "23:00",
        }));
        if (d.gstin && String(d.gstin).trim().length === 15) {
          setHasGst(true);
        }
      }
    } catch {}
  }, []);

  // Sync from server restaurant query if active
  useEffect(() => {
    const raw = restQ.data as any;
    if (!raw) return;
    const r = raw.restaurant ?? raw;
    if (!r || typeof r !== "object") return;
    setForm((prev) => ({
      ...prev,
      name: prev.name || r.name || "",
      displayName: prev.displayName || r.display_name || r.displayName || r.name || "",
      ownerName: prev.ownerName || r.owner_name || r.ownerName || "",
      phone: prev.phone || r.phone || "",
      email: prev.email || r.email || "",
      city: prev.city || r.city || "",
      address: prev.address || r.address || "",
      landmark: prev.landmark || r.landmark || "",
      pincode:
        prev.pincode ||
        r.pincode ||
        (r.service_area && /^[1-9][0-9]{5}$/.test(r.service_area) ? r.service_area : "") ||
        "",
      lat: prev.lat || (r.lat != null ? String(r.lat) : ""),
      lng: prev.lng || (r.lng != null ? String(r.lng) : ""),
      cuisine: prev.cuisine || r.cuisine || "",
      diet: prev.diet || r.diet || "NONVEG",
      fssaiNumber: prev.fssaiNumber || r.fssai_number || r.fssaiNumber || r.fssaiLicenseNumber || "",
      fssaiExpiryDate: prev.fssaiExpiryDate || r.fssai_expiry_date || r.fssaiExpiryDate || "",
      pan: prev.pan || r.pan || "",
      panName: prev.panName || r.pan_name || r.panName || r.bank_holder || r.bankHolder || r.owner_name || r.ownerName || "",
      gstin: prev.gstin || r.gstin || "",
      bankAccount: prev.bankAccount || r.bank_account || r.bankAccount || "",
      confirmBankAccount: prev.confirmBankAccount || r.bank_account || r.bankAccount || "",
      bankIfsc: prev.bankIfsc || r.bank_ifsc || r.bankIfsc || "",
      bankName: prev.bankName || r.bank_name || r.bankName || "",
      holder: prev.holder || r.bank_holder || r.bankHolder || r.owner_name || r.ownerName || "",
    }));
  }, [restQ.data]);

  function updateField(key: keyof typeof form, value: any) {
    setForm((prev) => {
      const next = { ...prev, [key]: value };
      persistDraftLocally({
        restaurantId: vendor.restaurantId,
        form: next,
        exemptFromGst: !hasGst,
      });
      return next;
    });
  }

function resolveBankFromIfsc(ifsc: string): string {
  const code = (ifsc || "").slice(0, 4).toUpperCase();
  const map: Record<string, string> = {
    SBIN: "State Bank of India",
    HDFC: "HDFC Bank",
    ICIC: "ICICI Bank",
    UTIB: "Axis Bank",
    PUNB: "Punjab National Bank",
    BARB: "Bank of Baroda",
    KKBK: "Kotak Mahindra Bank",
    UBIN: "Union Bank of India",
    IDFB: "IDFC FIRST Bank",
    YESB: "Yes Bank",
    INDB: "IndusInd Bank",
    CNRB: "Canara Bank",
    CBIN: "Central Bank of India",
    IOBA: "Indian Overseas Bank",
    BKID: "Bank of India",
    IDIB: "Indian Bank",
    MAHB: "Bank of Maharashtra",
    UCBA: "UCO Bank",
    PSIB: "Punjab & Sind Bank",
    FDRL: "Federal Bank",
    SIBL: "South Indian Bank",
    CSBK: "CSB Bank",
    KVBL: "Karur Vysya Bank",
    TMBL: "Tamilnad Mercantile Bank",
    BDBL: "Bandhan Bank",
    RBLN: "RBL Bank",
    AUBL: "AU Small Finance Bank",
    ESFB: "Equitas Small Finance Bank",
    UJJV: "Ujjivan Small Finance Bank",
  };
  return map[code] || "";
}

  // Native Browser Geolocation GPS Detector
  function handleDetectGps() {
    if (typeof window === "undefined" || !("geolocation" in navigator)) {
      setError("GPS location detection is not supported in this browser. Please enter coordinates manually.");
      setShowManualCoords(true);
      return;
    }
    setDetectingGps(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude.toFixed(6);
        const lng = pos.coords.longitude.toFixed(6);
        updateField("lat", lat);
        updateField("lng", lng);
        setDetectingGps(false);
        setGpsDetected(true);
        setError(null);
      },
      () => {
        setDetectingGps(false);
        setError("GPS permission denied or timeout. You can enter coordinates manually.");
        setShowManualCoords(true);
      },
      { timeout: 8000, enableHighAccuracy: true }
    );
  }

  function validateStep1(): boolean {
    if (!form.name.trim()) {
      setError("Please enter your Restaurant Name.");
      return false;
    }
    if (!form.ownerName.trim()) {
      setError("Please enter the Owner / Manager Full Name.");
      return false;
    }
    const cleanPhone = form.phone.replace(/\D/g, "");
    if (cleanPhone.slice(-10).length !== 10) {
      setError("Please enter a valid 10-digit mobile number.");
      return false;
    }
    if (!form.address.trim()) {
      setError("Please enter complete Restaurant Street Address.");
      return false;
    }
    if (!form.city.trim()) {
      setError("Please enter City / Town.");
      return false;
    }
    const cleanPincode = form.pincode.replace(/\D/g, "");
    if (!/^[1-9][0-9]{5}$/.test(cleanPincode)) {
      setError("Please enter a valid 6-digit Indian pincode.");
      return false;
    }
    if (form.lat && form.lng) {
      const latNum = Number(form.lat);
      const lngNum = Number(form.lng);
      if (!Number.isFinite(latNum) || !Number.isFinite(lngNum) || latNum < -90 || latNum > 90 || lngNum < -180 || lngNum > 180) {
        setError("Please pin a valid location on the map.");
        return false;
      }
    }
    setError(null);
    return true;
  }

  async function handleProceedToStep2() {
    if (!validateStep1()) return;
    if (!form.lat || !form.lng) {
      setBusy(true);
      try {
        const query = `${form.address}, ${form.city} ${form.pincode}`.trim();
        const results = await searchRealPlaces(query, 1);
        if (results && results.length > 0 && results[0].lat && results[0].lng) {
          updateField("lat", String(results[0].lat.toFixed(6)));
          updateField("lng", String(results[0].lng.toFixed(6)));
          setStep(2);
          setError(null);
          return;
        }
      } catch (geoErr) {
        console.warn("[onboarding] Auto-geocode fallback warning:", geoErr);
      } finally {
        setBusy(false);
      }
      setError("Please pin your restaurant location on the map to ensure accurate rider pickups.");
      return;
    }
    setStep(2);
  }

  function validateStep2(): boolean {
    const cleanFssai = form.fssaiNumber.replace(/\D/g, "");
    if (!validateFssai(cleanFssai)) {
      setError("Please enter a valid 14-digit FSSAI Food License Number.");
      return false;
    }
    if (!form.fssaiExpiryDate) {
      setError("Enter the actual FSSAI certificate expiry before submitting for review.");
      return false;
    }
    const cleanPan = form.pan.trim().toUpperCase();
    if (!validatePan(cleanPan)) {
      setError("Please enter a valid 10-character PAN Card Number (e.g., ABCDE1234F).");
      return false;
    }
    if (hasGst) {
      const cleanGst = form.gstin.trim().toUpperCase();
      if (!validateGstin(cleanGst)) {
        setError("Please enter a valid 15-character GSTIN, or untick the GST box to proceed without GST.");
        return false;
      }
    }
    setError(null);
    return true;
  }

  function validateStep3(): boolean {
    const cleanAcc = form.bankAccount.replace(/\D/g, "");
    if (!validateBankAccount(cleanAcc)) {
      setError("Please enter a valid 9 to 18-digit Bank Account Number.");
      return false;
    }
    const cleanConfirm = form.confirmBankAccount.replace(/\D/g, "");
    if (cleanAcc !== cleanConfirm) {
      setError("Bank Account Number and Confirmation do not match.");
      return false;
    }
    const cleanIfsc = form.bankIfsc.trim().toUpperCase();
    if (!validateIfsc(cleanIfsc)) {
      setError("Please enter a valid 11-character Bank IFSC Code (e.g., SBIN0001234).");
      return false;
    }
    if (!acceptTerms) {
      setError("Please accept the OrderKing Restaurant Partner Agreement to complete registration.");
      return false;
    }
    setError(null);
    return true;
  }

  async function handleCompleteOnboarding() {
    if (!validateStep1() || !validateStep2() || !validateStep3()) return;

    setBusy(true);
    setError(null);

    const cleanPhone = form.phone.replace(/\D/g, "").slice(-10);
    const cleanFssai = form.fssaiNumber.replace(/\D/g, "");
    const cleanPan = form.pan.trim().toUpperCase();
    const cleanGst = hasGst ? form.gstin.trim().toUpperCase() : "";
    const cleanAcc = form.bankAccount.replace(/\D/g, "");
    const cleanIfsc = form.bankIfsc.trim().toUpperCase();

    const effectiveName = form.name.trim();
    const effectiveDisplayName = (form.displayName || form.name).trim();
    const effectiveOwner = form.ownerName.trim();
    const effectivePhone = cleanPhone;
    const effectiveEmail = (form.email || `${cleanPhone}@partner.orderkingpay.com`).trim();
    const effectiveAddress = form.address.trim();
    const effectiveLandmark = form.landmark.trim();
    const effectiveCuisine = form.cuisine.trim();
    const effectiveCity = form.city.trim();
    const effectiveHolder = (form.holder || form.ownerName || form.name).trim();
    const parsedLat = Number.parseFloat(form.lat);
    const parsedLng = Number.parseFloat(form.lng);
    const validLat = Number.isFinite(parsedLat) ? parsedLat : undefined;
    const validLng = Number.isFinite(parsedLng) ? parsedLng : undefined;
    const parsedPrep = Number.parseInt(form.prepMinutes, 10);
    const validPrep = Number.isFinite(parsedPrep) && parsedPrep > 0 ? parsedPrep : 20;
    const parsedPacking = Number.parseInt(form.packingPaise, 10);
    const validPacking = Number.isFinite(parsedPacking) && parsedPacking >= 0 ? parsedPacking : 0;

    try {
      let targetRestaurantId = vendor.restaurantId;

      if (!targetRestaurantId || targetRestaurantId.startsWith("local_")) {
        const draftRes = await createRestaurantDraft({
          data: {
            name: effectiveName,
            displayName: effectiveDisplayName,
            ownerName: effectiveOwner,
            phone: effectivePhone,
            email: effectiveEmail,
            city: effectiveCity,
            address: effectiveAddress,
            landmark: effectiveLandmark,
            serviceArea: form.pincode.trim(),
            cuisine: effectiveCuisine,
            diet: form.diet,
            description: form.description || (effectiveCuisine ? `${effectiveName} — ${effectiveCuisine}` : effectiveName),
            lat: validLat,
            lng: validLng,
          },
        });
        targetRestaurantId = (draftRes as any)?.restaurantId || (draftRes as any)?.id || targetRestaurantId;
        if (targetRestaurantId && typeof window !== "undefined") {
          window.localStorage.setItem("orderking_restaurant_id", targetRestaurantId);
        }
      }

      if (!targetRestaurantId || targetRestaurantId.startsWith("local_")) {
        throw new Error("Failed to create restaurant draft on server. Please sign in and try again.");
      }

      await updateRestaurantProfile({
        data: {
          restaurantId: targetRestaurantId,
          name: effectiveName,
          displayName: effectiveDisplayName,
          ownerName: effectiveOwner,
          phone: effectivePhone,
          email: effectiveEmail,
          city: effectiveCity,
          fboName: effectiveOwner || effectiveName,
          address: effectiveAddress,
          landmark: effectiveLandmark,
          serviceArea: form.pincode.trim(),
          cuisine: effectiveCuisine,
          diet: form.diet,
          description: form.description || (effectiveCuisine ? `${effectiveName} — ${effectiveCuisine}` : effectiveName),
          gstin: hasGst ? cleanGst : "",
          fssaiNumber: cleanFssai,
          fssaiLicenseNumber: cleanFssai,
          fssaiExpiryDate: form.fssaiExpiryDate,
          pan: cleanPan,
          prepMinutes: validPrep,
          packingPaise: validPacking,
          lat: validLat,
          lng: validLng,
          deliveryAvailable: form.hasDelivery,
          bankAccount: cleanAcc,
          bankIfsc: cleanIfsc,
          bankName: form.bankName.trim() || resolveBankFromIfsc(cleanIfsc),
          bankHolder: effectiveHolder,
          openingTime: form.openingTime || "10:00",
          closingTime: form.closingTime || "23:00",
        },
      });

      if (form.fssaiDocDataUrl) {
        try {
          await uploadDocument({
            data: {
              restaurantId: targetRestaurantId,
              kind: "fssai_cert",
              fileName: form.fssaiDocName || "fssai_cert.pdf",
              contentType: form.fssaiDocType || "application/pdf",
              dataUrl: form.fssaiDocDataUrl,
            },
          });
        } catch (fssaiUpErr) {
          console.warn("[onboarding] Non-fatal fssai doc upload warning:", fssaiUpErr);
        }
      }
      if (form.panDocDataUrl) {
        try {
          await uploadDocument({
            data: {
              restaurantId: targetRestaurantId,
              kind: "pan_card",
              fileName: form.panDocName || "pan_card.pdf",
              contentType: form.panDocType || "application/pdf",
              dataUrl: form.panDocDataUrl,
            },
          });
        } catch (panUpErr) {
          console.warn("[onboarding] Non-fatal pan doc upload warning:", panUpErr);
        }
      }
      if (form.bankDocDataUrl) {
        try {
          await uploadDocument({
            data: {
              restaurantId: targetRestaurantId,
              kind: "bank_proof",
              fileName: form.bankDocName || "bank_proof.pdf",
              contentType: form.bankDocType || "application/pdf",
              dataUrl: form.bankDocDataUrl,
            },
          });
        } catch (bankUpErr) {
          console.warn("[onboarding] Non-fatal bank proof upload warning:", bankUpErr);
        }
      }

      await submitForReview({ data: { restaurantId: targetRestaurantId } });

      useClientState.getState().setRestaurantId(targetRestaurantId);
      await qc.refetchQueries({ queryKey: ["bootstrap"] }).catch(() => {});
      await qc.invalidateQueries().catch(() => {});
      setSuccessMsg("Restaurant details submitted for verification. Redirecting to your Partner Dashboard...");
      setTimeout(() => {
        window.location.assign("/dashboard");
      }, 600);
    } catch (err) {
      setSuccessMsg(null);
      setError(err instanceof Error ? err.message : "Restaurant profile was not saved. Nothing was verified.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-gray-900 font-sans flex flex-col justify-between">
      {/* 1. Dedicated Header (Restaurant Partner Portal) */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-gray-200">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <Link to="/login" className="flex items-center gap-3 group">
            <OrderKingMark className="size-9 text-[#E23744] transition-transform group-hover:scale-105" />
            <div>
              <div className="font-display text-xl font-black tracking-tight text-gray-900 flex items-center gap-1.5">
                <span>OrderKing</span>
                <span className="rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#E23744]">
                  Partner
                </span>
              </div>
              <div className="text-[11px] text-gray-500 font-medium leading-none">
                Restaurant Onboarding Portal
              </div>
            </div>
          </Link>

          <div className="flex items-center gap-4">
            <div className="hidden sm:flex items-center gap-2 text-xs text-gray-600 bg-gray-50 border border-gray-200 rounded-xl px-3 py-1.5">
              <span className="size-2 rounded-full bg-emerald-500" />
              <span>Step {step} of 3</span>
            </div>
            <button
              type="button"
              onClick={() => void signOut("/")}
              className="text-xs font-bold text-gray-600 hover:text-red-600 transition-colors px-3 py-2 cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
      </header>

      {/* 2. Onboarding Main Body */}
      <main className="flex-1 py-8 px-4 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-3xl space-y-6">
          {/* 3-Step Progress Header */}
          <div className="grid grid-cols-3 gap-3">
            {[
              { num: 1, title: "1. Restaurant Information", sub: "Details & Location" },
              { num: 2, title: "2. Legal Documents", sub: "FSSAI & PAN" },
              { num: 3, title: "3. Bank & Agreement", sub: "Daily T+1 Payouts" },
            ].map((item) => {
              const active = step === item.num;
              const done = step > item.num;
              return (
                <button
                  key={item.num}
                  type="button"
                  onClick={() => {
                    if (item.num < step) setStep(item.num as 1 | 2 | 3);
                  }}
                  className={`rounded-2xl border p-3.5 text-left transition-all cursor-pointer ${
                    active
                      ? "border-red-500 bg-red-50/70 text-red-900 ring-2 ring-red-500/20"
                      : done
                      ? "border-emerald-500 bg-emerald-50 text-emerald-800"
                      : "border-gray-200 bg-white text-gray-500 hover:bg-gray-50"
                  }`}
                >
                  <div className="flex items-center justify-between text-xs sm:text-sm font-bold">
                    <span>{item.title}</span>
                    {done && <CheckCircle2 className="size-4 text-emerald-600" />}
                  </div>
                  <div className="text-[11px] text-gray-500 mt-0.5">{item.sub}</div>
                </button>
              );
            })}
          </div>

        <Card className="border-gray-200 bg-white p-6 sm:p-8 space-y-6 rounded-3xl shadow-xs">
          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-700 flex items-center gap-2">
              <AlertCircle className="size-4 text-red-600 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-800 flex items-center gap-2">
              <CheckCircle2 className="size-4 text-emerald-600 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* STEP 1: RESTAURANT INFORMATION & LOCATION */}
          {step === 1 && (
            <div className="space-y-6">
              <div className="border-b border-gray-100 pb-3">
                <h2 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                  <Store className="size-5 text-[#E23744]" />
                  <span>Step 1: Restaurant Information &amp; Location</span>
                </h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  Enter your restaurant name, contact person, street address, and kitchen dispatch coordinates.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <Label className="text-xs font-semibold text-gray-700">Restaurant Name *</Label>
                  <Input
                    value={form.name}
                    onChange={(e) => updateField("name", e.target.value)}
                    placeholder="Enter restaurant legal / trade name"
                    className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11"
                  />
                </div>
                <div>
                  <Label className="text-xs font-semibold text-gray-700">Owner / Authorized Person Name *</Label>
                  <Input
                    value={form.ownerName}
                    onChange={(e) => updateField("ownerName", e.target.value)}
                    placeholder="Full name as on PAN card"
                    className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11"
                  />
                </div>
                <div>
                  <Label className="text-xs font-semibold text-gray-700">10-Digit Mobile Number *</Label>
                  <Input
                    type="tel"
                    maxLength={10}
                    value={form.phone}
                    onChange={(e) => updateField("phone", e.target.value.replace(/\D/g, "").slice(0, 10))}
                    placeholder="10-digit mobile number"
                    className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11 font-mono"
                  />
                </div>
                <div>
                  <Label className="text-xs font-semibold text-gray-700">Official Business Email</Label>
                  <Input
                    type="email"
                    value={form.email}
                    onChange={(e) => updateField("email", e.target.value)}
                    placeholder="owner@yourrestaurant.in"
                    className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11"
                  />
                </div>

                {/* Interactive Outlet Location Map */}
                <div className="sm:col-span-2 space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-semibold text-gray-700 flex items-center gap-1.5">
                      <MapPin className="size-3.5 text-[#E23744]" />
                      <span>Outlet Entrance &amp; Dispatch Map Pin</span>
                    </Label>
                    <button
                      type="button"
                      onClick={() => setShowManualCoords(!showManualCoords)}
                      className="text-[11px] text-gray-400 hover:text-gray-600 underline cursor-pointer"
                    >
                      {showManualCoords ? "Hide Manual Coordinates" : "Manual Lat/Lng"}
                    </button>
                  </div>

                  <PartnerLocationMap
                    pinLat={form.lat && Number.isFinite(Number(form.lat)) ? Number(form.lat) : null}
                    pinLng={form.lng && Number.isFinite(Number(form.lng)) ? Number(form.lng) : null}
                    lockAnchor={false}
                    maxRadiusKm={1}
                    onLocationChange={(loc) => {
                      updateField("lat", String(loc.lat));
                      updateField("lng", String(loc.lng));
                      if (loc.source === "search" || loc.source === "gps") {
                        if (loc.city) updateField("city", loc.city);
                        if (loc.pincode) updateField("pincode", loc.pincode);
                        if (loc.address && (!form.address || form.address === autoFilledAddressRef.current)) {
                          autoFilledAddressRef.current = loc.address;
                          updateField("address", loc.address);
                        }
                      } else {
                        if (loc.city && !form.city) updateField("city", loc.city);
                        if (loc.pincode && !form.pincode) updateField("pincode", loc.pincode);
                        if (loc.address && !form.address) {
                          autoFilledAddressRef.current = loc.address;
                          updateField("address", loc.address);
                        }
                      }
                    }}
                    onResetAnchor={() => {
                      updateField("lat", "");
                      updateField("lng", "");
                    }}
                  />

                  {showManualCoords && (
                    <div className="mt-2 grid grid-cols-2 gap-2 p-3 bg-gray-50 rounded-xl border border-gray-200">
                      <div>
                        <Label className="text-[11px] text-gray-500">Latitude</Label>
                        <Input
                          value={form.lat}
                          onChange={(e) => updateField("lat", e.target.value)}
                          placeholder="Latitude"
                          className="mt-0.5 bg-white border-gray-300 text-gray-900 text-xs font-mono h-9"
                        />
                      </div>
                      <div>
                        <Label className="text-[11px] text-gray-500">Longitude</Label>
                        <Input
                          value={form.lng}
                          onChange={(e) => updateField("lng", e.target.value)}
                          placeholder="Longitude"
                          className="mt-0.5 bg-white border-gray-300 text-gray-900 text-xs font-mono h-9"
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="sm:col-span-2">
                  <Label className="text-xs font-semibold text-gray-700">Complete Outlet Street Address *</Label>
                  <Input
                    value={form.address}
                    onChange={(e) => updateField("address", e.target.value)}
                    placeholder="Shop/Building No., Street, Area"
                    className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11"
                  />
                </div>
                <div>
                  <Label className="text-xs font-semibold text-gray-700">City / Town *</Label>
                  <Input
                    value={form.city}
                    onChange={(e) => updateField("city", e.target.value)}
                    placeholder="City or Town name"
                    className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11"
                  />
                </div>
                <div>
                  <Label className="text-xs font-semibold text-gray-700">6-Digit Pincode *</Label>
                  <Input
                    maxLength={6}
                    value={form.pincode}
                    onChange={(e) => updateField("pincode", e.target.value.replace(/\D/g, "").slice(0, 6))}
                    placeholder="6-digit pincode"
                    className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11 font-mono"
                  />
                </div>

                <div>
                  <Label className="text-xs font-semibold text-gray-700">Primary Cuisines</Label>
                  <Input
                    value={form.cuisine}
                    onChange={(e) => updateField("cuisine", e.target.value)}
                    placeholder="North Indian, Biryani, Chinese"
                    className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11"
                  />
                </div>
                <div>
                  <Label className="text-xs font-semibold text-gray-700">Kitchen Category</Label>
                  <select
                    value={form.diet}
                    onChange={(e) => updateField("diet", e.target.value)}
                    className="mt-1 w-full h-11 rounded-md bg-white border border-gray-300 px-3 text-xs sm:text-sm text-gray-900 focus:border-[#E23744] focus:outline-none"
                  >
                    <option value="NONVEG">Both Veg &amp; Non-Veg</option>
                    <option value="VEG">Pure Veg Only</option>
                  </select>
                </div>
              </div>

              {/* Services Offered Selection */}
              <div className="rounded-2xl border border-gray-200 bg-gray-50/70 p-4 space-y-2">
                <div className="text-xs font-bold text-gray-900">Services Offered</div>
                <div className="grid grid-cols-3 gap-3 text-xs">
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={form.hasDelivery}
                      onChange={(e) => updateField("hasDelivery", e.target.checked)}
                      className="size-4 rounded border-gray-300 text-[#E23744] focus:ring-[#E23744]"
                    />
                    <span>Online Delivery</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={form.hasDining}
                      onChange={(e) => updateField("hasDining", e.target.checked)}
                      className="size-4 rounded border-gray-300 text-[#E23744] focus:ring-[#E23744]"
                    />
                    <span>Dine-In Table Booking</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={form.hasTakeaway}
                      onChange={(e) => updateField("hasTakeaway", e.target.checked)}
                      className="size-4 rounded border-gray-300 text-[#E23744] focus:ring-[#E23744]"
                    />
                    <span>Takeaway / Pickup</span>
                  </label>
                </div>
              </div>

              <div className="pt-4 flex justify-end">
                <Button
                  type="button"
                  onClick={handleProceedToStep2}
                  className="bg-[#E23744] hover:bg-[#d32f2f] text-white font-bold px-8 h-12 rounded-xl flex items-center gap-2 shadow-md shadow-red-500/20 cursor-pointer"
                >
                  <span>Continue to Step 2</span>
                  <ArrowRight className="size-4" />
                </Button>
              </div>
            </div>
          )}

          {/* STEP 2: LEGAL DOCUMENTS & TAX COMPLIANCE */}
          {step === 2 && (
            <div className="space-y-6">
              <div className="border-b border-gray-100 pb-3">
                <h2 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                  <FileCheck className="size-5 text-[#E23744]" />
                  <span>Step 2: FSSAI License, PAN Card &amp; GST Compliance</span>
                </h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  Enter your 14-digit FSSAI license and 10-character PAN card. GST is optional for turnover &lt; ₹20L.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-semibold text-gray-700">14-Digit FSSAI License Number *</Label>
                    <a
                      href="https://foscos.fssai.gov.in"
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] text-[#E23744] hover:underline"
                    >
                      Apply on FoSCoS
                    </a>
                  </div>
                  <Input
                    maxLength={14}
                    value={form.fssaiNumber}
                    onChange={(e) => updateField("fssaiNumber", e.target.value.replace(/\D/g, "").slice(0, 14))}
                    placeholder="10020011000123"
                    className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11 font-mono"
                  />
                </div>
                <div>
                  <Label className="text-xs font-semibold text-gray-700">FSSAI Valid Until *</Label>
                  <Input
                    type="date"
                    value={form.fssaiExpiryDate}
                    onChange={(e) => updateField("fssaiExpiryDate", e.target.value)}
                    className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11"
                  />
                  <div className="text-[10px] text-gray-500 mt-0.5">
                    Enter the actual FSSAI certificate expiry before submitting for review.
                  </div>
                </div>

                <div>
                  <Label className="text-xs font-semibold text-gray-700">10-Character PAN Card Number *</Label>
                  <Input
                    maxLength={10}
                    value={form.pan}
                    onChange={(e) => updateField("pan", e.target.value.toUpperCase().slice(0, 10))}
                    placeholder="ABCDE1234F"
                    className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11 font-mono uppercase"
                  />
                </div>
                <div>
                  <Label className="text-xs font-semibold text-gray-700">Name on PAN Card *</Label>
                  <Input
                    value={form.panName}
                    onChange={(e) => updateField("panName", e.target.value)}
                    placeholder="Owner or Business Legal Name"
                    className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11"
                  />
                </div>
              </div>

              {/* Document Upload Pointers */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <label className="flex items-center gap-3 rounded-2xl border border-dashed border-gray-300 p-3 bg-gray-50/50 hover:bg-gray-100/50 transition cursor-pointer">
                  <FileText className="size-5 text-[#E23744] shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-gray-800">Attach FSSAI Certificate</div>
                    <div className="text-[10px] text-gray-500 truncate">
                      {form.fssaiDocName || "Upload Photo / PDF (Optional)"}
                    </div>
                  </div>
                  <input
                    type="file"
                    accept="image/*,.pdf"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      if (file.size > 512 * 1024) {
                        setError("File size exceeds 512 KB limit. Please upload a smaller photo or PDF.");
                        return;
                      }
                      const reader = new FileReader();
                      reader.onload = () => {
                        const dataUrl = String(reader.result || "");
                        setForm((prev) => ({
                          ...prev,
                          fssaiDocName: file.name,
                          fssaiDocDataUrl: dataUrl,
                          fssaiDocType: file.type || "application/pdf",
                        }));
                        setError(null);
                      };
                      reader.readAsDataURL(file);
                    }}
                  />
                </label>

                <label className="flex items-center gap-3 rounded-2xl border border-dashed border-gray-300 p-3 bg-gray-50/50 hover:bg-gray-100/50 transition cursor-pointer">
                  <FileText className="size-5 text-blue-600 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-gray-800">Attach PAN Card Copy</div>
                    <div className="text-[10px] text-gray-500 truncate">
                      {form.panDocName || "Upload Photo / PDF (Optional)"}
                    </div>
                  </div>
                  <input
                    type="file"
                    accept="image/*,.pdf"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      if (file.size > 512 * 1024) {
                        setError("File size exceeds 512 KB limit. Please upload a smaller photo or PDF.");
                        return;
                      }
                      const reader = new FileReader();
                      reader.onload = () => {
                        const dataUrl = String(reader.result || "");
                        setForm((prev) => ({
                          ...prev,
                          panDocName: file.name,
                          panDocDataUrl: dataUrl,
                          panDocType: file.type || "application/pdf",
                        }));
                        setError(null);
                      };
                      reader.readAsDataURL(file);
                    }}
                  />
                </label>
              </div>

              {/* GST OPTIONAL SECTION */}
              <div className="rounded-2xl border border-gray-200 bg-gray-50 p-4 space-y-3">
                <label className="flex items-start gap-3 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={hasGst}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setHasGst(checked);
                      if (!checked) updateField("gstin", "");
                    }}
                    className="mt-0.5 size-4 rounded border-gray-300 text-[#E23744] focus:ring-[#E23744]"
                  />
                  <div>
                    <div className="text-xs font-bold text-gray-900">
                      My restaurant is GST registered (Have a 15-digit GSTIN)
                    </div>
                    <div className="text-[11px] text-gray-500 mt-0.5">
                      Untick if your turnover is under ₹20 Lakhs — onboarding proceeds automatically without GST.
                    </div>
                  </div>
                </label>

                {hasGst ? (
                  <div className="pt-2">
                    <Label className="text-xs font-semibold text-gray-700">15-Character Business GSTIN *</Label>
                    <Input
                      maxLength={15}
                      value={form.gstin}
                      onChange={(e) => updateField("gstin", e.target.value.toUpperCase().slice(0, 15))}
                      placeholder="18AABCU9603R1ZM"
                      className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11 font-mono uppercase"
                    />
                  </div>
                ) : (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 flex items-center gap-2">
                    <CheckCircle2 className="size-4 text-emerald-600 shrink-0" />
                    <span>
                      Automatic Non-GST Onboarding Active — Platform remits 5% restaurant GST under Section 9(5) CGST; no GSTIN required.
                    </span>
                  </div>
                )}
              </div>

              <div className="pt-4 flex items-center justify-between">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setStep(1)}
                  className="border-gray-300 bg-white text-gray-700 hover:bg-gray-50 h-11 px-6 rounded-xl font-semibold cursor-pointer"
                >
                  Back
                </Button>
                <Button
                  type="button"
                  onClick={() => {
                    if (validateStep2()) setStep(3);
                  }}
                  className="bg-[#E23744] hover:bg-[#d32f2f] text-white font-bold px-8 h-12 rounded-xl flex items-center gap-2 shadow-md shadow-red-500/20 cursor-pointer"
                >
                  <span>Continue to Step 3</span>
                  <ArrowRight className="size-4" />
                </Button>
              </div>
            </div>
          )}

          {/* STEP 3: BANK DETAILS & STATUTORY AGREEMENT */}
          {step === 3 && (
            <div className="space-y-6">
              <div className="border-b border-gray-100 pb-3">
                <h2 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                  <Banknote className="size-5 text-[#E23744]" />
                  <span>Step 3: Settlement Bank Account for Daily Payouts</span>
                </h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  Enter your settlement bank account details for automated daily T+1 IMPS/NEFT transfers.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <Label className="text-xs font-semibold text-gray-700">Account Holder Legal Name *</Label>
                  <Input
                    value={form.holder}
                    onChange={(e) => updateField("holder", e.target.value)}
                    placeholder="Matches PAN card name"
                    className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11"
                  />
                </div>
                <div>
                  <Label className="text-xs font-semibold text-gray-700">Bank Name</Label>
                  <Input
                    value={form.bankName}
                    onChange={(e) => updateField("bankName", e.target.value)}
                    placeholder="State Bank of India / HDFC Bank / ICICI"
                    className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11"
                  />
                </div>
                <div>
                  <Label className="text-xs font-semibold text-gray-700">Bank Account Number *</Label>
                  <Input
                    value={form.bankAccount}
                    onChange={(e) => updateField("bankAccount", e.target.value.replace(/\D/g, ""))}
                    placeholder="Enter Bank Account Number"
                    className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11 font-mono"
                  />
                </div>
                <div>
                  <Label className="text-xs font-semibold text-gray-700">Confirm Bank Account Number *</Label>
                  <Input
                    value={form.confirmBankAccount}
                    onChange={(e) => updateField("confirmBankAccount", e.target.value.replace(/\D/g, ""))}
                    placeholder="Re-enter Bank Account Number"
                    className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11 font-mono"
                  />
                </div>
                <div>
                  <Label className="text-xs font-semibold text-gray-700">11-Character Bank IFSC Code *</Label>
                  <Input
                    maxLength={11}
                    value={form.bankIfsc}
                    onChange={(e) => {
                      const val = e.target.value.toUpperCase().slice(0, 11);
                      const prevResolved = resolveBankFromIfsc(form.bankIfsc);
                      const nextResolved = val.length >= 4 ? resolveBankFromIfsc(val) : "";
                      updateField("bankIfsc", val);
                      if (!form.bankName || form.bankName === prevResolved) {
                        updateField("bankName", nextResolved);
                      }
                    }}
                    placeholder="SBIN0001234"
                    className="mt-1 bg-white border-gray-300 text-gray-900 focus:border-[#E23744] h-11 font-mono uppercase"
                  />
                </div>
                <div>
                  <Label className="text-xs font-semibold text-gray-700">Account Type</Label>
                  <select
                    value={form.accountType}
                    onChange={(e) => updateField("accountType", e.target.value)}
                    className="mt-1 w-full h-11 rounded-md bg-white border border-gray-300 px-3 text-xs sm:text-sm text-gray-900 focus:border-[#E23744] focus:outline-none"
                  >
                    <option value="CURRENT">Current Account (Recommended for Business)</option>
                    <option value="SAVINGS">Savings Account</option>
                  </select>
                </div>
              </div>

              {/* Bank Proof Attachment */}
              <label className="flex items-center gap-3 rounded-2xl border border-dashed border-gray-300 p-3 bg-gray-50/50 hover:bg-gray-100/50 transition cursor-pointer">
                <FileText className="size-5 text-emerald-600 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-xs text-gray-800">Attach Cancelled Cheque / Bank Passbook</div>
                  <div className="text-[10px] text-gray-500 truncate">
                    {form.bankDocName || "Upload Cancelled Cheque / Passbook Photo or PDF (Optional)"}
                  </div>
                </div>
                <input
                  type="file"
                  accept="image/*,.pdf"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    if (file.size > 512 * 1024) {
                      setError("File size exceeds 512 KB limit. Please upload a smaller photo or PDF.");
                      return;
                    }
                    const reader = new FileReader();
                    reader.onload = () => {
                      const dataUrl = String(reader.result || "");
                      setForm((prev) => ({
                        ...prev,
                        bankDocName: file.name,
                        bankDocDataUrl: dataUrl,
                        bankDocType: file.type || "application/pdf",
                      }));
                      setError(null);
                    };
                    reader.readAsDataURL(file);
                  }}
                />
              </label>

              {/* Statutory Partner Agreement Clickwrap */}
              <div className="rounded-2xl border border-gray-200 bg-gray-50 p-4 space-y-3 text-xs text-gray-700">
                <div className="font-bold text-gray-900 flex items-center gap-2">
                  <ShieldCheck className="size-4 text-emerald-600" />
                  <span>Partner Agreement &amp; Settlement Terms</span>
                </div>
                <div className="space-y-2 text-[11px] text-gray-600">
                  <div className="flex items-start gap-2">
                    <span className="font-bold text-gray-900 min-w-[120px]">Payouts:</span>
                    <span>Settled to your verified bank account on a T+1 cycle after order completion.</span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="font-bold text-gray-900 min-w-[120px]">Commission:</span>
                    <span>Standard delivery commission is {stdDeliveryPct}% (+ 18% GST) and dine-in / takeaway is {dineInPct}, unless otherwise agreed for your outlet, plus applicable payment gateway fees on online orders.</span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="font-bold text-gray-900 min-w-[120px]">Dine-In:</span>
                    <span>Table orders and bookings are prepared and served by restaurant staff.</span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="font-bold text-gray-900 min-w-[120px]">GST Compliance:</span>
                    <span>Orderkingpay collects and remits 5% restaurant GST under Section 9(5) CGST.</span>
                  </div>
                </div>

                <label className="flex items-start gap-3 pt-2 cursor-pointer select-none border-t border-gray-200">
                  <input
                    type="checkbox"
                    checked={acceptTerms}
                    onChange={(e) => setAcceptTerms(e.target.checked)}
                    className="mt-0.5 size-4 rounded border-gray-300 text-[#E23744] focus:ring-[#E23744]"
                  />
                  <span className="text-xs text-gray-800 font-medium leading-relaxed">
                    I confirm that the FSSAI license, PAN card, outlet address, and settlement bank account details above are accurate and accept the OrderKing Restaurant Partner Agreement.
                  </span>
                </label>
              </div>

              <div className="pt-4 flex items-center justify-between">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setStep(2)}
                  className="border-gray-300 bg-white text-gray-700 hover:bg-gray-50 h-11 px-6 rounded-xl font-semibold cursor-pointer"
                >
                  Back
                </Button>
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCompleteOnboarding()}
                  className="bg-[#E23744] hover:bg-[#d32f2f] text-white font-bold px-8 h-12 rounded-xl flex items-center gap-2 shadow-lg shadow-red-500/25 cursor-pointer"
                >
                  {busy ? <RefreshCw className="size-4 animate-spin" /> : <ShieldCheck className="size-5" />}
                  <span>{busy ? "Submitting Details..." : "Submit for Verification"}</span>
                </Button>
              </div>
            </div>
          )}
        </Card>
      </div>
    </main>

    {/* 3. Statutory Footer */}
    <footer className="bg-white py-6 border-t border-gray-200 text-xs text-gray-500">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <OrderKingMark className="size-5" />
          <span className="font-bold text-gray-900">OrderKing Restaurant Partner Network</span>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-6 text-gray-500 text-xs">
          <Link to="/terms" className="hover:text-gray-900 transition-colors">Terms of Service</Link>
          <Link to="/privacy" className="hover:text-gray-900 transition-colors">Privacy Policy</Link>
          <a href="mailto:partners@orderkingpay.com" className="hover:text-gray-900 transition-colors">Partner Support</a>
          <span>© {new Date().getFullYear()} OrderKing Partner</span>
        </div>
      </div>
    </footer>
  </div>
);
}
