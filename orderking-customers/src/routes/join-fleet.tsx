import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import {
  Bike,
  Zap,
  ShieldCheck,
  CheckCircle,
  Coins,
  ArrowRight,
  PhoneCall,
  Mail,
  MapPin,
  Clock,
  Sparkles,
  Award,
  Smartphone,
  ExternalLink,
} from "lucide-react";
import { CustomerShell } from "@/components/market/shell";
import { toast } from "sonner";
import { AppErrorComponent } from "@/lib/error-component";
import { createServerFn } from "@tanstack/react-start";
import { getSql } from "@/lib/db";

export const submitRiderApplicationFn = createServerFn({ method: "POST" })
  .validator((d: {
    fullName: string;
    phoneNumber: string;
    city: string;
    vehicleType: string;
    idNumber: string;
    upiId: string;
    emergencyContactName: string;
    emergencyContactPhone: string;
  }) => d)
  .handler(async ({ data }) => {
    const cleanPhone = data.phoneNumber.replace(/\D/g, "").replace(/^(?:91|0)(?=\d{10}$)/, "").slice(0, 10);
    if (!/^[6-9]\d{9}$/.test(cleanPhone)) {
      throw new Error("Please enter a valid 10-digit Indian mobile number.");
    }
    const sql = await getSql();
    const existing = await sql<{ id: string }>`
      SELECT id FROM riders WHERE phone = ${cleanPhone} LIMIT 1
    `;
    const applicationId = existing[0]?.id || `RIDER-${crypto.randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase()}`;
    const citySlug = data.city.toLowerCase().replace(/[^a-z0-9]+/g, "_");
    const notes = `Applied via Web | City: ${data.city} | Vehicle: ${data.vehicleType}`;

    if (existing[0]?.id) {
      await sql`
        UPDATE riders SET
          full_name = ${data.fullName.trim()},
          vehicle_type = ${data.vehicleType},
          licence_number = COALESCE(NULLIF(${data.idNumber.trim()}, ''), licence_number),
          payout_upi = COALESCE(NULLIF(${data.upiId.trim()}, ''), payout_upi),
          emergency_name = COALESCE(NULLIF(${data.emergencyContactName.trim()}, ''), emergency_name),
          emergency_phone = COALESCE(NULLIF(${data.emergencyContactPhone.trim()}, ''), emergency_phone),
          availability_notes = ${notes},
          updated_at = NOW()
        WHERE id = ${applicationId}
      `;
    } else {
      await sql`
        INSERT INTO riders (
          id, full_name, phone, city_id, vehicle_type, licence_number,
          payout_upi, emergency_name, emergency_phone, availability_notes,
          status, kyc_status, data_mode, created_at, updated_at
        ) VALUES (
          ${applicationId}, ${data.fullName.trim()}, ${cleanPhone}, ${citySlug}, ${data.vehicleType},
          ${data.idNumber.trim() || null}, ${data.upiId.trim() || null},
          ${data.emergencyContactName.trim() || null}, ${data.emergencyContactPhone.trim() || null},
          ${notes}, 'APPLIED', 'PENDING', 'LIVE', NOW(), NOW()
        )
      `;
    }
    return { success: true, applicationId };
  });

export const Route = createFileRoute("/join-fleet")({
  component: JoinFleetPage,
  errorComponent: AppErrorComponent,
});

export function JoinFleetPage() {
  const [fullName, setFullName] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [city, setCity] = useState("Karimganj");
  const [vehicleType, setVehicleType] = useState<"EV_SCOOTER" | "PETROL_BIKE" | "CYCLE">("EV_SCOOTER");
  const [idNumber, setIdNumber] = useState("");
  const [upiId, setUpiId] = useState("");
  const [emergencyContactName, setEmergencyContactName] = useState("");
  const [emergencyContactPhone, setEmergencyContactPhone] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submittedSuccess, setSubmittedSuccess] = useState(false);
  const [applicationId, setApplicationId] = useState("");

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName.trim() || !phoneNumber.trim()) {
      toast.error("Please enter your full legal name and phone number.");
      return;
    }
    if (emergencyContactPhone && !/^[6-9]\d{9}$/.test(emergencyContactPhone.trim().replace(/\D/g, ""))) {
      toast.error("Please enter a valid 10-digit Indian emergency contact phone number.");
      return;
    }

    setIsSubmitting(true);
    try {
      const vehicleDesc =
        vehicleType === "EV_SCOOTER"
          ? "Electric 2-Wheeler (EV Fleet)"
          : vehicleType === "PETROL_BIKE"
          ? "Motorized 2-Wheeler (Motorcycle/Scooter)"
          : "Bicycle / Eco-Delivery";

      const note = `City: ${city} | Vehicle: ${vehicleDesc} | ID/DL: ${idNumber.trim() || "Provided at Hub"} | UPI: ${upiId.trim() || "To be verified at hub"} | EmergencyContact: ${emergencyContactName.trim() || "Next of Kin"} (${emergencyContactPhone.trim() || "On File"})`;

      const res = await submitRiderApplicationFn({
        data: {
          fullName: fullName.trim(),
          phoneNumber: phoneNumber.trim(),
          city,
          vehicleType,
          idNumber: idNumber.trim(),
          upiId: upiId.trim(),
          emergencyContactName: emergencyContactName.trim(),
          emergencyContactPhone: emergencyContactPhone.trim(),
        },
      });

      if (res?.applicationId) {
        setApplicationId(res.applicationId);
      }
      setSubmittedSuccess(true);
      toast.success("Rider onboarding submitted. Verification in progress.");
    } catch (err: any) {
      console.warn("Rider onboarding submission error:", err);
      setSubmittedSuccess(false);
      toast.error(err?.message || "Failed to submit rider application. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <CustomerShell>
      <div className="min-h-screen bg-stone-950 px-4 py-8 pb-32 text-white">
        <div className="mx-auto max-w-4xl space-y-8">
          {/* Header Banner */}
          <div className="relative overflow-hidden rounded-3xl border border-emerald-500/30 bg-gradient-to-br from-stone-900 via-stone-900/90 to-emerald-950/40 p-6 sm:p-10 shadow-2xl">
            <div className="pointer-events-none absolute -right-16 -top-16 size-56 rounded-full bg-emerald-500/10 blur-3xl" />
            <div className="relative space-y-3">
              <div className="inline-flex items-center gap-2 rounded-full border border-emerald-400/40 bg-emerald-500/10 px-3.5 py-1 text-xs font-black text-emerald-400">
                <Zap className="size-3.5 fill-emerald-400" />
                Official OrderKing Rider Partner Portal
              </div>
              <h1 className="text-2xl sm:text-4xl font-black tracking-tight text-white">
                Join Our Delivery Fleet
              </h1>
              <p className="max-w-2xl text-xs sm:text-sm text-zinc-300 leading-relaxed">
                Deliver with your EV scooter, motorcycle, or bicycle on OrderKing. Scheduled UPI payout settlements, itemized trip earnings, and social security onboarding under the Code on Social Security 2020.
              </p>
              <div className="flex flex-wrap gap-2 pt-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/90 px-3 py-1 text-[11px] font-bold text-zinc-300">
                  <Coins className="size-3.5 text-orange-400" />
                  Itemized Per-Trip Payouts
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/90 px-3 py-1 text-[11px] font-bold text-zinc-300">
                  <Clock className="size-3.5 text-emerald-400" />
                  Flexible Shift Hours
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/90 px-3 py-1 text-[11px] font-bold text-zinc-300">
                  <ShieldCheck className="size-3.5 text-blue-400" />
                  Code on Social Security 2020
                </span>
              </div>
            </div>
          </div>

          {/* Form and Benefits Grid */}
          <div className="grid gap-8 lg:grid-cols-12">
            {/* Onboarding Registration Form */}
            <div className="lg:col-span-7">
              {submittedSuccess ? (
                <div className="rounded-3xl border border-emerald-500/40 bg-zinc-900/80 p-8 text-center space-y-4 shadow-xl">
                  <div className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-emerald-500/20 text-emerald-400">
                    <CheckCircle className="size-8" />
                  </div>
                  <h2 className="text-xl font-black text-white">Onboarding Application Submitted!</h2>
                  <p className="text-xs text-zinc-300 max-w-md mx-auto leading-relaxed">
                    Thank you, <strong>{fullName}</strong>. Your rider partner profile has been registered in the OrderKing Fleet database with status <strong>RECEIVED</strong>.
                  </p>
                  {applicationId && (
                    <p className="text-[11px] font-mono text-emerald-400 bg-emerald-950/40 border border-emerald-800/40 rounded-xl py-2 px-3 inline-block">
                      Fleet Registration ID: {applicationId}
                    </p>
                  )}
                  <div className="pt-4 border-t border-zinc-800 space-y-3">
                    <p className="text-xs text-zinc-400">Next Step: Verification &amp; Bag Handover at Local Dispatch Hub</p>
                    <div className="flex flex-col sm:flex-row gap-2 justify-center">
                      <Link
                        to="/support"
                        className="inline-flex items-center justify-center gap-2 rounded-xl bg-white px-5 py-2.5 text-xs font-black text-black hover:bg-zinc-200 transition"
                      >
                        Track Application Status <ArrowRight className="size-3.5" />
                      </Link>
                      <button
                        type="button"
                        onClick={() => setSubmittedSuccess(false)}
                        className="inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-800 px-5 py-2.5 text-xs font-bold text-zinc-300 hover:text-white transition"
                      >
                        Register Another Vehicle / Partner
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <form
                  onSubmit={handleRegister}
                  className="rounded-3xl border border-zinc-800 bg-zinc-900/60 p-6 sm:p-8 space-y-5 shadow-xl"
                >
                  <div className="border-b border-zinc-800 pb-3">
                    <h2 className="text-lg font-black text-white flex items-center gap-2">
                      <Bike className="size-5 text-emerald-400" />
                      Partner Registration Form
                    </h2>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      Direct onboarding into the OrderKing Dispatch &amp; ATS system
                    </p>
                  </div>

                  <div className="space-y-4">
                    <div>
                      <label className="text-xs font-bold text-zinc-300 block mb-1">
                        Full Legal Name (as per Aadhaar / DL) *
                      </label>
                      <input
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="Full name as per Aadhaar / DL"
                        className="w-full bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-xs text-white outline-none focus:border-emerald-400 transition"
                      />
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="text-xs font-bold text-zinc-300 block mb-1">
                          Mobile Number (WhatsApp linked) *
                        </label>
                        <input
                          type="tel"
                          required
                          value={phoneNumber}
                          onChange={(e) => setPhoneNumber(e.target.value)}
                          placeholder="10-digit WhatsApp mobile number"
                          className="w-full bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-xs text-white outline-none focus:border-emerald-400 transition"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-bold text-zinc-300 block mb-1">
                          Delivery City *
                        </label>
                        <select
                          value={city}
                          onChange={(e) => setCity(e.target.value)}
                          className="w-full bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-xs text-white outline-none focus:border-emerald-400 transition"
                        >
                          <option value="Karimganj">Karimganj</option>
                          <option value="Silchar">Silchar (788001)</option>
                          <option value="Hailakandi">Hailakandi (788151)</option>
                          <option value="Badarpur">Badarpur (788806)</option>
                          <option value="Guwahati">Guwahati (781001)</option>
                          <option value="Other Regional Hub">Other Regional Hub</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="text-xs font-bold text-zinc-300 block mb-1">
                        Vehicle Type
                      </label>
                      <div className="grid grid-cols-3 gap-2">
                        <button
                          type="button"
                          onClick={() => setVehicleType("EV_SCOOTER")}
                          className={`p-3 rounded-xl border text-center transition flex flex-col items-center gap-1 ${
                            vehicleType === "EV_SCOOTER"
                              ? "border-emerald-400 bg-emerald-500/15 text-white"
                              : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-white"
                          }`}
                        >
                          <Zap className="size-4 text-emerald-400" />
                          <span className="text-[11px] font-black">EV Scooter</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setVehicleType("PETROL_BIKE")}
                          className={`p-3 rounded-xl border text-center transition flex flex-col items-center gap-1 ${
                            vehicleType === "PETROL_BIKE"
                              ? "border-emerald-400 bg-emerald-500/15 text-white"
                              : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-white"
                          }`}
                        >
                          <Bike className="size-4 text-orange-400" />
                          <span className="text-[11px] font-black">Petrol 2W</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setVehicleType("CYCLE")}
                          className={`p-3 rounded-xl border text-center transition flex flex-col items-center gap-1 ${
                            vehicleType === "CYCLE"
                              ? "border-emerald-400 bg-emerald-500/15 text-white"
                              : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-white"
                          }`}
                        >
                          <Sparkles className="size-4 text-sky-400" />
                          <span className="text-[11px] font-black">Bicycle</span>
                        </button>
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="text-xs font-bold text-zinc-300 block mb-1">
                          Driving Licence / Aadhaar No. (Optional)
                        </label>
                        <input
                          type="text"
                          value={idNumber}
                          onChange={(e) => setIdNumber(e.target.value)}
                          placeholder="DL-XXXXXXXXXXXX"
                          className="w-full bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-xs text-white outline-none focus:border-emerald-400 transition"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-bold text-zinc-300 block mb-1">
                          UPI ID for Daily Payouts
                        </label>
                        <input
                          type="text"
                          value={upiId}
                          onChange={(e) => setUpiId(e.target.value)}
                          placeholder="yourname@oksbi"
                          className="w-full bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-xs text-white outline-none focus:border-emerald-400 transition"
                        />
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2 pt-1 border-t border-zinc-800/80">
                      <div>
                        <label className="text-xs font-bold text-zinc-300 block mb-1">
                          Emergency Contact Name (Next of Kin)
                        </label>
                        <input
                          type="text"
                          value={emergencyContactName}
                          onChange={(e) => setEmergencyContactName(e.target.value)}
                          placeholder="Next of kin full name"
                          className="w-full bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-xs text-white outline-none focus:border-emerald-400 transition"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-bold text-zinc-300 block mb-1">
                          Emergency Contact Mobile (10-digits)
                        </label>
                        <input
                          type="tel"
                          maxLength={10}
                          value={emergencyContactPhone}
                          onChange={(e) => setEmergencyContactPhone(e.target.value.replace(/\D/g, ""))}
                          placeholder="10-digit emergency mobile"
                          className="w-full bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-xs text-white outline-none focus:border-emerald-400 transition font-mono"
                        />
                      </div>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="w-full py-3.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-black font-black text-sm transition shadow-lg shadow-emerald-500/20 active:scale-[0.99] flex items-center justify-center gap-2"
                  >
                    {isSubmitting ? (
                      "Registering with Fleet..."
                    ) : (
                      <>
                        Complete Fleet Registration <ArrowRight className="size-4" />
                      </>
                    )}
                  </button>

                  <p className="text-[11px] text-zinc-500 text-center">
                    Your application is saved directly for review by our fleet onboarding team.
                  </p>
                </form>
              )}
            </div>

            {/* Benefits & Fleet Highlights */}
            <div className="lg:col-span-5 space-y-4">
              <div className="rounded-3xl border border-zinc-800 bg-zinc-900/50 p-6 space-y-4">
                <h3 className="text-sm font-black text-white flex items-center gap-2">
                  <Award className="size-4 text-orange-400" />
                  Delivery Partner Details
                </h3>
                <ul className="space-y-3 text-xs text-zinc-300">
                  <li className="flex items-start gap-2.5">
                    <CheckCircle className="size-4 shrink-0 text-emerald-400 mt-0.5" />
                    <span><strong>Scheduled &amp; Early Payouts:</strong> Direct UPI or bank transfer with itemized trip statements.</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <CheckCircle className="size-4 shrink-0 text-emerald-400 mt-0.5" />
                    <span><strong>Distance &amp; Wait Pay:</strong> Base trip pay plus per-km distance pay and 100% customer tips.</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <CheckCircle className="size-4 shrink-0 text-emerald-400 mt-0.5" />
                    <span><strong>Statutory Onboarding:</strong> Registered under the Code on Social Security, 2020 upon KYC activation.</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <CheckCircle className="size-4 shrink-0 text-emerald-400 mt-0.5" />
                    <span><strong>Delivery Gear:</strong> Insulated delivery bag and safety kit issued at hub onboarding.</span>
                  </li>
                </ul>
              </div>

              <div className="rounded-3xl border border-zinc-800 bg-zinc-900/40 p-6 space-y-3">
                <div className="flex items-center gap-2 text-sky-400">
                  <Smartphone className="size-5" />
                  <h4 className="text-xs font-black uppercase tracking-wider text-white">OrderKing Rider Portal</h4>
                </div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Already registered? Open the OrderKing Rider Portal to go online and accept deliveries.
                </p>
                <div className="pt-2">
                  <a
                    href="https://rider.orderkingpay.com"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-black text-emerald-400 hover:text-emerald-300 transition"
                  >
                    Open Rider Partner Portal <ExternalLink className="size-3.5" />
                  </a>
                </div>
              </div>

              <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950 p-4 flex items-center justify-between text-xs text-zinc-400">
                <span className="flex items-center gap-2">
                  <Mail className="size-4 text-emerald-400" />
                  Fleet Support Desk
                </span>
                <a href="mailto:support@orderkingpay.com" className="font-mono font-bold text-white hover:text-emerald-400 transition">support@orderkingpay.com</a>
              </div>
            </div>
          </div>
        </div>
      </div>
    </CustomerShell>
  );
}
