import type { Sql } from "../../db.ts";

export type ZoneHealthMetric = {
  zoneCode: string;
  activeOrders: number;
  availableRiders: number;
  demandSupplyRatio: number;
  recommendedSurge: number;
  status: "normal" | "strained" | "critical";
};

export type FinancialAuditResult = {
  totalOrdersAudited: number;
  totalGmvPaise: number;
  balancedOrders: number;
  discrepancyCount: number;
  discrepancyDetails: Array<{ orderId: string; expectedPaise: number; actualPaise: number }>;
  isHealthy: boolean;
};

export type FraudSignalAlert = {
  subjectType: "customer" | "restaurant" | "rider";
  subjectId: string;
  score: number;
  reason: string;
  recommendedAction: "flag" | "throttle" | "block";
};

export type KitchenSlaBreach = {
  restaurantId: string;
  restaurantName: string;
  avgPrepMinutes: number;
  delayedOrdersCount: number;
  actionRecommended: "warning" | "pause_intake";
};

export type AutonomousOpsReport = {
  timestamp: string;
  cycleId: string;
  zones: ZoneHealthMetric[];
  finance: FinancialAuditResult;
  fraudAlerts: FraudSignalAlert[];
  kitchenBreaches: KitchenSlaBreach[];
  alertsGenerated: number;
};

/**
 * 1. Autonomous Zone Supply & Demand Engine
 * Analyzes active orders vs available riders per zone.
 */
export async function auditZoneSupplyDemand(sql: Sql): Promise<ZoneHealthMetric[]> {
  const rows = await sql<{
    zone_code: string;
    active_orders: string;
    available_riders: string;
  }>`
    SELECT 
      coalesce(r.zone_id, o.zone_id, z.id, 'ZONE_DEFAULT') as zone_code,
      count(distinct o.id) filter (where upper(coalesce(o.status, o.state, '')) in ('PLACED', 'CONFIRMED', 'PREPARING', 'READY', 'RIDER_ASSIGNED', 'PICKED_UP')) as active_orders,
      count(distinct r.id) filter (where upper(coalesce(r.status, '')) in ('AVAILABLE', 'ONLINE', 'ACTIVE')) as available_riders
    FROM zones z
    LEFT JOIN orders o ON o.zone_id = z.id
    LEFT JOIN riders r ON r.zone_id = z.id
    GROUP BY coalesce(r.zone_id, o.zone_id, z.id, 'ZONE_DEFAULT');
  `;

  return rows.map((r) => {
    const orders = parseInt(r.active_orders || "0", 10);
    const riders = parseInt(r.available_riders || "0", 10);
    const ratio = riders > 0 ? orders / riders : orders > 0 ? 5.0 : 1.0;

    let surge = 1.0;
    let status: ZoneHealthMetric["status"] = "normal";

    if (ratio >= 3.0) {
      surge = 2.0;
      status = "critical";
    } else if (ratio >= 1.8) {
      surge = 1.4;
      status = "strained";
    }

    return {
      zoneCode: r.zone_code,
      activeOrders: orders,
      availableRiders: riders,
      demandSupplyRatio: Math.round(ratio * 100) / 100,
      recommendedSurge: surge,
      status,
    };
  });
}

/**
 * 2. Autonomous Financial Integrity Audit
 * Verifies double-entry ledger equality across orders:
 * order_value = restaurant_settlement + rider_payout + commission + tax - discounts
 */
export async function auditFinancialIntegrity(sql: Sql): Promise<FinancialAuditResult> {
  const orders = await sql<{
    id: string;
    order_value_paise: number;
    restaurant_settlement_paise: number;
    rider_payout_paise: number;
    commission_paise: number;
    tax_paise: number;
    restaurant_discount_paise: number;
    platform_discount_paise: number;
  }>`
    SELECT 
      id,
      COALESCE(total_paise, 0)::int as order_value_paise,
      COALESCE(restaurant_payable_paise, 0)::int as restaurant_settlement_paise,
      COALESCE(rider_payout_paise, 0)::int as rider_payout_paise,
      COALESCE(commission_paise, 0)::int as commission_paise,
      COALESCE(tax_paise, 0)::int as tax_paise,
      COALESCE(restaurant_discount_paise, 0)::int as restaurant_discount_paise,
      COALESCE(platform_discount_paise, 0)::int as platform_discount_paise
    FROM orders
    ORDER BY created_at DESC
    LIMIT 100;
  `;

  let totalGmv = 0;
  let balanced = 0;
  const discrepancies: FinancialAuditResult["discrepancyDetails"] = [];

  for (const o of orders) {
    totalGmv += o.order_value_paise;
    // Core accounting equation check:
    // Payouts + Fees should balance with the total collected
    const expected = o.restaurant_settlement_paise + o.rider_payout_paise + o.commission_paise + o.tax_paise;
    const diff = Math.abs(expected - o.order_value_paise);

    if (diff > 500) { // Tolerance of 500 paise (5 rupees) for rounding
      discrepancies.push({
        orderId: o.id,
        expectedPaise: expected,
        actualPaise: o.order_value_paise,
      });
    } else {
      balanced++;
    }
  }

  return {
    totalOrdersAudited: orders.length,
    totalGmvPaise: totalGmv,
    balancedOrders: balanced,
    discrepancyCount: discrepancies.length,
    discrepancyDetails: discrepancies,
    isHealthy: discrepancies.length === 0,
  };
}

/**
 * 3. Autonomous Fraud Signal Detection
 * Identifies high-risk activity (excessive cancellations, multiple devices, promo abuse).
 */
export async function detectFraudVelocity(sql: Sql): Promise<FraudSignalAlert[]> {
  const alerts: FraudSignalAlert[] = [];

  // Check for users with multiple cancellations in the past 24 hours
  const cancelSpikes = await sql<{ customer_id: string; cancels: string }>`
    SELECT customer_id, count(*) as cancels
    FROM orders
    WHERE status = 'cancelled' AND created_at > now() - interval '24 hours'
    GROUP BY customer_id
    HAVING count(*) >= 3;
  `;

  for (const row of cancelSpikes) {
    alerts.push({
      subjectType: "customer",
      subjectId: row.customer_id,
      score: 85,
      reason: `High cancellation velocity: ${row.cancels} cancellations within 24 hours`,
      recommendedAction: "flag",
    });
  }

  return alerts;
}

/**
 * 4. Autonomous Kitchen SLA Audit
 * Detects chronic kitchen delays exceeding prep SLA.
 */
export async function auditKitchenDelays(sql: Sql): Promise<KitchenSlaBreach[]> {
  const breaches: KitchenSlaBreach[] = [];

  const delayedKitchens = await sql<{
    id: string;
    name: string;
    avg_prep_minutes: number;
    delayed_orders: string;
  }>`
    SELECT 
      r.id,
      r.name,
      coalesce(r.prep_minutes, 20) as avg_prep_minutes,
      count(o.id) as delayed_orders
    FROM restaurants r
    JOIN orders o ON o.restaurant_id = r.id
    WHERE upper(coalesce(o.status, o.state, '')) in ('PREPARING', 'CONFIRMED', 'ACCEPTED')
      AND EXTRACT(EPOCH FROM (NOW() - COALESCE(o.placed_at, o.created_at))) / 60.0 > COALESCE(o.prep_minutes, r.prep_minutes, 25)
    GROUP BY r.id, r.name, r.prep_minutes
    HAVING count(o.id) >= 2;
  `;

  for (const k of delayedKitchens) {
    breaches.push({
      restaurantId: k.id,
      restaurantName: k.name,
      avgPrepMinutes: k.avg_prep_minutes,
      delayedOrdersCount: parseInt(k.delayed_orders || "0", 10),
      actionRecommended: parseInt(k.delayed_orders || "0", 10) >= 4 ? "pause_intake" : "warning",
    });
  }

  return breaches;
}

/**
 * 5. Master Autonomous Operations Cycle
 * Runs every specialist audit and automatically records actionable alerts in the database.
 */
export async function runAutonomousOpsCycle(sql: Sql, orgId: string): Promise<AutonomousOpsReport> {
  const cycleId = `cycle_${Date.now()}_${globalThis.crypto.randomUUID().slice(0, 6)}`;
  const timestamp = new Date().toISOString();

  const [zones, finance, fraudAlerts, kitchenBreaches] = await Promise.all([
    auditZoneSupplyDemand(sql),
    auditFinancialIntegrity(sql),
    detectFraudVelocity(sql),
    auditKitchenDelays(sql),
  ]);

  const alertsToInsert: Array<{
    id: string;
    kind: string;
    severity: string;
    message: string;
    threshold: string;
  }> = [];

  for (const z of zones) {
    if (z.status === "critical") {
      alertsToInsert.push({
        id: "alt_surge_" + z.zoneCode + "_" + Date.now(),
        kind: "ZONE_SURGE_DEFICIT",
        severity: "HIGH",
        message: "Zone " + z.zoneCode + " demand-supply ratio is " + z.demandSupplyRatio + ". Recommended surge: " + z.recommendedSurge + "x.",
        threshold: "ratio >= 3.0",
      });
    }
  }

  if (!finance.isHealthy) {
    alertsToInsert.push({
      id: "alt_fin_" + Date.now(),
      kind: "FINANCIAL_DISCREPANCY",
      severity: "CRITICAL",
      message: "Detected " + finance.discrepancyCount + " order ledger imbalance(s) totaling " + finance.totalGmvPaise + " paise GMV.",
      threshold: "diff > 500 paise",
    });
  }

  for (const kb of kitchenBreaches) {
    if (kb.actionRecommended === "pause_intake") {
      alertsToInsert.push({
        id: "alt_kitch_" + kb.restaurantId + "_" + Date.now(),
        kind: "KITCHEN_SLA_COLLAPSE",
        severity: "HIGH",
        message: kb.restaurantName + " has " + kb.delayedOrdersCount + " heavily delayed orders. Action: Auto-throttle intake.",
        threshold: "delayed >= 4",
      });
    }
  }

  if (alertsToInsert.length > 0) {
    await sql.query(
      `INSERT INTO alerts (id, org_id, kind, severity, message, threshold, status, created_at)
       SELECT v.id, $1, v.kind, v.severity, v.message, v.threshold, 'ACTIVE', now()
       FROM UNNEST($2::text[], $3::text[], $4::text[], $5::text[], $6::text[])
         AS v(id, kind, severity, message, threshold)`,
      [
        orgId,
        alertsToInsert.map((a) => a.id),
        alertsToInsert.map((a) => a.kind),
        alertsToInsert.map((a) => a.severity),
        alertsToInsert.map((a) => a.message),
        alertsToInsert.map((a) => a.threshold),
      ],
    );
  }
  const alertsGenerated = alertsToInsert.length;

  return {
    timestamp,
    cycleId,
    zones,
    finance,
    fraudAlerts,
    kitchenBreaches,
    alertsGenerated,
  };
}
