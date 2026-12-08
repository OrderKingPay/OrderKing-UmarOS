import { createFileRoute, Link } from "@tanstack/react-router";
import { AppShell } from "@/components/rider/app-shell";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { ArrowLeft, FileText, Scale, ShieldCheck } from "lucide-react";

export const Route = createFileRoute("/terms")({
  component: DeliveryPartnerTermsPage,
});

export function DeliveryPartnerTermsPage() {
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
          <h1 className="text-xl font-black text-foreground">Delivery Partner Terms</h1>
          <p className="text-xs text-muted-foreground">Orderkingpay · India</p>
        </div>
      </div>

      <div className="rounded-2xl border border-border bg-card p-5 space-y-4 text-xs text-muted-foreground leading-relaxed">
        <div className="border-b border-border pb-3">
          <div className="flex items-center gap-2 text-primary font-bold text-sm">
            <Scale className="size-4" />
            <span>1. Independent Partner</span>
          </div>
          <p className="mt-1.5">
            Principal-to-principal gig engagement under the Code on Social Security, 2020. Partners choose shift hours, zones, and offers independently.
          </p>
        </div>

        <div className="border-b border-border pb-3">
          <div className="flex items-center gap-2 text-primary font-bold text-sm">
            <ShieldCheck className="size-4" />
            <span>2. Payouts &amp; Rate Card</span>
          </div>
          <ul className="mt-1.5 list-disc pl-4 space-y-1">
            <li><strong className="text-foreground">Base:</strong> ₹35.00 min (first 2.0 km)</li>
            <li><strong className="text-foreground">Distance:</strong> ₹12.00/km (2–5 km) · ₹15.00/km (&gt;5 km)</li>
            <li><strong className="text-foreground">Wait Pay:</strong> ₹1.00/min after 6 mins at kitchen (cap ₹30)</li>
            <li><strong className="text-foreground">Tips:</strong> 100% direct to partner</li>
            <li><strong className="text-foreground">Settlement:</strong> Weekly Wednesday NEFT/IMPS or instant UPI payout</li>
          </ul>
        </div>

        <div className="border-b border-border pb-3">
          <div className="flex items-center gap-2 text-primary font-bold text-sm">
            <FileText className="size-4" />
            <span>3. COD &amp; Doorstep Verification</span>
          </div>
          <p className="mt-1.5">
            Deposit collected COD cash via UPI (<code className="text-primary font-mono font-bold">orderking@ybl</code>) with UTR before hitting your float ceiling. Every trip completion requires the customer's 4-digit PIN or doorstep photo proof.
          </p>
        </div>

        <div className="border-b border-border pb-3">
          <div className="flex items-center gap-2 text-primary font-bold text-sm">
            <ShieldCheck className="size-4" />
            <span>4. Safety &amp; Vehicle Rules</span>
          </div>
          <p className="mt-1.5">
            Maintain valid DL, RC, and insurance under CMVR (exempt for bicycles/low-speed EVs under Rule 2(u)). Wear an ISI helmet and carry food in a sealed delivery bag.
          </p>
        </div>

        <div>
          <div className="flex items-center gap-2 text-primary font-bold text-sm">
            <Scale className="size-4" />
            <span>5. Governing Law</span>
          </div>
          <p className="mt-1.5">
            Governed by Indian law (Section 9(5) CGST Act, 2017). Jurisdiction: Assam, India.
          </p>
        </div>
      </div>
    </div>
  );

  return user ? <AppShell>{content}</AppShell> : <div className="min-h-screen bg-background text-foreground">{content}</div>;
}
