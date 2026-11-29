import { redirect, createFileRoute, Link } from "@tanstack/react-router";
import { AppShell } from "@/components/rider/app-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardMeta, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage, newIdempotencyKey } from "@/lib/client/errors";

import { useI18n } from "@/lib/rider/i18n-context";
import { formatPaise, computeNextWednesdaySettlementIst, computeNextDailySettlementIst } from "@/lib/rider/money";
import {
  bootstrapRiderFn,
  createTicketFn,
  getEarningsFn,
  getSettlementsFn,
  saveProfileFn,
} from "@/lib/server/rider-fns";
import type { RiderProfile, Settlement } from "@/lib/rider/types";
import {
  AlertCircle,
  ArrowLeft,
  Banknote,
  Building2,
  CalendarClock,
  CheckCircle2,
  Download,
  Edit3,
  FileSpreadsheet,
  FileText,
  Printer,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/settlements")({
  beforeLoad: ({ context }) => {
    if (!context?.sessionUser) throw redirect({ to: "/login" });
  },
  component: SettlementsDesk
});

type Preset = "today" | "yesterday" | "week" | "month";

function parseAcknowledgedSettlements(notes?: string | null): Record<string, string> {
  const result: Record<string, string> = {};
  if (!notes) return result;
  const regex = /ACK_SETTLEMENT:([^@\s|]+)@(\d{4}-\d{2}-\d{2})/g;
  for (const match of notes.matchAll(regex)) {
    result[match[1]] = match[2];
  }
  return result;
}

export function SettlementsDesk() {
  const { t } = useI18n();
  const [preset, setPreset] = useState<Preset>("week");
  const [rider, setRider] = useState<RiderProfile | null>(null);
  const [settlements, setSettlements] = useState<Settlement[]>([]);
  const [earnings, setEarnings] = useState<Awaited<ReturnType<typeof getEarningsFn>> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Self-Service Mandate Update State
  const [editingMandate, setEditingMandate] = useState(false);
  const [upiInput, setUpiInput] = useState("");
  const [bankLast4Input, setBankLast4Input] = useState("");
  const [savingMandate, setSavingMandate] = useState(false);

  // Settlement Acknowledgement State (persisted in PostgreSQL rider profile availabilityNotes)
  const acknowledgedIds = useMemo(
    () => parseAcknowledgedSettlements(rider?.availabilityNotes),
    [rider?.availabilityNotes],
  );
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  // Self-Service Reconciliation Ticket State
  const [disputeNote, setDisputeNote] = useState("");
  const [submittingDispute, setSubmittingDispute] = useState(false);

  const nextPayoutWindow = useMemo(() => computeNextDailySettlementIst(), []);
  const nextWeeklyPayout = useMemo(() => computeNextWednesdaySettlementIst(), []);

  async function loadAll(selectedPreset: Preset) {
    setLoading(true);
    setError(null);
    try {
      const [profileData, settlementsData, earningsData] = await Promise.all([
        bootstrapRiderFn(),
        getSettlementsFn(),
        getEarningsFn({ data: { preset: selectedPreset } }),
      ]);
      setRider(profileData);
      setUpiInput(profileData.payoutUpi ?? "");
      setBankLast4Input(profileData.payoutBankLast4 ?? "");
      setSettlements(settlementsData);
      setEarnings(earningsData);
    } catch (e) {
      setError(errorMessage(e, t("connectionLostBody")));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll(preset);
  }, [preset]);

  async function confirmSettlementSeenFn(settlement: Settlement) {
    if (!rider) {
      toast.error("Rider profile not loaded. Please retry.");
      return;
    }
    setConfirmingId(settlement.id);
    try {
      const stamp = new Date().toISOString();
      const updated = await saveProfileFn({
        data: {
          availabilityNotes: `${rider.availabilityNotes ? `${rider.availabilityNotes} | ` : ""}ACK_SETTLEMENT:${settlement.id}@${stamp.slice(0, 10)}`,
        },
      });
      setRider(updated);
      toast.success(`Settlement batch ${settlement.id.slice(0, 8)} acknowledged in OrderKing Partner Ledger.`);
    } catch (e) {
      toast.error(errorMessage(e, t("actionNotConfirmed")));
    } finally {
      setConfirmingId(null);
    }
  }

  async function handleSaveMandate(e: FormEvent) {
    e.preventDefault();
    if (!upiInput.trim() || !/^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/.test(upiInput.trim())) {
      setError("Please enter a valid UPI VPA handle (e.g., partner@okaxis).");
      return;
    }
    setSavingMandate(true);
    setError(null);
    try {
      const updated = await saveProfileFn({
        data: {
          payoutUpi: upiInput.trim().toLowerCase(),
          payoutBankLast4: bankLast4Input.trim().replace(/\D/g, "").slice(-4) || null,
        },
      });
      setRider(updated);
      setEditingMandate(false);
      toast.success("Bank & UPI settlement mandate updated for upcoming Wednesday payout.");
    } catch (e) {
      setError(errorMessage(e, t("actionNotConfirmed")));
    } finally {
      setSavingMandate(false);
    }
  }

  function downloadCsvVoucher(batch?: Settlement) {
    const rows: string[][] = [
      ["Orderkingpay - Official Partner Settlement & Section 194-O Tax Voucher"],
      ["Statutory Compliance", "Section 9(5) CGST Act & Code on Social Security 2020"],
      ["Partner Name", rider?.fullName || "Verified Delivery Partner"],
      ["Partner ID", rider?.id || "N/A"],
      ["Registered Mobile", rider?.phone || "N/A"],
      ["Payout UPI ID", rider?.payoutUpi || "Not Configured"],
      ["Bank Account Last 4", rider?.payoutBankLast4 ? `XXXX-${rider.payoutBankLast4}` : "UPI Linked"],
      ["Statement Generated At", new Date().toISOString()],
      [],
      ["--- SETTLEMENT BATCH SUMMARY ---"],
      ["Batch ID", "Period Start", "Period End", "Status", "Amount (INR)", "Confirmed Paid At"],
    ];

    const targetBatches = batch ? [batch] : settlements;
    for (const s of targetBatches) {
      rows.push([
        s.id,
        s.periodStart,
        s.periodEnd,
        s.status,
        (s.amountPaise / 100).toFixed(2),
        s.confirmedPaidAt || "Scheduled Wednesday 14:00 IST Batch",
      ]);
    }

    rows.push([]);
    rows.push(["--- ITEMIZED EARNING LEDGER LINES ---"]);
    rows.push(["Line ID", "Timestamp", "Category", "Order Code", "Amount (INR)", "Ledger Note"]);

    for (const line of earnings?.lines ?? []) {
      rows.push([
        line.id,
        line.at,
        line.kind,
        line.orderCode || "N/A",
        (line.amountPaise / 100).toFixed(2),
        `"${(line.note || "").replace(/"/g, '""')}"`,
      ]);
    }

    const csvContent = rows.map((r) => r.join(",")).join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `OrderKing_Settlement_Voucher_${batch ? batch.id.slice(0, 8) : preset}_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast.success("Settlement Voucher CSV downloaded for ITR / Bank income proof.");
  }

  async function handleRaiseReconciliationTicket(e: FormEvent) {
    e.preventDefault();
    if (!disputeNote.trim()) return;
    setSubmittingDispute(true);
    try {
      await createTicketFn({
        data: {
          topic: "PAYMENT_ISSUE",
          message: `[SETTLEMENT RECONCILIATION] ${disputeNote.trim()}`,
          deliveryId: null,
          idempotencyKey: newIdempotencyKey(),
        },
      });
      setDisputeNote("");
      toast.success("Support query submitted.");
    } catch (e) {
      toast.error(errorMessage(e, t("actionNotConfirmed")));
    } finally {
      setSubmittingDispute(false);
    }
  }

  return (
    <AppShell>
      <div className="space-y-6 font-sans">
        {/* 1. HEADER & ORDERKING SETTLEMENT SCHEDULE */}
        <div className="rounded-2xl border border-border bg-card p-6 text-foreground shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Link
                to="/earnings"
                className="inline-flex size-9 items-center justify-center rounded-xl border border-border bg-muted text-foreground hover:bg-muted/80 transition"
                title="Back to Earnings"
              >
                <ArrowLeft className="size-4" />
              </Link>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                    <ShieldCheck className="size-3.5 text-emerald-700" />
                    Direct Bank Transfer
                  </span>
                </div>
                <h1 className="mt-1 font-display text-2xl sm:text-3xl font-bold text-foreground">
                  Payouts &amp; Bank Details
                </h1>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => downloadCsvVoucher()}
                className="inline-flex items-center gap-1.5"
              >
                <FileSpreadsheet className="size-4 text-emerald-700" />
                <span>Download CSV Voucher</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5"
              >
                <Printer className="size-4 text-muted-foreground" />
                <span>Print / Save PDF</span>
              </Button>
            </div>
          </div>

          {/* Human-Style Explanation of Settlement Schedule */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs text-foreground space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5 text-sm">
                  <CalendarClock className="size-4 text-emerald-600 dark:text-emerald-400" />
                  Next-Day Daily Settlement (Default)
                </span>
                <span className="rounded-md bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white">
                  In ~{nextPayoutWindow.hoursRemaining}h
                </span>
              </div>
              <p className="leading-relaxed text-muted-foreground">
                Shifts worked until midnight reconcile at 12:05 AM. Net earnings disburse next day between <strong>10:00 AM &amp; 12:00 PM IST</strong> directly to your bank account or UPI ID.
              </p>
            </div>

            <div className="rounded-xl border border-blue-500/30 bg-blue-500/10 p-4 text-xs text-foreground space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-blue-700 dark:text-blue-300 flex items-center gap-1.5 text-sm">
                  <CalendarClock className="size-4 text-blue-600 dark:text-blue-400" />
                  Weekly Wednesday Sweep
                </span>
                <span className="rounded-md bg-blue-600 px-2 py-0.5 text-[10px] font-bold text-white">
                  In ~{nextWeeklyPayout.hoursRemaining}h
                </span>
              </div>
              <p className="leading-relaxed text-muted-foreground">
                Weekly statement and cumulative earnings disbursed every Wednesday at 14:00 IST via IMPS/NEFT directly to your registered bank account.
              </p>
            </div>
          </div>
        </div>

        {error ? (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 text-xs font-semibold text-rose-800 dark:text-rose-300">
            <AlertCircle className="size-4 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}

        {/* 2. SELF-SERVICE BANK & UPI MANDATE CARD */}
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex size-10 items-center justify-center rounded-xl bg-muted text-foreground">
                <Building2 className="size-5" />
              </div>
              <div>
                <CardTitle>Bank Account &amp; UPI Details</CardTitle>
                <CardMeta>
                  All weekly Wednesday settlements and instant tip transfers are routed to this account
                </CardMeta>
              </div>
            </div>

            <Button
              variant="outline"
              size="sm"
              onClick={() => setEditingMandate((v) => !v)}
              className="inline-flex items-center gap-1.5"
            >
              <Edit3 className="size-3.5" />
              <span>{editingMandate ? "Cancel" : "Update Bank / UPI"}</span>
            </Button>
          </div>

          {editingMandate ? (
            <form
              onSubmit={handleSaveMandate}
              className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-border"
            >
              <div>
                <Label className="text-xs">Verified UPI ID (VPA) *</Label>
                <Input
                  className="mt-1"
                  required
                  placeholder="e.g. name@okaxis or mobile@ybl"
                  value={upiInput}
                  onChange={(e) => setUpiInput(e.target.value.toLowerCase())}
                />
              </div>
              <div>
                <Label className="text-xs">Bank Account Last 4 Digits</Label>
                <Input
                  className="mt-1"
                  maxLength={4}
                  inputMode="numeric"
                  placeholder="e.g. 4821"
                  value={bankLast4Input}
                  onChange={(e) => setBankLast4Input(e.target.value.replace(/\D/g, ""))}
                />
              </div>
              <div className="flex items-end">
                <Button type="submit" className="w-full" disabled={savingMandate}>
                  {savingMandate ? "Saving..." : "Save Bank / UPI"}
                </Button>
              </div>
            </form>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1 text-xs">
              <div className="rounded-xl border border-border bg-bg/60 p-3">
                <span className="text-[11px] text-muted-foreground block">Primary Settlement UPI ID</span>
                <p className="mt-0.5 text-sm font-bold text-fg">
                  {rider?.payoutUpi || "Not configured — click Update"}
                </p>
              </div>
              <div className="rounded-xl border border-border bg-bg/60 p-3">
                <span className="text-[11px] text-muted-foreground block">Linked Bank Account</span>
                <p className="mt-0.5 text-sm font-bold text-fg">
                  {rider?.payoutBankLast4 ? `A/C Ending XXXX-${rider.payoutBankLast4}` : "Settled via UPI"}
                </p>
              </div>
              <div className="rounded-xl border border-border bg-bg/60 p-3">
                <span className="text-[11px] text-muted-foreground block">KYC &amp; Payout Readiness</span>
                <p className="mt-0.5 text-sm font-bold text-online">
                  {rider?.kycStatus === "VERIFIED"
                    ? "Verified & Active for Payout"
                    : `KYC Status: ${rider?.kycStatus || "PENDING"}`}
                </p>
              </div>
            </div>
          )}
        </Card>

        {/* 3. PERIOD EARNINGS & CASH RECONCILIATION BREAKDOWN */}
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>OrderKing Ledger Reconciliation Breakdown</CardTitle>
              <CardMeta>
                Real-time computation of delivery payouts, incentives, tips, and COD cash in hand
              </CardMeta>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(["today", "yesterday", "week", "month"] as const).map((p) => (
                <Button
                  key={p}
                  size="sm"
                  variant={preset === p ? "default" : "outline"}
                  onClick={() => setPreset(p)}
                >
                  {t(p === "week" ? "thisWeek" : p === "month" ? "thisMonth" : p)}
                </Button>
              ))}
              <Button
                size="sm"
                variant="outline"
                onClick={() => void loadAll(preset)}
                disabled={loading}
                title="Refresh Ledger"
              >
                <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
              </Button>
            </div>
          </div>

          {earnings ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="rounded-xl border border-border bg-bg/50 p-3.5">
                <span className="text-[11px] font-medium text-muted-foreground block">
                  {t("payout")}
                </span>
                <span className="mt-1 block font-display text-xl font-bold text-fg">
                  {formatPaise(earnings.totals.payout)}
                </span>
              </div>
              <div className="rounded-xl border border-border bg-bg/50 p-3.5">
                <span className="text-[11px] font-medium text-muted-foreground block">
                  {t("incentive")} &amp; Adjustments
                </span>
                <span className="mt-1 block font-display text-xl font-bold text-fg">
                  {formatPaise(earnings.totals.incentive + earnings.totals.adjustment)}
                </span>
              </div>
              <div className="rounded-xl border border-border bg-bg/50 p-3.5">
                <span className="text-[11px] font-medium text-muted-foreground block">
                  {t("customerTip")} (₹0 Platform Fee)
                </span>
                <span className="mt-1 block font-display text-xl font-bold text-online">
                  {formatPaise(earnings.totals.tip ?? 0)}
                </span>
              </div>
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3.5 text-emerald-700 dark:text-emerald-300">
                <span className="text-[11px] font-bold uppercase text-emerald-700 dark:text-emerald-300 block">
                  {t("netPayable")}
                </span>
                <span className="mt-1 block font-display text-2xl font-extrabold text-emerald-700 dark:text-emerald-300">
                  {formatPaise(earnings.totals.netPayable)}
                </span>
              </div>
            </div>
          ) : null}

          {earnings ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1 text-xs">
              <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
                <span className="text-muted-foreground">{t("cashCollectedLabel")} (COD)</span>
                <span className="font-bold">{formatPaise(earnings.totals.cashCollected)}</span>
              </div>
              <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
                <span className="text-muted-foreground">{t("cashReconciled")}</span>
                <span className="font-bold">{formatPaise(earnings.totals.cashReconciled)}</span>
              </div>
              <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
                <span className="text-muted-foreground">{t("deduction")}</span>
                <span className="font-bold">{formatPaise(earnings.totals.deduction)}</span>
              </div>
            </div>
          ) : null}
        </Card>

        {/* 4. WEEKLY SETTLEMENT BATCHES & VOUCHER ACKNOWLEDGEMENT */}
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Banknote className="size-5 text-primary" />
              <div>
                <CardTitle>Settlement Batches &amp; Payment Vouchers</CardTitle>
                <CardMeta>
                  Verify your weekly settlement batches and download official CSV/PDF vouchers for bank loans or ITR filing
                </CardMeta>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            {settlements.length === 0 ? (
              <p className="text-xs text-muted-foreground">No settlement batches recorded yet.</p>
            ) : null}
            {settlements.map((s) => {
              const ackTimestamp = acknowledgedIds[s.id];
              const isConfirmed = Boolean(s.confirmedPaidAt || ackTimestamp);
              return (
                <div
                  key={s.id}
                  className="rounded-xl border border-border bg-bg/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-fg">
                        Batch #{s.id.slice(0, 10).toUpperCase()}
                      </span>
                      <Badge
                        tone={
                          s.status === "PAID"
                            ? "online"
                            : s.status === "FAILED" || s.status === "DISPUTED"
                              ? "offline"
                              : "busy"
                        }
                      >
                        {s.status}
                      </Badge>
                      {isConfirmed && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                          <CheckCircle2 className="size-3" />
                          Statement Verified by Partner
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Settlement Period: <strong>{s.periodStart}</strong> to{" "}
                      <strong>{s.periodEnd}</strong>
                      {s.confirmedPaidAt ? ` · Paid at ${s.confirmedPaidAt.slice(0, 16)}` : " · Scheduled for Wednesday 14:00 IST Batch"}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                    <span className="font-display text-2xl font-bold text-fg mr-2">
                      {formatPaise(s.amountPaise)}
                    </span>

                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => downloadCsvVoucher(s)}
                      className="inline-flex items-center gap-1.5"
                    >
                      <Download className="size-3.5" />
                      <span>Voucher CSV</span>
                    </Button>

                    <Button
                      size="sm"
                      variant={isConfirmed ? "outline" : "default"}
                      disabled={confirmingId === s.id || isConfirmed}
                      onClick={() => void confirmSettlementSeenFn(s)}
                    >
                      {confirmingId === s.id
                        ? "Recording..."
                        : isConfirmed
                          ? "Acknowledged"
                          : "Acknowledge Statement"}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>

        {/* 5. Statement & Support */}
        <div className="grid gap-6 lg:grid-cols-2">
          <Card className="space-y-3">
            <div className="flex items-center gap-2">
              <FileText className="size-5 text-primary" />
              <CardTitle>Tax &amp; Income Statement</CardTitle>
            </div>
            <p className="text-xs text-muted-foreground leading-relaxed">
              All calculated delivery fares, incentives, and customer tips are remitted to your bank account without platform service fee deductions.
            </p>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Use the <em>Download CSV Voucher</em> or <em>Print / Save PDF</em> buttons above for your records and loan verifications.
            </p>
          </Card>

          <Card className="space-y-3">
            <CardTitle>Need Help with a Payout?</CardTitle>
            <CardMeta>
              Have a question about a payout amount or transfer status? Submit a query to Support.
            </CardMeta>
            <form onSubmit={handleRaiseReconciliationTicket} className="space-y-2.5 pt-1">
              <Input
                placeholder="Describe order code, batch date, or payout query..."
                value={disputeNote}
                onChange={(e) => setDisputeNote(e.target.value)}
                required
              />
              <Button type="submit" size="sm" disabled={submittingDispute || !disputeNote.trim()}>
                {submittingDispute ? "Submitting..." : "Submit Payout Query"}
              </Button>
            </form>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
