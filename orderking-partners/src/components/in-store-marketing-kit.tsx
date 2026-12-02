import { useState, useRef } from "react";
import { QrCode, Printer, Sparkles, Copy, Check, Gift, Layers, Utensils, IndianRupee } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { generateQrSvgPath } from "@/lib/qr-svg";
import { toast } from "sonner";

interface InStoreMarketingKitProps {
  restaurantId?: string;
  restaurantName?: string;
}

export function InStoreMarketingKit({
  restaurantId = "",
  restaurantName = "Your Restaurant Kitchen",
}: InStoreMarketingKitProps) {
  const [selectedFormat, setSelectedFormat] = useState<"table_tent" | "counter_standee" | "bill_insert">("table_tent");
  const [isBatchMode, setIsBatchMode] = useState<boolean>(false);
  const [batchCount, setBatchCount] = useState<number>(10);
  const [tableNumber, setTableNumber] = useState<string>("T-01");
  const [discountPercent, setDiscountPercent] = useState<string>("15");
  const [cashbackOffer, setCashbackOffer] = useState<string>("Direct Digital Ordering");
  const [customHeadline, setCustomHeadline] = useState<string>("Scan to Order from Table & View Menu");
  const [copied, setCopied] = useState<boolean>(false);

  const printAreaRef = useRef<HTMLDivElement>(null);

  const buildTableUrl = (tableLabel: string) => {
    if (!restaurantId) return "";
    const base = `https://orderkingpay.com/r/${restaurantId}?table=${encodeURIComponent(String(tableLabel ?? ""))}`;
    return cashbackOffer === "Table Discount" && discountPercent
      ? `${base}&promo=DINEIN${discountPercent}`
      : base;
  };

  const customerOrderUrl = buildTableUrl(tableNumber || "T-01");

  const handleCopyLink = () => {
    if (!customerOrderUrl) {
      toast.error("Register or select an outlet first to generate its Table QR URL.");
      return;
    }
    navigator.clipboard.writeText(customerOrderUrl);
    setCopied(true);
    toast.success("Customer Table Ordering Link copied!");
    setTimeout(() => setCopied(false), 2500);
  };

  const handlePrint = () => {
    window.print();
  };

  const tableList = isBatchMode
    ? Array.from({ length: Math.min(30, Math.max(1, batchCount)) }, (_, i) => `Table ${String(i + 1).padStart(2, "0")}`)
    : [tableNumber || "Table 01"];

  return (
    <div className="space-y-5">
      {/* Top Value Banner */}
      <Card className="border border-emerald-200 bg-emerald-50/70 p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="size-10 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-700">
              <QrCode className="size-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-display font-bold text-base text-gray-900">
                  Physical Table QR Ordering &amp; Print Kit
                </h3>
                <span className="rounded bg-emerald-100 border border-emerald-200 px-2 py-0.5 text-[10px] font-mono font-bold text-emerald-800">
                  DIRECT TABLE ORDERING
                </span>
              </div>
              <p className="text-xs text-gray-700 mt-0.5">
                Generate printable Table QR cards and counter standees linked directly to your live outlet menu and KDS.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button
              size="sm"
              variant="secondary"
              onClick={handleCopyLink}
              className="text-xs font-semibold"
            >
              {copied ? <Check className="mr-1.5 size-3.5 text-emerald-400" /> : <Copy className="mr-1.5 size-3.5" />}
              {copied ? "Copied Link" : "Copy Table URL"}
            </Button>
            <Button
              size="sm"
              onClick={handlePrint}
              className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold"
            >
              <Printer className="mr-1.5 size-3.5" /> Print Table QR Kit
            </Button>
          </div>
        </div>

        {/* Growth ROI Stat Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-emerald-500/20 text-xs">
          <div className="rounded-lg bg-gray-50 p-2.5 border border-gray-200">
            <span className="text-[10px] font-mono text-gray-500 uppercase">Fulfillment Mode</span>
            <div className="font-bold text-emerald-700 mt-0.5 text-sm">Self-Serve Table Ordering</div>
            <p className="text-[10px] text-gray-500">Self-fulfilled guest orders via physical table QR</p>
          </div>
          <div className="rounded-lg bg-gray-50 p-2.5 border border-gray-200">
            <span className="text-[10px] font-mono text-gray-500 uppercase">Guest Engagement</span>
            <div className="font-bold text-amber-700 mt-0.5 text-sm">Direct Digital Dining</div>
            <p className="text-[10px] text-gray-500">Diners view live outlet menu and order directly from phone</p>
          </div>
          <div className="rounded-lg bg-gray-50 p-2.5 border border-gray-200">
            <span className="text-[10px] font-mono text-gray-500 uppercase">Table Service Velocity</span>
            <div className="font-bold text-emerald-700 mt-0.5 text-sm">Direct KDS &amp; KOT Print</div>
            <p className="text-[10px] text-gray-500">Orders route straight to kitchen stations</p>
          </div>
        </div>
      </Card>

      {/* Format Selector & Customizer */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card className="border-gray-200 bg-white p-5 space-y-4">
          <div>
            <h4 className="font-semibold text-sm text-gray-900">1. Select Print Format</h4>
            <p className="text-xs text-gray-500 mt-0.5">Choose the print material format for your outlet:</p>
          </div>

          <div className="space-y-2">
            {[
              { id: "table_tent", label: "Branded Table Tent Card (A5 Folding)", desc: "Dual-sided folding card for dining tables with fold guidelines" },
              { id: "counter_standee", label: "Counter Standee (A4 Acrylic Stand)", desc: "Display at billing counter and pickup windows with UPI support" },
              { id: "bill_insert", label: "Bill Folder Slip (3x4 Inch)", desc: "Compact slip for leather bill folders and takeaway bags" },
            ].map((fmt) => (
              <button
                key={fmt.id}
                type="button"
                onClick={() => setSelectedFormat(fmt.id as any)}
                className={`w-full rounded-xl border p-3 text-left transition ${
                  selectedFormat === fmt.id
                    ? "border-emerald-600 bg-emerald-50 text-emerald-950"
                    : "border-gray-200 bg-gray-50 text-gray-700 hover:border-gray-300"
                }`}
              >
                <div className="font-bold text-xs">{fmt.label}</div>
                <div className="text-[10px] text-gray-500 mt-0.5">{fmt.desc}</div>
              </button>
            ))}
          </div>

          <div className="space-y-3 pt-2 border-t border-gray-200">
            {/* Single vs Multi-Table Generator */}
            <div>
              <Label className="text-xs text-gray-700">Table Number Generator</Label>
              <div className="flex gap-2 mt-1">
                <button
                  type="button"
                  onClick={() => setIsBatchMode(false)}
                  className={`flex-1 rounded-lg py-1.5 text-xs font-semibold border ${
                    !isBatchMode
                      ? "border-emerald-500 bg-emerald-600 text-white"
                      : "border-gray-200 bg-gray-50 text-gray-700 hover:border-gray-300"
                  }`}
                >
                  Single Table
                </button>
                <button
                  type="button"
                  onClick={() => setIsBatchMode(true)}
                  className={`flex-1 rounded-lg py-1.5 text-xs font-semibold border ${
                    isBatchMode
                      ? "border-emerald-500 bg-emerald-600 text-white"
                      : "border-gray-200 bg-gray-50 text-gray-700 hover:border-gray-300"
                  }`}
                >
                  Batch Multi-Table
                </button>
              </div>
            </div>

            {isBatchMode ? (
              <div>
                <Label className="text-xs text-gray-700">Number of Tables to Generate (1 to 30)</Label>
                <Input
                  type="number"
                  min="1"
                  max="30"
                  value={batchCount}
                  onChange={(e) => setBatchCount(Number(e.target.value) || 10)}
                  className="mt-1 h-9 text-xs bg-gray-50 border-gray-200 font-mono"
                />
                <span className="text-[10px] text-gray-500 mt-0.5 block">
                  Will generate printable cards for Table 01 through Table {String(batchCount).padStart(2, "0")}
                </span>
              </div>
            ) : (
              <div>
                <Label className="text-xs text-gray-700">Table Number / Station Label</Label>
                <Input
                  value={tableNumber}
                  onChange={(e) => setTableNumber(e.target.value.toUpperCase())}
                  placeholder="Table / station identifier"
                  className="mt-1 h-9 text-xs bg-gray-50 border-gray-200 font-mono"
                />
              </div>
            )}

            {/* Guest Experience Highlight */}
            <div>
              <Label className="text-xs text-gray-700 flex items-center gap-1.5">
                <Gift className="size-3 text-amber-600" /> Dine-In Guest Promotional Callout
              </Label>
              <div className="grid grid-cols-1 gap-1.5 mt-1">
                {[
                  "Direct Digital Ordering",
                  "Contactless Table Menu & UPI",
                  "No-Wait Table Service",
                  "Table Discount",
                ].map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => {
                      setCashbackOffer(c);
                      setCustomHeadline(
                        c === "Table Discount"
                          ? `Scan to Order from Table & Get ${discountPercent}% OFF`
                          : `Scan to Order from Table • ${c}`
                      );
                    }}
                    className={`rounded-lg p-2 text-left text-xs font-medium border transition cursor-pointer ${
                      cashbackOffer === c
                        ? "border-amber-500 bg-amber-50 text-amber-900 font-bold"
                        : "border-gray-200 bg-gray-50 text-gray-700 hover:border-gray-300 hover:bg-gray-100"
                    }`}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>

            {/* Discount Selector */}
            <div>
              <Label className="text-xs text-gray-700">Optional Table Discount (%)</Label>
              <div className="flex gap-2 mt-1">
                {["10", "15", "20", "25"].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => {
                      setDiscountPercent(d);
                      setCashbackOffer("Table Discount");
                      setCustomHeadline(`Scan to Order from Table & Get ${d}% OFF`);
                    }}
                    className={`flex-1 rounded-lg py-1.5 text-xs font-semibold border ${
                      discountPercent === d
                        ? "border-emerald-500 bg-emerald-600 text-white"
                        : "border-gray-200 bg-gray-50 text-gray-700 hover:border-gray-300"
                    }`}
                  >
                    {d}% OFF
                  </button>
                ))}
              </div>
            </div>

            <div>
              <Label className="text-xs text-gray-700">Custom Headline Call-to-Action</Label>
              <Input
                value={customHeadline}
                onChange={(e) => setCustomHeadline(e.target.value)}
                placeholder="Callout text on standee"
                className="mt-1 h-9 text-xs bg-gray-50 border-gray-200"
              />
            </div>
          </div>
        </Card>

        {/* Live Print Preview Card (Wired for window.print) */}
        <div className="lg:col-span-2">
          <Card className="border-gray-200 bg-gray-50 p-5 space-y-4">
            <div className="flex items-center gap-2 border-b border-gray-200 pb-3 justify-between">
              <div>
                <h4 className="font-semibold text-sm text-gray-900">2. Live Print Preview</h4>
                <p className="text-xs text-gray-500">
                  {isBatchMode
                    ? `Showing ${tableList.length} Table Cards for Batch Print`
                    : "Actual look of your printable in-store table card"}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-mono text-emerald-800 uppercase bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                  Format: {selectedFormat.replace("_", " ").toUpperCase()}
                </span>
                <Button
                  size="sm"
                  onClick={handlePrint}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs"
                >
                  <Printer className="mr-1.5 size-3.5" /> Print Now
                </Button>
              </div>
            </div>

            {/* Standee Render Box with Print Layout */}
            <div
              ref={printAreaRef}
              className="p-4 bg-gray-50 rounded-2xl border border-gray-200 space-y-6 max-h-[680px] overflow-y-auto"
            >
              {tableList.map((tableName, index) => {
                const tableUrl = buildTableUrl(tableName);
                const qr = tableUrl ? generateQrSvgPath(tableUrl, 2) : null;
                return (
                <div
                  key={index}
                  className="mx-auto w-full max-w-md rounded-2xl border-4 border-gray-900 bg-white p-6 text-gray-900 shadow-2xl text-center space-y-4 print:w-full print:border-none print:shadow-none print:page-break-after-always"
                >
                  {/* Table Tent Fold Guideline if Table Tent format */}
                  {selectedFormat === "table_tent" && (
                    <div className="border-b-2 border-dashed border-slate-300 pb-2 text-[10px] font-mono font-bold text-gray-500 uppercase tracking-widest">
                      --- FOLD ALONG DASHED LINE FOR TABLE TENT ---
                    </div>
                  )}

                  {/* Header Branding */}
                  <div className="space-y-1">
                    <span className="inline-block rounded-full bg-emerald-100 px-3 py-1 text-[11px] font-extrabold uppercase tracking-wider text-emerald-800">
                      Official Dine-In QR Order
                    </span>
                    <h2 className="font-display text-xl font-black text-gray-900 tracking-tight">
                      {restaurantName}
                    </h2>
                    <div className="inline-block rounded-lg bg-slate-100 border border-slate-200 px-3 py-0.5 text-xs font-bold font-mono text-slate-800">
                      {tableName}
                    </div>
                  </div>

                  {/* Direct Table Order Scannable QR Code */}
                  <div className="mx-auto w-full max-w-[240px] rounded-2xl border-2 border-gray-900 p-3 bg-white flex flex-col items-center justify-center shadow-inner gap-1.5">
                    {qr ? (
                      <svg
                        viewBox={`0 0 ${qr.size} ${qr.size}`}
                        className="size-36"
                        role="img"
                        aria-label={`Scannable QR code for ${tableName}`}
                      >
                        <rect width={qr.size} height={qr.size} fill="#ffffff" />
                        <path d={qr.path} fill="#111827" />
                      </svg>
                    ) : (
                      <QrCode className="size-20 text-gray-400" />
                    )}
                    <span className="text-[10px] font-mono font-bold text-slate-700 break-all">
                      {tableUrl
                        ? tableUrl.replace(/^https:\/\//, "")
                        : "Select outlet to generate table ordering link"}
                    </span>
                  </div>

                  {/* Promo Callout */}
                  <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 space-y-1.5">
                    <div className="font-extrabold text-sm text-emerald-950">
                      {customHeadline}
                    </div>
                    <div className="inline-flex items-center gap-1.5 rounded-full bg-orange-100 border border-orange-300 px-3 py-0.5 text-[11px] font-bold text-orange-950">
                      <Gift className="size-3 text-orange-700" />
                      <span>{cashbackOffer}</span>
                    </div>
                    <p className="text-[11px] text-emerald-800">
                      Order directly from your phone. Table delivery and digital payments enabled.
                    </p>
                  </div>

                  {/* Footer Brand Watermark */}
                  <div className="pt-2 border-t border-slate-200 flex items-center justify-between text-[10px] text-slate-500 font-mono">
                    <span>
                      Powered by <strong>Order King</strong>
                    </span>
                    <span>Self-Serve Table Ordering</span>
                  </div>
                </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs text-gray-500">
              <span>Tip: Print on 250+ GSM cardstock or place inside transparent acrylic T-stands for durable table presentation.</span>
              <Button
                size="sm"
                onClick={handlePrint}
                className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold"
              >
                <Printer className="mr-1.5 size-3.5" /> Print Now
              </Button>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
