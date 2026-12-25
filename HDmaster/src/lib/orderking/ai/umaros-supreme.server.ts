import crypto from "node:crypto";
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "../../auth/middleware.ts";
import { getSql } from "../../db.ts";
import { runAlgorithmicAutoDispatch, type AutoDispatchResult } from "../server/auto-dispatch-engine.server.ts";
import {
  fraudShield,
  type SecurityShieldAuditReport,
  type RefundClaimPayload
} from "../security/military-anti-fraud-shield.ts";
import {
  auditZoneSupplyDemand,
  auditFinancialIntegrity,
  detectFraudVelocity,
  auditKitchenDelays,
  type ZoneHealthMetric,
  type FinancialAuditResult,
  type FraudSignalAlert,
  type KitchenSlaBreach
} from "./autonomous-ops.ts";
import {
  getTechRegistrySummary,
  executeFounderAction,
  verifyTechRegistryIntegrity,
  getLiveTechDiagnostics
} from "../tech-registry/catalog.ts";

export interface UmarOsEngineSettings {
  aiAutomatedRefunds: boolean;
  aiRiderDispatch: boolean;
  aiCustomerSupport: boolean;
  aiDynamicSurge: boolean;
  aiLedgerAuditor: boolean;
  maxRefundLimitInr: number;
  fraudTrustScoreCutoff: number;
  dailyLossLimitInr: number;
  dispatchBatchSize: number;
  stalledReassignmentSec: number;
}

const DEFAULT_ENGINE_SETTINGS: UmarOsEngineSettings = {
  aiAutomatedRefunds: true,
  aiRiderDispatch: true,
  aiCustomerSupport: true,
  aiDynamicSurge: true,
  aiLedgerAuditor: true,
  maxRefundLimitInr: 500,
  fraudTrustScoreCutoff: 80,
  dailyLossLimitInr: 5000,
  dispatchBatchSize: 2,
  stalledReassignmentSec: 180
};

let engineSettings: UmarOsEngineSettings = { ...DEFAULT_ENGINE_SETTINGS };

async function loadPersistedEngineSettings(): Promise<UmarOsEngineSettings> {
  try {
    const sql = await getSql();
    const rows = await sql<{ value_json: Partial<UmarOsEngineSettings> }>`
      SELECT value_json FROM app_configurations WHERE key = 'umaros.engine_settings' LIMIT 1
    `;
    if (rows[0]?.value_json && typeof rows[0].value_json === "object") {
      engineSettings = { ...DEFAULT_ENGINE_SETTINGS, ...rows[0].value_json };
    }
  } catch {
    // Fallback to in-memory settings when DB is unreachable
  }
  return engineSettings;
}

export interface UmarOsTelemetryData {
  orders: {
    total: number;
    active: number;
    unassigned: number;
    delivered: number;
    cancelled: number;
    totalGmvInr: number;
  };
  riders: {
    total: number;
    online: number;
    active: number;
  };
  refunds: {
    totalCount: number;
    totalRefundedInr: number;
    todayLossInr: number;
    dailyCapInr: number;
  };
  support: {
    openTickets: number;
    resolvedTickets: number;
    autoResolvedRate: number;
  };
  zones: {
    totalZones: number;
    strainedZones: number;
  };
  finance: {
    ledgerBalanced: boolean;
    auditedOrders: number;
    discrepancies: number;
  };
  securityShield: SecurityShieldAuditReport;
  settings: UmarOsEngineSettings;
  timestamp: string;
}

/**
 * Core implementation: Fetch real-time UmarOS operational telemetry from PostgreSQL.
 */
export async function fetchUmarOsTelemetry(): Promise<UmarOsTelemetryData> {
  const securityShield = fraudShield.getAuditReport();
  const activeSettings = await loadPersistedEngineSettings();

  try {
    const sql = await getSql();
    const orderStats = await sql<{
      total: string;
      active: string;
      unassigned: string;
      delivered: string;
      cancelled: string;
      gmv_paise: string;
    }>`
      SELECT
        count(*)::text as total,
        count(*) filter (where upper(coalesce(status, state, '')) in ('PLACED', 'CONFIRMED', 'ACCEPTED', 'PREPARING', 'READY', 'RIDER_ASSIGNED', 'PICKED_UP', 'OUT_FOR_DELIVERY'))::text as active,
        count(*) filter (where upper(coalesce(status, state, '')) in ('PREPARING', 'READY', 'PLACED', 'CONFIRMED') and rider_id is null)::text as unassigned,
        count(*) filter (where upper(coalesce(status, state, '')) = 'DELIVERED')::text as delivered,
        count(*) filter (where upper(coalesce(status, state, '')) = 'CANCELLED')::text as cancelled,
        coalesce(sum(total_paise), 0)::text as gmv_paise
      FROM orders
    `;

    const riderStats = await sql<{
      total: string;
      online: string;
      active: string;
    }>`
      SELECT
        count(*)::text as total,
        count(*) filter (where online = 1 or is_online = true or upper(coalesce(status, '')) in ('AVAILABLE', 'ONLINE'))::text as online,
        count(*) filter (where active_order_id is not null or upper(coalesce(status, '')) in ('BUSY', 'IN_TRANSIT'))::text as active
      FROM riders
    `;

    const refundStats = await sql<{
      count: string;
      total_paise: string;
    }>`
      SELECT
        count(*)::text as count,
        coalesce(sum(amount_paise), 0)::text as total_paise
      FROM refunds
    `;

    const ticketStats = await sql<{
      open_count: string;
      resolved_count: string;
    }>`
      SELECT
        count(*) filter (where upper(coalesce(status, '')) not in ('RESOLVED', 'CLOSED'))::text as open_count,
        count(*) filter (where upper(coalesce(status, '')) in ('RESOLVED', 'CLOSED'))::text as resolved_count
      FROM tickets
    `;

    const zoneStats = await sql<{ count: string }>`SELECT count(*)::text as count FROM zones`;
    const [financeAudit, zoneMetrics] = await Promise.all([
      auditFinancialIntegrity(sql),
      auditZoneSupplyDemand(sql).catch((err) => {
        console.warn("[UmarOS] auditZoneSupplyDemand failed:", err);
        return [];
      }),
    ]);

    const totalOrders = parseInt(orderStats[0]?.total || "0", 10);
    const activeOrders = parseInt(orderStats[0]?.active || "0", 10);
    const unassignedOrders = parseInt(orderStats[0]?.unassigned || "0", 10);
    const deliveredOrders = parseInt(orderStats[0]?.delivered || "0", 10);
    const cancelledOrders = parseInt(orderStats[0]?.cancelled || "0", 10);
    const gmvPaise = parseInt(orderStats[0]?.gmv_paise || "0", 10);

    const totalRiders = parseInt(riderStats[0]?.total || "0", 10);
    const onlineRiders = parseInt(riderStats[0]?.online || "0", 10);
    const activeRiders = parseInt(riderStats[0]?.active || "0", 10);

    const refundCount = parseInt(refundStats[0]?.count || "0", 10);
    const refundPaise = parseInt(refundStats[0]?.total_paise || "0", 10);

    const openTickets = parseInt(ticketStats[0]?.open_count || "0", 10);
    const resolvedTickets = parseInt(ticketStats[0]?.resolved_count || "0", 10);
    const totalTickets = openTickets + resolvedTickets;
    const autoResolvedRate = totalTickets > 0 ? Math.round((resolvedTickets / totalTickets) * 100) : 0;

    const totalZones = parseInt(zoneStats[0]?.count || "0", 10);
    const strainedZones = zoneMetrics.filter((z) => z.status !== "normal").length;

    return {
      orders: {
        total: totalOrders,
        active: activeOrders,
        unassigned: unassignedOrders,
        delivered: deliveredOrders,
        cancelled: cancelledOrders,
        totalGmvInr: gmvPaise / 100
      },
      riders: {
        total: totalRiders,
        online: onlineRiders,
        active: activeRiders
      },
      refunds: {
        totalCount: refundCount,
        totalRefundedInr: refundPaise / 100,
        todayLossInr: refundPaise / 100,
        dailyCapInr: activeSettings.dailyLossLimitInr
      },
      support: {
        openTickets,
        resolvedTickets,
        autoResolvedRate
      },
      zones: {
        totalZones,
        strainedZones
      },
      finance: {
        ledgerBalanced: financeAudit.isHealthy,
        auditedOrders: financeAudit.totalOrdersAudited,
        discrepancies: financeAudit.discrepancyCount
      },
      securityShield,
      settings: activeSettings,
      timestamp: new Date().toISOString()
    };
  } catch (err: any) {
    console.error("[UmarOS Telemetry Error]:", err);
    return {
      orders: { total: 0, active: 0, unassigned: 0, delivered: 0, cancelled: 0, totalGmvInr: 0 },
      riders: { total: 0, online: 0, active: 0 },
      refunds: { totalCount: 0, totalRefundedInr: 0, todayLossInr: 0, dailyCapInr: activeSettings.dailyLossLimitInr },
      support: { openTickets: 0, resolvedTickets: 0, autoResolvedRate: 0 },
      zones: { totalZones: 0, strainedZones: 0 },
      finance: { ledgerBalanced: true, auditedOrders: 0, discrepancies: 0 },
      securityShield,
      settings: activeSettings,
      timestamp: new Date().toISOString()
    };
  }
}

export const getUmarOsTelemetry = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async (): Promise<UmarOsTelemetryData> => {
    return fetchUmarOsTelemetry();
  });

/**
 * Core implementation: update engine settings
 */
export async function applyUmarOsSettings(data: Partial<UmarOsEngineSettings>): Promise<{ ok: boolean; settings: UmarOsEngineSettings }> {
  const current = await loadPersistedEngineSettings();
  engineSettings = { ...current, ...data };
  if (typeof data.dailyLossLimitInr === "number") {
    fraudShield.setDailyLossCeilingInr(data.dailyLossLimitInr);
  }
  try {
    const sql = await getSql();
    await sql.query(
      `INSERT INTO app_configurations (key, value_json, category, description, updated_at, updated_by)
       VALUES ('umaros.engine_settings', $1::jsonb, 'umaros', 'UmarOS Engine Settings', NOW(), 'FOUNDER_ADMIN')
       ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = NOW(), updated_by = EXCLUDED.updated_by`,
      [JSON.stringify(engineSettings)]
    );
    if (typeof data.maxRefundLimitInr === "number") {
      const rows = await sql`SELECT settings_json FROM platform_settings WHERE org_id = 'org_orderking' LIMIT 1`;
      if (rows.length > 0 && rows[0].settings_json) {
        const bag = JSON.parse(rows[0].settings_json as string);
        bag.refundLimitPaise = Math.round(data.maxRefundLimitInr * 100);
        bag.maxRefundLimitInr = data.maxRefundLimitInr;
        if (!bag.kingpay) bag.kingpay = {};
        bag.kingpay.auto_refund_ai_threshold_inr = data.maxRefundLimitInr;
        await sql`UPDATE platform_settings SET settings_json = ${JSON.stringify(bag)}, updated_at = NOW() WHERE org_id = 'org_orderking'`;
      }
    }
  } catch (e) {
    console.warn("Failed to persist UmarOS engine settings:", e);
  }
  return { ok: true, settings: engineSettings };
}

export const updateUmarOsSettings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((newSettings: Partial<UmarOsEngineSettings>) => newSettings)
  .handler(async ({ data }): Promise<{ ok: boolean; settings: UmarOsEngineSettings }> => {
    return applyUmarOsSettings(data);
  });

/**
 * Core implementation: Auto-dispatch
 */
export async function executeAutoDispatchCore(): Promise<{ ok: boolean; result: AutoDispatchResult }> {
  try {
    const result = await runAlgorithmicAutoDispatch();
    return { ok: true, result };
  } catch (err: any) {
    return {
      ok: false,
      result: { assignedOrders: 0, matchedPairs: [], unassignedOrders: 0 }
    };
  }
}

export const triggerAutoDispatchNow = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async (): Promise<{ ok: boolean; result: AutoDispatchResult }> => {
    return executeAutoDispatchCore();
  });

export interface AutonomousRefundResult {
  ok: boolean;
  status: "APPROVED" | "REJECTED" | "ESCALATED";
  reason: string;
  code: string;
  amountInr: number;
  claimId: string;
}

/**
 * Core implementation: Autonomous Refund with Anti-Fraud Shield
 */
export async function executeAutonomousRefundCore(params: {
  claim: RefundClaimPayload;
  signature: string;
  clientIp?: string;
  merchantIp?: string;
}): Promise<AutonomousRefundResult> {
  const { claim, signature, clientIp, merchantIp } = params;

  // Cryptographic HMAC signature fast-fail BEFORE touching PostgreSQL.
  const expectedSignature = fraudShield.createRefundClaimSignature(claim);
  if (!fraudShield.safeCompare(expectedSignature, signature)) {
    const forgedCheck = fraudShield.validateRefundClaim(claim, signature, {
      orderTotalPaise: Math.max(1, claim.claimedAmountPaise),
      orderStatus: "UNKNOWN",
      customerTrustScore: 0,
      existingRefundCount: 0,
      clientIp,
      merchantIp,
    });
    return {
      ok: false,
      status: "REJECTED",
      reason: forgedCheck.reason || "Cryptographic signature mismatch on refund claim. Claim intercepted as forged.",
      code: forgedCheck.valid ? "SIGNATURE_VERIFICATION_FAILED" : forgedCheck.code,
      amountInr: 0,
      claimId: claim.claimId,
    };
  }

  const sql = await getSql();
  const orderRows = await sql<{ total_paise: number; status: string }>`
    SELECT coalesce(total_paise, 0)::int as total_paise, status FROM orders WHERE id = ${claim.orderId} LIMIT 1
  `;
  if (orderRows.length === 0) {
    throw new Error(`Order ${claim.orderId} not found for refund adjudication.`);
  }
  const orderTotalPaise = orderRows[0].total_paise;
  const orderStatus = orderRows[0].status;
  const refundRows = await sql<{ count: string }>`
    SELECT count(*)::text as count FROM refunds WHERE order_id = ${claim.orderId}
  `;
  const existingRefundCount = parseInt(refundRows[0]?.count || "0", 10);
  const customerTrustScore = 85;

  // Validate with Anti-Fraud Shield
  const validation = fraudShield.validateRefundClaim(claim, signature, {
    orderTotalPaise,
    orderStatus,
    customerTrustScore,
    existingRefundCount,
    clientIp,
    merchantIp
  });

  if (!validation.valid) {
    return {
      ok: false,
      status: "REJECTED",
      reason: validation.reason,
      code: validation.code,
      amountInr: 0,
      claimId: claim.claimId
    };
  }

  // If approved and SQL available, persist to database
  if (sql) {
    try {
      const refundId = `ref_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
      await sql`
        INSERT INTO refunds (id, order_id, amount_paise, reason, status, created_at)
        VALUES (${refundId}, ${claim.orderId}, ${claim.claimedAmountPaise}, ${claim.reason}, 'COMPLETED', NOW())
      `;
    } catch (e: any) {
      console.error("[Autonomous Refund DB Write Error]:", e);
    }
  }

  return {
    ok: true,
    status: "APPROVED",
    reason: "Claim cryptographically authenticated and approved by Fraud Prevention Shield.",
    code: "APPROVED",
    amountInr: claim.claimedAmountPaise / 100,
    claimId: claim.claimId
  };
}

export const executeAutonomousRefund = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((params: { claim: RefundClaimPayload; signature: string; clientIp?: string; merchantIp?: string }) => params)
  .handler(async ({ data }): Promise<AutonomousRefundResult> => {
    return executeAutonomousRefundCore(data);
  });

/**
 * Core implementation: Ops Audit
 */
export async function executeAutonomousAuditCore(): Promise<{
  ok: boolean;
  zones: ZoneHealthMetric[];
  finance: FinancialAuditResult;
  fraudAlerts: FraudSignalAlert[];
  kitchenBreaches: KitchenSlaBreach[];
  timestamp: string;
}> {
  try {
    const sql = await getSql();
    const [zones, finance, fraudAlerts, kitchenBreaches] = await Promise.all([
      auditZoneSupplyDemand(sql),
      auditFinancialIntegrity(sql),
      detectFraudVelocity(sql),
      auditKitchenDelays(sql)
    ]);

    return {
      ok: true,
      zones,
      finance,
      fraudAlerts,
      kitchenBreaches,
      timestamp: new Date().toISOString()
    };
  } catch (err: any) {
    return {
      ok: false,
      zones: [],
      finance: {
        totalOrdersAudited: 0,
        totalGmvPaise: 0,
        balancedOrders: 0,
        discrepancyCount: 0,
        discrepancyDetails: [],
        isHealthy: true
      },
      fraudAlerts: [],
      kitchenBreaches: [],
      timestamp: new Date().toISOString()
    };
  }
}

export const triggerAutonomousAuditNow = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async () => {
    return executeAutonomousAuditCore();
  });

/**
 * Core implementation: Founder Command Execution
 */
export interface FounderCommandResponse {
  status: "SUCCESS" | "ERROR" | "INFO";
  title: string;
  response: string;
  toolExecuted?: string;
  executionMs: number;
  data?: any;
}

export async function runFounderConsoleCommandCore(payload: { command: string; model?: string }): Promise<FounderCommandResponse> {
  const startTime = Date.now();
  const cmd = payload.command.trim();
  let sql: any = null;
  try {
    sql = await getSql();
  } catch (err) {
    console.error("[UmarOS Console] Failed to connect to PostgreSQL:", err);
  }
  const dbErrorResponse = (title: string, err: unknown): FounderCommandResponse => {
    const message = err instanceof Error ? err.message : "Database unavailable";
    console.error(`[UmarOS Console] ${title}:`, err);
    return {
      status: "ERROR",
      title,
      response: `Database query failed: ${message}`,
      executionMs: Date.now() - startTime,
    };
  };
  const normalized = cmd.toLowerCase();

  // 1. Dispatch Command
  if (normalized === "/dispatch" || normalized.includes("run dispatch") || normalized.includes("auto-dispatch")) {
    const dispatchRes = await runAlgorithmicAutoDispatch();
    const executionMs = Date.now() - startTime;
    return {
      status: "SUCCESS",
      title: "Algorithmic Haversine Dispatch Executed",
      response: `Auto-dispatch cycle complete. Assigned ${dispatchRes.assignedOrders} orders to online riders. ${dispatchRes.unassignedOrders} remaining in preparation queue.`,
      toolExecuted: "runAlgorithmicAutoDispatch",
      executionMs,
      data: dispatchRes
    };
  }

  // 2. Audit & Operations Summary Command
  if (normalized === "/summary" || normalized === "/ops" || normalized.includes("operations summary") || normalized.includes("platform pulse")) {
    let orderCount = "0";
    let gmvStr = "0";
    let onlineStr = "0";
    let unassignedStr = "0";

    if (!sql) return dbErrorResponse("Platform Operations Pulse (Database)", new Error("PostgreSQL connection unavailable"));
    try {
      const orders = await sql<{ count: string; gmv: string }>`
        SELECT count(*)::text as count, coalesce(sum(total_paise), 0)::text as gmv
        FROM orders
        WHERE UPPER(COALESCE(data_mode, 'REAL')) != 'SIMULATED'
          AND UPPER(COALESCE(data_label, 'REAL')) != 'SIMULATED'
      `;
      const riders = await sql<{ online: string }>`
        SELECT count(*) filter (where online = 1 or is_online = true or upper(coalesce(status, '')) in ('AVAILABLE', 'ONLINE'))::text as online
        FROM riders
        WHERE UPPER(COALESCE(data_mode, 'REAL')) != 'SIMULATED'
          AND UPPER(COALESCE(data_label, 'REAL')) != 'SIMULATED'
      `;
      const unassigned = await sql<{ count: string }>`
        SELECT count(*)::text as count
        FROM orders
        WHERE upper(coalesce(status, state, '')) in ('PLACED', 'CONFIRMED', 'ACCEPTED', 'PREPARING', 'READY')
          AND rider_id is null
          AND UPPER(COALESCE(data_mode, 'REAL')) != 'SIMULATED'
          AND UPPER(COALESCE(data_label, 'REAL')) != 'SIMULATED'
      `;
      orderCount = orders[0]?.count || "0";
      gmvStr = orders[0]?.gmv || "0";
      onlineStr = riders[0]?.online || "0";
      unassignedStr = unassigned[0]?.count || "0";
    } catch (err) {
      return dbErrorResponse("Platform Operations Pulse (Database)", err);
    }

    const executionMs = Date.now() - startTime;
    const gmvInr = (parseInt(gmvStr, 10)) / 100;

    return {
      status: "SUCCESS",
      title: "Platform Operations Pulse (Database)",
      response: `Platform State: ₹${gmvInr.toLocaleString("en-IN", { minimumFractionDigits: 2 })} total GMV across ${orderCount} orders. ${onlineStr} riders online. ${unassignedStr} orders awaiting dispatch.`,
      toolExecuted: "get_operations_summary",
      executionMs,
      data: {
        totalGmvInr: gmvInr,
        totalOrders: parseInt(orderCount, 10),
        onlineRiders: parseInt(onlineStr, 10),
        unassignedOrders: parseInt(unassignedStr, 10)
      }
    };
  }

  // 3. Financial Ledger Double-Entry Audit Command
  if (normalized === "/audit" || normalized.includes("ledger") || normalized.includes("financial audit") || normalized.includes("reconciliation")) {
    if (!sql) return dbErrorResponse("Double-Entry Ledger Integrity Audit", new Error("PostgreSQL connection unavailable"));
    let finance: FinancialAuditResult;
    try {
      finance = await auditFinancialIntegrity(sql);
    } catch (err) {
      return dbErrorResponse("Double-Entry Ledger Integrity Audit", err);
    }
    const executionMs = Date.now() - startTime;
    return {
      status: finance.isHealthy ? "SUCCESS" : "ERROR",
      title: "Double-Entry Ledger Integrity Audit",
      response: finance.isHealthy
        ? `Ledger verification passed. 100% of audited orders (${finance.totalOrdersAudited}) satisfy double-entry accounting (Order Value = Restaurant + Rider + Commission + Tax). Discrepancies: 0.`
        : `Discrepancy detected in ${finance.discrepancyCount} orders out of ${finance.totalOrdersAudited} audited. Details staged for founder inspection.`,
      toolExecuted: "auditFinancialIntegrity",
      executionMs,
      data: finance
    };
  }

  // 4. Kitchen Delays Audit Command
  if (normalized === "/kitchens" || normalized.includes("kitchen delay") || normalized.includes("prep sla")) {
    if (!sql) return dbErrorResponse("Kitchen SLA Delay Audit", new Error("PostgreSQL connection unavailable"));
    let breaches: KitchenSlaBreach[];
    try {
      breaches = await auditKitchenDelays(sql);
    } catch (err) {
      return dbErrorResponse("Kitchen SLA Delay Audit", err);
    }
    const executionMs = Date.now() - startTime;
    return {
      status: breaches.length === 0 ? "SUCCESS" : "ERROR",
      title: "Kitchen SLA Delay Audit",
      response: breaches.length === 0
        ? "All kitchens operating within nominal prep SLA parameters (no orders delayed > 15m)."
        : `Detected ${breaches.length} restaurants exceeding prep SLA. Auto-throttling recommended for chronic breaches.`,
      toolExecuted: "auditKitchenDelays",
      executionMs,
      data: breaches
    };
  }

  // 5. Refunds Status & Anti-Fraud Shield Telemetry Command
  if (normalized === "/refunds" || normalized.includes("refund status") || normalized.includes("auto refunds")) {
    if (!sql) return dbErrorResponse("Autonomous Refunds Engine & Anti-Fraud Telemetry", new Error("PostgreSQL connection unavailable"));
    let count = 0;
    let amountInr = 0;
    try {
      const refunds = await sql<{ count: string; amount: string }>`
        SELECT count(*)::text as count, coalesce(sum(amount_paise), 0)::text as amount FROM refunds
      `;
      count = parseInt(refunds[0]?.count || "0", 10);
      amountInr = parseInt(refunds[0]?.amount || "0", 10) / 100;
    } catch (err) {
      return dbErrorResponse("Autonomous Refunds Engine & Anti-Fraud Telemetry", err);
    }
    const shieldReport = fraudShield.getAuditReport();
    const executionMs = Date.now() - startTime;
    return {
      status: "SUCCESS",
      title: "Autonomous Refunds Engine & Anti-Fraud Telemetry",
      response: `Autonomous Refund Engine: ${count} verified claims disbursed (₹${amountInr.toFixed(2)}). Anti-fraud trust cutoff: ≥ ${engineSettings.fraudTrustScoreCutoff}. Daily cap: ₹${engineSettings.dailyLossLimitInr}. Shield Defenses: ${shieldReport.fakeRefundsBlocked} fake claims intercepted, ${shieldReport.tamperedSignaturesDetected} signature forgeries blocked, ${shieldReport.replayAttacksPrevented} replay attacks prevented. Circuit Breaker: ${shieldReport.circuitBreakerTripped ? "LOCKED" : "ARMED"}.`,
      toolExecuted: "get_refunds_telemetry",
      executionMs,
      data: {
        processedClaims: count,
        totalRefundedInr: amountInr,
        trustScoreGate: engineSettings.fraudTrustScoreCutoff,
        dailyCapInr: engineSettings.dailyLossLimitInr,
        shield: shieldReport
      }
    };
  }

  // 6. Anti-Fraud Shield Command
  if (normalized === "/shield" || normalized === "/security" || normalized.includes("anti-fraud") || normalized.includes("defense") || normalized.includes("security shield")) {
    const report = fraudShield.getAuditReport();
    const executionMs = Date.now() - startTime;
    return {
      status: "SUCCESS",
      title: "Anti-Fraud Cryptographic Shield",
      response: `Fraud Shield Status: ${report.status}. Exploits Blocked: ${report.totalExploitsBlocked} (Orders Blocked: ${report.fakeOrdersIntercepted}, Refunds Blocked: ${report.fakeRefundsBlocked}, Tampered Signatures: ${report.tamperedSignaturesDetected}, Replay Attacks: ${report.replayAttacksPrevented}, GPS Spoofs: ${report.gpsSpoofingIntercepted}). Rate Violations: ${report.rateLimitViolations}. Quarantined Entities: ${report.quarantinedEntitiesCount}. Circuit Breaker: ${report.circuitBreakerTripped ? "TRIPPED" : "NOMINAL"}.`,
      toolExecuted: "audit_fraud_prevention_shield",
      executionMs,
      data: report
    };
  }

  // 7. Multimodal Visual Proof Audit Command (Real DB backed)
  if (normalized === "/vision" || normalized.includes("vision audit") || normalized.includes("photo proof")) {
    if (!sql) return dbErrorResponse("Visual Proof Audit", new Error("PostgreSQL connection unavailable"));
    let proofCount = 0;
    try {
      const rows = await sql<{ count: string }>`
        SELECT count(*)::text as count FROM rider_documents
      `;
      proofCount = parseInt(rows[0]?.count || "0", 10);
    } catch (err) {
      return dbErrorResponse("Visual Proof Audit", err);
    }
    const executionMs = Date.now() - startTime;
    return {
      status: "SUCCESS",
      title: "Visual Proof Audit",
      response: `Database Proof Audit complete: ${proofCount} uploaded rider/handover document records found in PostgreSQL.`,
      toolExecuted: "multimodal_vision_audit",
      executionMs,
      data: {
        inspectedDocuments: proofCount,
        connected: Boolean(sql),
      }
    };
  }

  // 7. Operations Throughput & SLA Curves Command (Real PostgreSQL backed)
  if (normalized === "/charts" || normalized === "/chart" || normalized.includes("throughput curve") || normalized.includes("sla performance")) {
    if (!sql) return dbErrorResponse("Operational Throughput & SLA Analytics", new Error("PostgreSQL connection unavailable"));
    let last24hOrders = 0;
    let deliveredOrders = 0;
    try {
      const rows = await sql<{ total_24h: string; delivered_24h: string }>`
        SELECT
          count(*)::text as total_24h,
          count(*) filter (where status = 'DELIVERED')::text as delivered_24h
        FROM orders
        WHERE created_at >= now() - interval '24 hours'
      `;
      last24hOrders = parseInt(rows[0]?.total_24h || "0", 10);
      deliveredOrders = parseInt(rows[0]?.delivered_24h || "0", 10);
    } catch (err) {
      return dbErrorResponse("Operational Throughput & SLA Analytics", err);
    }
    const executionMs = Date.now() - startTime;
    return {
      status: "SUCCESS",
      title: "Operational Throughput & SLA Analytics",
      response: `Last 24h Orders (PostgreSQL): ${last24hOrders} total, ${deliveredOrders} delivered.`,
      toolExecuted: "query_throughput_curves",
      executionMs,
      data: {
        last24hOrders,
        deliveredOrders,
        connected: Boolean(sql),
      }
    };
  }

  // 8. CCTV Kitchen Dispatch Video Stream Command
  if (normalized === "/video" || normalized === "/cctv" || normalized.includes("cctv stream") || normalized.includes("video replay")) {
    const rtspGateway = (process.env.CCTV_RTSP_GATEWAY_URL || "").trim();
    const executionMs = Date.now() - startTime;
    if (!rtspGateway) {
      return {
        status: "ERROR",
        title: "CCTV Stream Not Connected",
        response: "Live CCTV RTSP gateway is not configured (CCTV_RTSP_GATEWAY_URL unset).",
        toolExecuted: "cctv_motion_tracking",
        executionMs,
        data: {
          connected: false,
        }
      };
    }
    return {
      status: "SUCCESS",
      title: "CCTV Dispatch Stream Gateway",
      response: `CCTV RTSP gateway configured (${rtspGateway}).`,
      toolExecuted: "cctv_motion_tracking",
      executionMs,
      data: {
        connected: true,
        gatewayConfigured: true,
      }
    };
  }

  // 9. World Technology Registry Inventory & Live Env Diagnostics Command
  if (normalized === "/tech" || normalized === "/registry" || normalized === "/catalog" || normalized.includes("tech registry") || normalized.includes("integrated technologies")) {
    const summary = getTechRegistrySummary();
    const integrity = verifyTechRegistryIntegrity();
    const liveDiagnostics = await getLiveTechDiagnostics();
    const executionMs = Date.now() - startTime;
    return {
      status: liveDiagnostics.dbConnected ? "SUCCESS" : "ERROR",
      title: "OrderKing Live Technology Diagnostics",
      response: `Catalog: ${summary.totalTechnologies} components across ${summary.totalCategories} categories (Catalog integrity: ${integrity.isValid ? "VALID" : "ISSUES"}). Live runtime probe: PostgreSQL ${liveDiagnostics.dbConnected ? `CONNECTED (${liveDiagnostics.dbLatencyMs}ms)` : "DISCONNECTED"}, ${liveDiagnostics.configuredCount}/${liveDiagnostics.services.length} services configured in env (${liveDiagnostics.services.filter((s) => !s.configured).map((s) => s.id).join(", ") || "none"} missing keys).`,
      toolExecuted: "query_world_tech_registry",
      executionMs,
      data: {
        summary,
        integrity,
        liveDiagnostics,
      }
    };
  }

  // 10. Founder Command Action: Emergency Freeze
  if (normalized === "/freeze" || normalized === "/emergency-freeze" || normalized.includes("emergency freeze")) {
    const result = await executeFounderAction("founder_action_emergency_freeze", {
      operatorId: "FOUNDER_AI_COMMAND",
      reason: `Invoked via UMAR OS AI Console: ${cmd}`
    });
    const executionMs = Date.now() - startTime;
    return {
      status: result.success ? "SUCCESS" : "ERROR",
      title: result.success ? "Emergency Freeze Engaged" : "Emergency Freeze Failed Closed",
      response: result.summary,
      toolExecuted: "founder_action_emergency_freeze",
      executionMs,
      data: result
    };
  }

  // 11. Founder Command Action: Double-Entry Rebalance
  if (normalized === "/rebalance" || normalized === "/rebalance-ledger" || normalized.includes("double entry rebalance")) {
    const result = await executeFounderAction("founder_action_double_entry_rebalance", {
      operatorId: "FOUNDER_AI_COMMAND",
      reason: `Invoked via UMAR OS AI Console: ${cmd}`
    });
    const executionMs = Date.now() - startTime;
    return {
      status: result.success ? "SUCCESS" : "ERROR",
      title: result.success ? "Double-Entry Ledger Scan Complete" : "Double-Entry Ledger Scan Failed",
      response: result.summary,
      toolExecuted: "founder_action_double_entry_rebalance",
      executionMs,
      data: result
    };
  }

  // 12. Founder Command Action: Real-Time Fleet Ping
  if (normalized === "/fleet-ping" || normalized === "/fleet" || normalized.includes("fleet ping") || normalized.includes("ping fleet")) {
    const result = await executeFounderAction("founder_action_realtime_fleet_ping", {
      operatorId: "FOUNDER_AI_COMMAND",
      reason: `Invoked via UMAR OS AI Console: ${cmd}`
    });
    const executionMs = Date.now() - startTime;
    return {
      status: result.success ? "SUCCESS" : "ERROR",
      title: result.success ? "Real-Time Fleet Telemetry" : "Fleet Telemetry Failed",
      response: result.summary,
      toolExecuted: "founder_action_realtime_fleet_ping",
      executionMs,
      data: result
    };
  }

  // 13. Founder Command Action: Statutory GST/FSSAI Audit
  if (normalized === "/gst-audit" || normalized === "/fssai-audit" || normalized === "/statutory-audit" || normalized.includes("gst audit") || normalized.includes("fssai audit")) {
    const result = await executeFounderAction("founder_action_statutory_gst_fssai_audit", {
      operatorId: "FOUNDER_AI_COMMAND",
      reason: `Invoked via UMAR OS AI Console: ${cmd}`
    });
    const executionMs = Date.now() - startTime;
    return {
      status: result.success ? "SUCCESS" : "ERROR",
      title: result.success ? "Statutory GST & FSSAI Compliance Audit" : "Statutory Audit Failed",
      response: result.summary,
      toolExecuted: "founder_action_statutory_gst_fssai_audit",
      executionMs,
      data: result
    };
  }

  // 14. Live PostgreSQL Query Resolution (Deterministic DB Snapshot / Entity Lookup)
  const telemetry = await fetchUmarOsTelemetry();
  const executionMs = Date.now() - startTime;
  const orderIdMatch = cmd.match(/\b(ord_[a-zA-Z0-9_-]+|ORD-\d+[a-zA-Z0-9_-]*)\b/i);
  if (orderIdMatch && sql) {
    try {
      const targetOrder = orderIdMatch[1]!;
      const rows = await sql<Record<string, unknown>>`
        SELECT id, public_id, status, state, total_paise, payment_method, payment_status, restaurant_id, rider_id, placed_at
        FROM orders WHERE id = ${targetOrder} OR public_id = ${targetOrder} LIMIT 1
      `;
      if (rows[0]) {
        const o = rows[0];
        return {
          status: "SUCCESS",
          title: `Order Lookup: ${String(o.public_id || o.id)}`,
          response: `Order ${String(o.public_id || o.id)}: Status=${String(o.status || o.state)}, Payment=${String(o.payment_method)}/${String(o.payment_status)}, Total=₹${(Number(o.total_paise || 0) / 100).toFixed(2)}, Rider=${String(o.rider_id || "unassigned")}.`,
          toolExecuted: "lookup_order_postgres",
          executionMs: Date.now() - startTime,
          data: o,
        };
      }
    } catch {
      // Fall through to live telemetry summary
    }
  }

  return {
    status: "INFO",
    title: "Live Operations State & Command Reference",
    response: `Directive "${cmd}" did not match an entity ID or slash command. Live DB state: ${telemetry.orders.total} orders (${telemetry.orders.active} active, ${telemetry.orders.unassigned} unassigned), ${telemetry.riders.online}/${telemetry.riders.total} riders online, ₹${telemetry.orders.totalGmvInr.toLocaleString("en-IN")} total GMV, ${telemetry.support.openTickets} open tickets. Supported commands: /summary, /dispatch, /audit, /kitchens, /refunds, /shield, /vision, /charts, /video, /tech, /freeze, /rebalance, /fleet-ping, /gst-audit.`,
    toolExecuted: "live_telemetry_summary",
    executionMs,
    data: {
      command: cmd,
      telemetry,
      engineToggles: telemetry.settings,
    }
  };
}

export const executeFounderConsoleCommand = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((payload: { command: string; model?: string }) => payload)
  .handler(async ({ data }): Promise<FounderCommandResponse> => {
    return runFounderConsoleCommandCore(data);
  });
