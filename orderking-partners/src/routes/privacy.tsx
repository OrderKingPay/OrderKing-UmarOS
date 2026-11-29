import { createFileRoute, Link } from "@tanstack/react-router";
import { OrderKingMark } from "@/components/mark";
import { Button } from "@/components/ui/button";
import { ArrowLeft, Shield, Mail, Lock } from "lucide-react";

export const Route = createFileRoute("/privacy")({
  component: PrivacyPage,
});

export function PrivacyPage() {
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
                Partner Privacy Policy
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
              <Shield className="size-3.5" />
              <span>Data Protection &amp; Confidentiality</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-black text-gray-950">
              Merchant Data Privacy Policy
            </h1>
            <p className="text-xs text-gray-500">
              Last updated: November 2026 • Applies to all restaurant partner data collected via the OrderKing Partner platform.
            </p>
          </div>

          <section className="space-y-4 text-xs sm:text-sm text-gray-700 leading-relaxed">
            <h2 className="text-base sm:text-lg font-bold text-gray-950 flex items-center gap-2">
              <span>1. Information We Collect</span>
            </h2>
            <p>
              To onboard your restaurant, comply with statutory tax laws, and settle daily earnings, we collect:
            </p>
            <ul className="list-disc pl-5 space-y-1 text-gray-600">
              <li><strong>Business Identification:</strong> Legal entity name, trade name, outlet address, geographic coordinates, and contact details.</li>
              <li><strong>Regulatory &amp; Tax Documents:</strong> 14-digit FSSAI food license number, Permanent Account Number (PAN), and GSTIN (where applicable).</li>
              <li><strong>Financial Details:</strong> Bank account number, account holder name, and IFSC code for direct settlement processing.</li>
              <li><strong>Operational Telemetry:</strong> Kitchen preparation times, order acceptance timings, item stockout records, and KOT logs.</li>
            </ul>
          </section>

          <section className="space-y-4 text-xs sm:text-sm text-gray-700 leading-relaxed">
            <h2 className="text-base sm:text-lg font-bold text-gray-950 flex items-center gap-2">
              <span>2. Purpose &amp; Usage of Data</span>
            </h2>
            <p>
              We process merchant data strictly for:
            </p>
            <ul className="list-disc pl-5 space-y-1 text-gray-600">
              <li>Facilitating food ordering and routing orders to your kitchen desk.</li>
              <li>Calculating and disbursing daily T+1 net payouts to your registered bank account.</li>
              <li>Statutory reporting to government bodies under Section 9(5) CGST, Section 52 TCS, and Section 194-O TDS.</li>
              <li>Dispatching nearby logistics delivery partners based on precise kitchen coordinates.</li>
            </ul>
          </section>

          <section className="space-y-4 text-xs sm:text-sm text-gray-700 leading-relaxed">
            <h2 className="text-base sm:text-lg font-bold text-gray-950 flex items-center gap-2">
              <span>3. Data Security &amp; Access Controls</span>
            </h2>
            <p>
              All merchant credentials and sensitive banking details are encrypted in transit via TLS 1.3 and at rest with AES-256 encryption. Access to merchant financial controls is restricted using strict role-based access control (RBAC), and server-side fail-closed security barriers ensure zero unauthorized access.
            </p>
          </section>

          <section className="space-y-4 text-xs sm:text-sm text-gray-700 leading-relaxed">
            <h2 className="text-base sm:text-lg font-bold text-gray-950 flex items-center gap-2">
              <span>4. Data Retention &amp; Rights</span>
            </h2>
            <p>
              Statutory accounting records, tax invoices, and settlement ledgers are retained in accordance with Indian tax laws (minimum 7 years). Restaurant partners may request updates to their operational details or view complete transaction history through the Partner Portal at any time.
            </p>
          </section>

          <section className="space-y-4 text-xs sm:text-sm text-gray-700 leading-relaxed">
            <h2 className="text-base sm:text-lg font-bold text-gray-950 flex items-center gap-2">
              <span>5. Contact Privacy Officer</span>
            </h2>
            <p>
              If you have questions regarding merchant data privacy, please contact:
            </p>
            <div className="bg-gray-50 border border-gray-200 rounded-2xl p-4 flex items-center gap-3">
              <Mail className="size-5 text-[#E23744]" />
              <div>
                <div className="font-bold text-gray-900 text-xs">Privacy &amp; Compliance Desk</div>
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
            <Link to="/terms" className="hover:text-gray-900 transition-colors">Terms of Service</Link>
            <a href="mailto:partners@orderkingpay.com" className="hover:text-gray-900 transition-colors">Support</a>
            <span>© {new Date().getFullYear()} OrderKing Partner</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
