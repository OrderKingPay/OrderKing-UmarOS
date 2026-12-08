import { createFileRoute, Link } from "@tanstack/react-router";
import { AppShell } from "@/components/rider/app-shell";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { ArrowLeft, Database, Lock, ShieldCheck, UserCheck } from "lucide-react";

export const Route = createFileRoute("/privacy")({
  component: DeliveryPartnerPrivacyPage,
});

export function DeliveryPartnerPrivacyPage() {
  const { user } = useCurrentUserState();

  const content = (
    <div className="mx-auto max-w-2xl px-4 py-6 space-y-4 text-foreground font-sans">
      <div className="flex items-center gap-3">
        <Link
          to={user ? "/" : "/login"}
          className="flex size-9 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground hover:text-foreground transition"
        >
          <ArrowLeft className="size-4" />
        </Link>
        <div>
          <h1 className="text-xl font-black text-foreground">Privacy Policy</h1>
          <p className="text-xs text-muted-foreground">DPDP Act, 2023</p>
        </div>
      </div>

      <div className="rounded-2xl border border-border bg-card p-5 space-y-4 text-xs text-muted-foreground leading-relaxed">
        <div className="border-b border-border pb-3">
          <div className="flex items-center gap-2 text-primary font-bold text-sm">
            <ShieldCheck className="size-4" />
            <span>1. Data Fiduciary</span>
          </div>
          <p className="mt-1.5">
            Orderkingpay processes rider data under the Digital Personal Data Protection Act, 2023 and applicable Indian tax and telecom laws.
          </p>
        </div>

        <div className="border-b border-border pb-3">
          <div className="flex items-center gap-2 text-primary font-bold text-sm">
            <Database className="size-4" />
            <span>2. Data Collected</span>
          </div>
          <ul className="mt-1.5 list-disc pl-4 space-y-1">
            <li><strong className="text-foreground">Contact:</strong> 10-digit mobile and emergency phone.</li>
            <li><strong className="text-foreground">KYC:</strong> Name, Aadhaar last 4 digits (raw Aadhaar not stored), PAN, DL, RC.</li>
            <li><strong className="text-foreground">Payouts:</strong> Bank account, IFSC, and UPI ID.</li>
            <li><strong className="text-foreground">GPS:</strong> Collected only while ONLINE or on active delivery for dispatch, ETA, and SOS.</li>
          </ul>
        </div>

        <div className="border-b border-border pb-3">
          <div className="flex items-center gap-2 text-primary font-bold text-sm">
            <Lock className="size-4" />
            <span>3. Retention</span>
          </div>
          <ul className="mt-1.5 list-disc pl-4 space-y-1">
            <li><strong className="text-foreground">Operational GPS pings:</strong> Pruned after 24 hours (max 40 pings).</li>
            <li><strong className="text-foreground">Tax &amp; Payout Ledgers:</strong> 72 months per Section 36 CGST Act, 2017.</li>
          </ul>
        </div>

        <div>
          <div className="flex items-center gap-2 text-primary font-bold text-sm">
            <UserCheck className="size-4" />
            <span>4. Rights &amp; Grievance</span>
          </div>
          <p className="mt-1.5">
            Request data summary, correction, or deletion under DPDP Sections 11–14 via{" "}
            <code className="text-primary font-mono">grievance@orderkingpay.com</code> (Orderkingpay, Assam, India).
          </p>
        </div>
      </div>
    </div>
  );

  return user ? <AppShell>{content}</AppShell> : <div className="min-h-screen bg-background text-foreground">{content}</div>;
}
