import { redirect, createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { VendorShell } from "@/components/vendor-shell";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { MoneyText } from "@/components/money-text";
import { useT } from "@/components/use-t";
import { useVendor } from "@/components/use-vendor";
import {
  getPromotions,
  savePromotion,
  getAdCampaign,
  saveAdCampaign,
  getAnalytics,
} from "@/lib/server/api-finance";
import { formatINR, rupeesToPaise } from "@/lib/money";
import { can } from "@/lib/rbac";
import { platformConfig } from "@/lib/platform-config";
import type { PromotionKind } from "@/lib/contracts";
import { InStoreMarketingKit } from "@/components/in-store-marketing-kit";
import {
  CheckCircle2,
  Megaphone,
  Tag,
  UtensilsCrossed,
} from "lucide-react";

export const Route = createFileRoute("/promotions")({
  beforeLoad: ({ context }) => {
    if (typeof window !== "undefined" && !context?.sessionUser?.id) {
      throw redirect({ to: "/login" });
    }
  },
  component: PromotionsPage
});

function PromotionsPage() {
  const t = useT();
  const vendor = useVendor();
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: ["promos", vendor.restaurantId],
    queryFn: () => getPromotions({ data: { restaurantId: vendor.restaurantId } }),
    enabled: Boolean(vendor.restaurantId),
  });

  const adQuery = useQuery({
    queryKey: ["adCampaign", vendor.restaurantId],
    queryFn: () => getAdCampaign({ data: { restaurantId: vendor.restaurantId } }),
    enabled: Boolean(vendor.restaurantId),
  });

  const analyticsQuery = useQuery({
    queryKey: ["analytics", vendor.restaurantId, "week"],
    queryFn: () => getAnalytics({ data: { restaurantId: vendor.restaurantId, range: "week" } }),
    enabled: Boolean(vendor.restaurantId),
  });

  const canEdit = vendor.role ? can(vendor.role, "promotions.edit") : false;

  // New Promotion Form State
  const [name, setName] = useState("");
  const [kind, setKind] = useState<PromotionKind>("percent");
  const [percent, setPercent] = useState("15");
  const [amountRupees, setAmountRupees] = useState("50");
  const [minOrderRupees, setMinOrderRupees] = useState("199");
  const [maxDiscountRupees, setMaxDiscountRupees] = useState("75");
  const [playbookAppliedNotice, setPlaybookAppliedNotice] = useState<string | null>(null);

  // Ad Campaign Budget Selection
  const [adBudgetRupees, setAdBudgetRupees] = useState("250");

  const [activeMarketingSection, setActiveMarketingSection] = useState<"digital_promos" | "in_store_qr">("digital_promos");

  const rest = q.data?.promotions.filter((p) => p.funder === "RESTAURANT" && p.name !== "SPONSORED_BOOST") ?? [];
  const plat = q.data?.promotions.filter((p) => p.funder === "PLATFORM") ?? [];
  const activeRestCount = rest.filter((p) => p.isActive).length;

  const activeDailyBudgetPaise =
    adQuery.data?.dailyBudgetPaise ?? rupeesToPaise(Math.max(0, Number(adBudgetRupees) || 250));

  // Live 7-day daypart order counts from getAnalytics
  const hourBuckets = analyticsQuery.data?.hours ?? [];
  const countOrdersInHours = (startHour: number, endHourInclusive: number) =>
    hourBuckets
      .filter((h) => h.hour >= startHour && h.hour <= endHourInclusive)
      .reduce((acc, h) => acc + h.orders, 0);

  const lunchOrders7d = countOrdersInHours(12, 15);
  const snackOrders7d = countOrdersInHours(16, 18);
  const dinnerOrders7d = countOrdersInHours(19, 22);
  const weekAovPaise = analyticsQuery.data?.summary.aovPaise ?? 0;
  const promoOrders7d = analyticsQuery.data?.promotions.orders ?? 0;
  const promoRestSpend7dPaise = analyticsQuery.data?.promotions.restaurantFundedPaise ?? 0;

  function applyMealPeriodPreset(preset: {
    label: string;
    offerName: string;
    kind: PromotionKind;
    percent?: string;
    amountRupees?: string;
    minOrderRupees: string;
    maxDiscountRupees?: string;
  }) {
    setName(preset.offerName);
    setKind(preset.kind);
    if (preset.percent) setPercent(preset.percent);
    if (preset.amountRupees) setAmountRupees(preset.amountRupees);
    setMinOrderRupees(preset.minOrderRupees);
    if (preset.maxDiscountRupees !== undefined) setMaxDiscountRupees(preset.maxDiscountRupees);
    setPlaybookAppliedNotice(
      `Applied "${preset.offerName}" to the offer form below.`,
    );
  }

  return (
    <VendorShell
      title={t("nav.promotions")}
      dataLabel={q.data?.dataLabel ?? vendor.dataLabel}
      restaurantName={vendor.selected?.restaurantName}
    >
      <div className="space-y-5">
        {/* Marketing Engine Navigation Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 pb-3">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setActiveMarketingSection("digital_promos")}
              className={`rounded-xl px-4 py-2 text-xs font-bold transition flex items-center gap-1.5 ${activeMarketingSection === "digital_promos"
                  ? "bg-orange-500 text-white shadow-sm"
                  : "bg-white border border-gray-200 text-gray-500 hover:text-gray-900"
                }`}
            >
              <Tag className="size-3.5" />
              <span>Digital Promotions</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveMarketingSection("in_store_qr")}
              className={`rounded-xl px-4 py-2 text-xs font-bold transition flex items-center gap-2 ${activeMarketingSection === "in_store_qr"
                  ? "bg-[#E23744] text-white font-bold shadow-sm"
                  : "bg-white border border-gray-200 text-gray-500 hover:text-gray-900"
                }`}
            >
              <UtensilsCrossed className="size-3.5" />
              <span>Table QR Dine-In Ordering Kit</span>
              <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-mono text-emerald-800">
                Dine-In Desk
              </span>
            </button>
          </div>
        </div>

        {activeMarketingSection === "in_store_qr" ? (
          <InStoreMarketingKit
            restaurantId={vendor.restaurantId}
            restaurantName={vendor.selected?.restaurantName}
          />
        ) : (
          <>
            {/* Quick Offer Presets & Live Stats */}
            <Card className="space-y-3 border-gray-200 bg-white p-4 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-gray-700">
                  <span className="rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1">
                    7d AOV:{" "}
                    <strong className="text-emerald-700">
                      {weekAovPaise > 0 ? formatINR(weekAovPaise) : "—"}
                    </strong>
                  </span>
                  <span className="rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1">
                    Promo Orders (7d): <strong className="text-gray-900">{promoOrders7d}</strong>
                  </span>
                  <span className="rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1">
                    Active: <strong className="text-gray-900">{activeRestCount}</strong>
                  </span>
                </div>
                <Link to="/settlements" className="text-xs font-bold text-[#E23744] hover:underline">
                  Settlements Ledger →
                </Link>
              </div>

              {playbookAppliedNotice ? (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
                  <span className="flex items-center gap-1.5">
                    <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />
                    {playbookAppliedNotice}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPlaybookAppliedNotice(null)}
                    className="text-[11px] font-mono underline text-emerald-700"
                  >
                    Dismiss
                  </button>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-gray-500">Quick Presets:</span>
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-8 text-xs"
                  onClick={() =>
                    applyMealPeriodPreset({
                      label: "Lunch",
                      offerName: "Lunch Combo Saver (12:00–15:00)",
                      kind: "fixed",
                      amountRupees: "40",
                      minOrderRupees: "199",
                    })
                  }
                >
                  Lunch ₹40 off ≥₹199 ({lunchOrders7d})
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-8 text-xs"
                  onClick={() =>
                    applyMealPeriodPreset({
                      label: "Snacks",
                      offerName: "Evening Snack & Chai Combo (16:00–18:30)",
                      kind: "percent",
                      percent: "15",
                      minOrderRupees: "149",
                      maxDiscountRupees: "45",
                    })
                  }
                >
                  Snacks 15% off ≥₹149 ({snackOrders7d})
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-8 text-xs"
                  onClick={() =>
                    applyMealPeriodPreset({
                      label: "Dinner",
                      offerName: "Dinner Family Pack (19:00–22:30)",
                      kind: "fixed",
                      amountRupees: "90",
                      minOrderRupees: "499",
                    })
                  }
                >
                  Dinner ₹90 off ≥₹499 ({dinnerOrders7d})
                </Button>
              </div>
            </Card>

            {/* Create New Restaurant-Funded Promotion */}
            {canEdit ? (
              <Card className="space-y-4 border-gray-200 bg-white shadow-xs p-5">
                <div className="flex items-center gap-2 border-b border-gray-200 pb-3">
                  <Tag className="size-4 text-emerald-600" />
                  <h3 className="font-display text-base font-bold text-gray-900">{t("promotions.create")}</h3>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <Label className="text-xs text-gray-700">{t("menu.name")}</Label>
                    <Input
                      placeholder="Enter promotion name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="mt-1 h-9 text-xs bg-white border-gray-200"
                    />
                  </div>

                  <div>
                    <Label className="text-xs text-gray-700">Offer Structure</Label>
                    <select
                      className="mt-1 h-9 w-full rounded-md border border-gray-200 bg-white px-3 text-xs text-gray-900"
                      value={kind}
                      onChange={(e) => setKind(e.target.value as PromotionKind)}
                    >
                      <option value="percent">Percentage Off (%)</option>
                      <option value="fixed">Flat Amount Off (₹)</option>
                      <option value="bogo">Buy 1 Get 1 (BOGO)</option>
                      <option value="free_delivery">Free Delivery Offer</option>
                    </select>
                  </div>

                  {kind === "percent" ? (
                    <div>
                      <Label className="text-xs text-gray-700">{t("promotions.percent")}</Label>
                      <Input
                        type="number"
                        value={percent}
                        onChange={(e) => setPercent(e.target.value)}
                        className="mt-1 h-9 text-xs bg-white border-gray-200"
                      />
                    </div>
                  ) : null}

                  {kind === "fixed" ? (
                    <div>
                      <Label className="text-xs text-gray-700">Discount Amount (₹)</Label>
                      <Input
                        type="number"
                        value={amountRupees}
                        onChange={(e) => setAmountRupees(e.target.value)}
                        className="mt-1 h-9 text-xs bg-white border-gray-200"
                      />
                    </div>
                  ) : null}

                  <div>
                    <Label className="text-xs text-gray-700">Minimum Order Value (₹)</Label>
                    <Input
                      type="number"
                      value={minOrderRupees}
                      onChange={(e) => setMinOrderRupees(e.target.value)}
                      className="mt-1 h-9 text-xs bg-white border-gray-200"
                    />
                  </div>

                  {kind === "percent" ? (
                    <div>
                      <Label className="text-xs text-gray-700">Maximum Discount Cap (₹)</Label>
                      <Input
                        type="number"
                        value={maxDiscountRupees}
                        onChange={(e) => setMaxDiscountRupees(e.target.value)}
                        className="mt-1 h-9 text-xs bg-white border-gray-200"
                      />
                    </div>
                  ) : null}
                </div>

                <Button
                  size="sm"
                  className="bg-[#E23744] hover:bg-[#d32f2f] text-white font-bold text-xs"
                  onClick={() =>
                    void savePromotion({
                      data: {
                        restaurantId: vendor.restaurantId,
                        name: name.trim() || `${kind.toUpperCase()} Offer`,
                        funder: "RESTAURANT",
                        kind,
                        percentOff: kind === "percent" ? Number(percent) || 0 : undefined,
                        amountPaise: kind === "fixed" ? rupeesToPaise(Number(amountRupees) || 0) : undefined,
                        minOrderPaise: rupeesToPaise(Number(minOrderRupees) || 0),
                        maxDiscountPaise:
                          kind === "percent" && maxDiscountRupees
                            ? rupeesToPaise(Number(maxDiscountRupees))
                            : null,
                        isActive: true,
                      },
                    }).then(() => {
                      setName("");
                      setPlaybookAppliedNotice(null);
                      void qc.invalidateQueries({ queryKey: ["promos"] });
                    })
                  }
                >
                  {t("promotions.create")}
                </Button>
              </Card>
            ) : null}

            {/* Sponsored Placement Daily Cap Controls (Factual Ledger Metrics Only) */}
            <Card className="space-y-4 border-gray-200 bg-white shadow-xs p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 pb-3">
                <div className="flex items-center gap-2.5">
                  <Megaphone className="size-5 text-emerald-600" />
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="font-display text-base font-bold text-gray-900">
                        Sponsored Placement Daily Budget Cap
                      </h2>
                      <span className="rounded border border-gray-300 bg-gray-100 px-2 py-0.5 text-[10px] font-mono text-gray-700">
                        SELF-SERVE AD CAP
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-gray-500">
                      Configure a strict daily budget ceiling for promoted placement. Unspent daily cap is never charged.
                    </p>
                  </div>
                </div>
                {adQuery.data?.isActive ? (
                  <span className="flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
                    <span className="h-2 w-2 rounded-full bg-emerald-600 animate-pulse" /> Campaign Active
                  </span>
                ) : (
                  <span className="rounded-full border border-gray-300 bg-gray-100 px-3 py-1 text-xs font-medium text-gray-500">
                    Campaign Paused
                  </span>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
                  <span className="text-[11px] font-mono uppercase text-gray-500">Configured Daily Cap</span>
                  <p className="text-lg font-bold text-gray-900 mt-0.5 tabular">
                    <MoneyText paise={activeDailyBudgetPaise} />
                  </p>
                  <span className="text-[11px] text-gray-400">Hard ceiling per calendar day</span>
                </div>
                <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
                  <span className="text-[11px] font-mono uppercase text-gray-500">Promo-Assisted Orders (7d)</span>
                  <p className="text-lg font-bold text-gray-800 mt-0.5 tabular">
                    {promoOrders7d} {promoOrders7d === 1 ? "order" : "orders"}
                  </p>
                  <span className="text-[11px] text-gray-400">Verified ledger orders in last 7 days</span>
                </div>
                <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
                  <span className="text-[11px] font-mono uppercase text-gray-500">Merchant Promo Spend (7d)</span>
                  <p className="text-lg font-bold text-emerald-700 mt-0.5 tabular">
                    <MoneyText paise={promoRestSpend7dPaise} />
                  </p>
                  <span className="text-[11px] text-gray-400">Actual discount funded on delivered orders</span>
                </div>
              </div>

              {canEdit ? (
                <div className="flex flex-wrap items-center gap-3 pt-2">
                  <Label className="text-xs font-medium text-gray-700">Select Daily Budget Cap (₹):</Label>
                  <div className="flex gap-2">
                    {["100", "250", "500", "1000"].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => setAdBudgetRupees(amt)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${adBudgetRupees === amt
                            ? "bg-[#E23744] text-white font-bold"
                            : "border border-gray-200 bg-white text-gray-700 hover:border-gray-300"
                          }`}
                      >
                        ₹{amt}
                      </button>
                    ))}
                  </div>
                  <div className="ml-auto flex gap-2">
                    <Button
                      size="sm"
                      variant={adQuery.data?.isActive ? "outline" : "primary"}
                      onClick={() =>
                        void saveAdCampaign({
                          data: {
                            restaurantId: vendor.restaurantId,
                            dailyBudgetPaise: rupeesToPaise(Number(adBudgetRupees) || 250),
                            isActive: !adQuery.data?.isActive,
                          },
                        }).then(() => qc.invalidateQueries({ queryKey: ["adCampaign"] }))
                      }
                    >
                      {adQuery.data?.isActive ? "Pause Sponsored Placement" : "Activate Sponsored Placement"}
                    </Button>
                  </div>
                </div>
              ) : null}
            </Card>




            {/* Active Offers & Discounts Grid */}
            <div className="grid gap-4 md:grid-cols-2">
              <section className="space-y-2.5">
                <h2 className="font-display text-base font-bold text-gray-900">
                  {t("promotions.restaurantFunded")} ({rest.length})
                </h2>
                {rest.length === 0 ? (
                  <Card className="text-xs text-gray-500 border-gray-200 bg-white shadow-xs p-4">
                    No restaurant-funded offers configured yet. Use the offer templates or the form above to launch a promotion.
                  </Card>
                ) : (
                  rest.map((p) => (
                    <Card key={p.id} className="space-y-2 border-gray-200 bg-white shadow-xs p-4">
                      <div className="flex items-center justify-between">
                        <div className="font-semibold text-sm text-gray-900">{p.name}</div>
                        <span className="rounded border border-gray-300 bg-gray-100 px-2 py-0.5 text-[10px] font-mono uppercase text-emerald-800">
                          {p.kind} · {p.isActive ? "ACTIVE" : "PAUSED"}
                        </span>
                      </div>
                      <p className="text-xs text-gray-500">{p.estimate.narrative}</p>
                      {canEdit ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          className="text-xs"
                          onClick={() =>
                            void savePromotion({
                              data: {
                                restaurantId: vendor.restaurantId,
                                id: p.id,
                                name: p.name,
                                funder: "RESTAURANT",
                                kind: p.kind as PromotionKind,
                                percentOff: p.percent_off ?? undefined,
                                amountPaise: p.amountPaise ?? undefined,
                                minOrderPaise: p.minOrderPaise,
                                maxDiscountPaise: p.maxDiscountPaise,
                                isActive: !p.isActive,
                              },
                            }).then(() => qc.invalidateQueries({ queryKey: ["promos"] }))
                          }
                        >
                          {p.isActive ? t("promotions.pause") : t("promotions.activate")}
                        </Button>
                      ) : null}
                    </Card>
                  ))
                )}
              </section>

              <section className="space-y-2.5">
                <h2 className="font-display text-base font-bold text-gray-900">
                  {t("promotions.platformFunded")} ({plat.length})
                </h2>
                {plat.length === 0 ? (
                  <Card className="text-xs text-gray-500 border-gray-200 bg-white shadow-xs p-4">
                    Approved platform-sponsored campaign subsidies are reconciled in your settlement ledger per scheme terms.
                  </Card>
                ) : (
                  plat.map((p) => (
                    <Card key={p.id} className="space-y-2 border-gray-200 bg-white shadow-xs p-4">
                      <div className="flex items-center justify-between">
                        <div className="font-semibold text-sm text-gray-900">{p.name}</div>
                        <span className="rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-mono uppercase text-emerald-800">
                          {p.kind} · Platform Funded
                        </span>
                      </div>
                      <p className="text-xs text-gray-500">{p.estimate.narrative}</p>
                      <div className="text-xs font-mono font-bold text-emerald-700">
                        Subsidy Value: <MoneyText paise={p.estimate.estimatedDailyCostPaise} />
                      </div>
                    </Card>
                  ))
                )}
              </section>
            </div>
          </>
        )}
      </div>
    </VendorShell>
  );
}
