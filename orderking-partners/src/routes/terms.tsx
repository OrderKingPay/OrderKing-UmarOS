import { createFileRoute, Link } from "@tanstack/react-router";
import { OrderKingMark } from "@/components/mark";
import { Button } from "@/components/ui/button";
import { ArrowLeft, FileText, ShieldCheck, Mail } from "lucide-react";

export const Route = createFileRoute("/terms")({
  component: TermsPage,
});

export function TermsPage() {
  return (
    <div className="min-h-screen bg-[#F8F9FA] flex flex-col font-sans text-gray-900">
      {/* Header */}
      <header className="border-b border-gray-200 bg-white sticky top-0 z-20">
        <div className="mx-auto max-w-5xl px-4 sm:px-6 py-4 flex items-center justify-between">
          <Link to="/login" className="flex items-center gap-2.5">
            <OrderKingMark className="size-8 text-[#E23744]" />
            <div>
              <div className="flex items-center gap-1.5">
                <span className="font-display font-black text-lg tracking-tight text-gray-950">
                  Order King
                </span>
                <span className="text-[10px] font-bold tracking-wider uppercase px-1.5 py-0.5 rounded-md bg-red-100 text-[#E23744]">
                  Partner
                </span>
              </div>
              <p className="text-[11px] font-medium text-gray-500">
                Restaurant Partner Agreement
              </p>
            </div>
          </Link>
          <Button asChild variant="outline" size="sm" className="rounded-xl border-gray-300">
            <Link to="/login" className="flex items-center gap-1.5 text-xs font-semibold">
              <ArrowLeft className="size-3.5" />
              <span>Back to Sign In</span>
            </Link>
          </Button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 py-10 px-4 sm:px-6">
        <div className="mx-auto max-w-4xl bg-white border border-gray-200 rounded-3xl p-6 sm:p-10 shadow-xs space-y-8">
          <div className="border-b border-gray-200 pb-6 space-y-2">
            <div className="inline-flex items-center gap-1.5 bg-red-50 text-[#E23744] text-xs font-bold px-3 py-1 rounded-full border border-red-200">
              <FileText className="size-3.5" />
              <span>Merchant Master Services Agreement</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-black text-gray-950">
              Restaurant Partner Terms of Service
            </h1>
            <p className="text-xs text-gray-500">
              Last updated: November 2026 • Effective across all registered merchant outlets on OrderKing Partner Network.
            </p>
          </div>

          <section className="space-y-4 text-xs sm:text-sm text-gray-700 leading-relaxed">
            <h2 className="text-base sm:text-lg font-bold text-gray-950 flex items-center gap-2">
              <span>1. Agreement &amp; Platform Onboarding</span>
            </h2>
            <p>
              By accessing the OrderKing Restaurant Partner Portal, registering an outlet, or fulfilling customer orders, you ("Restaurant Partner" or "Merchant") agree to be bound by these Terms of Service. OrderKing operates a digital marketplace facilitating food ordering, on-demand logistics dispatch, and payment collection.
            </p>
          </section>

          <section className="space-y-4 text-xs sm:text-sm text-gray-700 leading-relaxed">
            <h2 className="text-base sm:text-lg font-bold text-gray-950 flex items-center gap-2">
              <span>2. Food Safety, FSSAI Licensing &amp; KYC Verification</span>
            </h2>
            <p>
              Restaurant Partners must maintain an active, valid 14-digit Food Safety and Standards Authority of India (FSSAI) license or registration at all times. Failure to submit or renew FSSAI credentials will result in automatic storefront deactivation under FSSAI regulations.
            </p>
            <p>
              Partners must provide authentic Permanent Account Number (PAN), outlet location coordinates, and Indian commercial bank account details with matching IFSC codes for payout settlements.
            </p>
          </section>

          <section className="space-y-4 text-xs sm:text-sm text-gray-700 leading-relaxed">
            <h2 className="text-base sm:text-lg font-bold text-gray-950 flex items-center gap-2">
              <span>3. Menu Integrity, Pricing &amp; Inventory</span>
            </h2>
            <p>
              Menu item names, descriptions, portion weights, dietary classifications (Veg, Non-Veg, Egg), and maximum retail prices (MRP) must be accurate. Partners agree not to list items at prices higher than dine-in menu prices without prior agreement.
            </p>
            <p>
              Partners are responsible for marking out-of-stock items (86 stockout) promptly via the Partner Portal to avoid unfulfillable orders.
            </p>
          </section>

          <section className="space-y-4 text-xs sm:text-sm text-gray-700 leading-relaxed">
            <h2 className="text-base sm:text-lg font-bold text-gray-950 flex items-center gap-2">
              <span>4. Order Fulfillment SLA &amp; Kitchen Preparation Times</span>
            </h2>
            <p>
              Upon receiving a digital order siren alert, the restaurant must accept the order within standard acceptance windows and prepare the food within the agreed Kitchen Preparation Time (KPT). Food must be hygienically packed, tamper-sealed, and marked "Food Ready" before handing over to the verified delivery partner.
            </p>
          </section>

          <section className="space-y-4 text-xs sm:text-sm text-gray-700 leading-relaxed">
            <h2 className="text-base sm:text-lg font-bold text-gray-950 flex items-center gap-2">
              <span>5. Settlements, Platform Fees &amp; Statutory Taxation</span>
            </h2>
            <p>
              Settlements are processed on a daily T+1 business day cycle to the verified bank account. Platform commission, payment gateway processing fees, and statutory tax deductions apply as follows:
            </p>
            <ul className="list-disc pl-5 space-y-1 text-gray-600">
              <li><strong>Section 9(5) CGST:</strong> OrderKing collects and remits 5% restaurant GST directly to the tax authorities under Section 9(5) of the CGST Act. This tax is not deducted from merchant food earnings.</li>
              <li><strong>TCS (Section 52 CGST):</strong> 0.5% Tax Collected at Source is deposited with the government for tax credit reflected in the merchant's GSTR-8 statement.</li>
              <li><strong>TDS (Section 194-O):</strong> 0.1% Tax Deducted at Source is withheld and remitted against the partner's verified PAN with quarterly Form 16A certificates.</li>
              <li><strong>Platform Commission:</strong> Pre-agreed percentage commission on food value plus applicable 18% GST.</li>
            </ul>
          </section>

          <section className="space-y-4 text-xs sm:text-sm text-gray-700 leading-relaxed">
            <h2 className="text-base sm:text-lg font-bold text-gray-950 flex items-center gap-2">
              <span>6. Dispute Arbitration &amp; Customer Claims</span>
            </h2>
            <p>
              Customer refund claims are objectively arbitrated based on photographic evidence and telemetry. Missing items and preparation defects are merchant liabilities. Transit spills and delivery transit delays past pickup are logistics liabilities and do not penalize the merchant's food settlement.
            </p>
          </section>

          <section className="space-y-4 text-xs sm:text-sm text-gray-700 leading-relaxed">
            <h2 className="text-base sm:text-lg font-bold text-gray-950 flex items-center gap-2">
              <span>7. Partner Support &amp; Grievances</span>
            </h2>
            <p>
              For onboarding assistance, settlement reconciliation, menu updates, or operational queries, partners can contact the dedicated Merchant Help Desk at:
            </p>
            <div className="bg-gray-50 border border-gray-200 rounded-2xl p-4 flex items-center gap-3">
              <Mail className="size-5 text-[#E23744]" />
              <div>
                <div className="font-bold text-gray-900 text-xs">Partner Support Desk</div>
                <a href="mailto:partners@orderkingpay.com" className="text-xs text-[#E23744] hover:underline font-medium">
                  partners@orderkingpay.com
                </a>
              </div>
            </div>
          </section>
        </div>
      </main>

      {/* Footer */}
      <footer className="bg-white py-6 border-t border-gray-200 text-xs text-gray-500">
        <div className="mx-auto max-w-5xl px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <OrderKingMark className="size-5 text-[#E23744]" />
            <span className="font-bold text-gray-900">OrderKing Restaurant Partner Portal</span>
          </div>
          <div className="flex items-center gap-6 text-xs text-gray-500">
            <Link to="/privacy" className="hover:text-gray-900 transition-colors">Privacy Policy</Link>
            <a href="mailto:partners@orderkingpay.com" className="hover:text-gray-900 transition-colors">Support</a>
            <span>© {new Date().getFullYear()} OrderKing Partner</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
