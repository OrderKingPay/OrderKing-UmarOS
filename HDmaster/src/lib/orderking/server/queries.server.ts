import { getSql } from "@/lib/db";
import { ForbiddenError, requireHighRisk, requirePermission, type AccessContext } from "@/lib/orderking/rbac";
import { assertTransition, isDelayed, type OrderStatus } from "@/lib/orderking/orders/state-machine";
import { calculateOrderEconomics } from "@/lib/orderking/finance/settlement";
import { DEFAULT_SETTINGS, FEATURE_FLAG_KEYS, type PlatformSettings } from "@/lib/orderking/types";
import { financialSettingsChanged } from "@/lib/orderking/settings";
import { isFlagEnabled, type RuntimeFlag } from "@/lib/orderking/flags";
import { cityIdFromSlug } from "@/lib/orderking/search";
import { appendAudit, nid, type Workspace } from "./workspace.server";
import { executeRazorpayXPayout } from "@/lib/orderking/finance/razorpayx-payout-engine";
import { canonicalLedger } from "@/lib/orderking/finance/canonical-ledger";

function n(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "string") return Number(v) || 0;
  return 0;
}

function str(v: unknown): string {
  if (v == null) return "";
  return String(v);
}

function strNull(v: unknown): string | null {
  if (v == null) return null;
  return String(v);
}

function iso(v: unknown): string | null {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

export async function loadRuntimeFlags(orgId: string): Promise<RuntimeFlag[]> {
  const sql = await getSql();
  const rows = await sql.query<{ key: string; state: string; rollout_pct: number }>(
    `select key, state, rollout_pct from feature_flags where org_id=$1`,
    [orgId],
  );
  return rows.map((r) => ({ key: r.key, state: r.state, rolloutPct: n(r.rollout_pct) }));
}

async function requireFlag(ws: Workspace, key: string) {
  const flags = await loadRuntimeFlags(ws.ctx.orgId);
  if (!isFlagEnabled(flags, key)) {
    throw new ForbiddenError(`Feature flag "${key}" is OFF`);
  }
}

async function rememberIdempotency(
  ws: Workspace,
  key: string | undefined,
  action: string,
  run: () => Promise<{ ok: true }>,
): Promise<{ ok: true }> {
  if (!key) return run();
  const sql = await getSql();
  const existing = await sql.query<{ response_json: string }>(
    `select response_json from idempotency_keys where key=$1 and org_id=$2`,
    [key, ws.ctx.orgId],
  );
  if (existing[0]) {
    try {
      return JSON.parse(existing[0].response_json) as { ok: true };
    } catch {
      return { ok: true };
    }
  }
  const result = await run();
  await sql.query(
    `insert into idempotency_keys (key, org_id, employee_id, action, response_json)
     values ($1,$2,$3,$4,$5) on conflict (key) do nothing`,
    [key, ws.ctx.orgId, ws.ctx.employeeId, action, JSON.stringify(result)],
  );
  return result;
}

export async function dashboardPayload(ws: Workspace) {
  requirePermission(ws.ctx, "view_analytics");
  const sql = await getSql();
  const org = ws.ctx.orgId;
  const city = ws.ctx.cityId;
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const t0 = todayStart.toISOString();
  const citySql = city ? "and city_id = $3" : "";
  const params2 = city ? [org, t0, city] : [org, t0];
  const params1 = city ? [org, city] : [org];

  const [kpis, live, alerts, delayed, unassigned, support] = await Promise.all([
    sql.query<{
      orders: number;
      gmv: number;
      revenue: number;
      settlements: number;
      rider_pay: number;
      refunds: number;
      cancels: number;
    }>(
      `select
        count(*) filter (where placed_at >= $2)::int as orders,
        coalesce(sum(total_paise) filter (where placed_at >= $2),0)::int as gmv,
        coalesce(sum(commission_paise + delivery_fee_paise + service_fee_paise) filter (where placed_at >= $2 and status not in ('CANCELLED','PAYMENT_FAILED')),0)::int as revenue,
        coalesce(sum(food_paise - restaurant_discount_paise - commission_paise) filter (where status = 'DELIVERED' and placed_at >= $2),0)::int as settlements,
        coalesce(sum(rider_payout_paise) filter (where placed_at >= $2),0)::int as rider_pay,
        coalesce(sum(refund_paise) filter (where placed_at >= $2),0)::int as refunds,
        count(*) filter (where status = 'CANCELLED' and placed_at >= $2)::int as cancels
       from orders where org_id = $1 ${city ? "and city_id = $3" : ""}`,
      params2,
    ),
    sql.query<{ active_rst: number; online_riders: number; active_del: number }>(
      `select
        (select count(*)::int from restaurants where org_id=$1 and status='ACTIVE' ${city ? "and city_id=$2" : ""}) as active_rst,
        (select count(*)::int from riders where org_id=$1 and online=1 ${city ? "and city_id=$2" : ""}) as online_riders,
        (select count(*)::int from orders where org_id=$1 and status in ('RIDER_ASSIGNED','PICKED_UP','ON_THE_WAY','ARRIVING') ${city ? "and city_id=$2" : ""}) as active_del`,
      params1,
    ),
    sql.query<{ id: string; severity: string; kind: string; title: string; body: string; created_at: string }>(
      `select id, severity, kind, title, body, created_at from alerts
       where org_id=$1 and status='OPEN' ${city ? "and (city_id is null or city_id=$2)" : ""}
       order by case severity when 'CRITICAL' then 0 when 'HIGH' then 1 when 'MEDIUM' then 2 when 'LOW' then 3 else 4 end, created_at desc
       limit 12`,
      params1,
    ),
    sql.query<{ n: number }>(
      `select count(*)::int as n from orders
       where org_id=$1 and status in ('PENDING','CONFIRMED','PREPARING','READY','RIDER_ASSIGNED','PICKED_UP','ON_THE_WAY','ARRIVING')
         and promised_at < now() ${citySql.replace("$3", "$2")}`,
      params1,
    ),
    sql.query<{ n: number }>(
      `select count(*)::int as n from orders
       where org_id=$1 and status in ('READY','CONFIRMED','PREPARING') and rider_id is null ${citySql.replace("$3", "$2")}`,
      params1,
    ),
    sql.query<{ n: number }>(
      `select count(*)::int as n from tickets where org_id=$1 and status in ('OPEN','ASSIGNED','IN_PROGRESS','WAITING') ${city ? "and (city_id is null or city_id=$2)" : ""}`,
      params1,
    ),
  ]);
  const k = (Array.isArray(kpis) ? kpis[0] : undefined) ?? {
    orders: 0,
    gmv: 0,
    revenue: 0,
    settlements: 0,
    rider_pay: 0,
    refunds: 0,
    cancels: 0,
  };
  const l = live[0] ?? { active_rst: 0, online_riders: 0, active_del: 0 };
  const contribution = n(k.revenue) - n(k.rider_pay) - n(k.refunds);
  const canFinance = ws.ctx.permissions.includes("view_finance") || ws.ctx.actingRoleKey === "SUPER_ADMIN";

  return {
    dataMode: ws.dataMode,
    label: "ACTUAL" as const,
    today: {
      orders: { value: n(k.orders), label: "ACTUAL" as const },
      gmv: { value: n(k.gmv), label: "ACTUAL" as const },
      platformRevenue: canFinance ? { value: n(k.revenue), label: "ACTUAL" as const } : null,
      restaurantSettlements: canFinance ? { value: n(k.settlements), label: "ACTUAL" as const } : null,
      riderPayoutExposure: canFinance ? { value: n(k.rider_pay), label: "ACTUAL" as const } : null,
      refunds: { value: n(k.refunds), label: "ACTUAL" as const },
      cancellations: { value: n(k.cancels), label: "ACTUAL" as const },
      activeRestaurants: { value: n(l.active_rst), label: "ACTUAL" as const },
      onlineRiders: { value: n(l.online_riders), label: "ACTUAL" as const },
      activeDeliveries: { value: n(l.active_del), label: "ACTUAL" as const },
      supportLoad: { value: n(support[0]?.n), label: "ACTUAL" as const },
      contribution: canFinance ? { value: contribution, label: "ESTIMATE" as const } : null,
    },
    live: {
      delayedOrders: n(delayed[0]?.n),
      unassignedOrders: n(unassigned[0]?.n),
    },
    alerts: alerts.map((a) => ({
      id: a.id,
      severity: a.severity,
      kind: a.kind,
      title: a.title,
      body: a.body,
      createdAt: iso(a.created_at),
    })),
    employee: serializeEmployee(ws),
  };
}

export function serializeEmployee(ws: Workspace) {
  return {
    id: ws.employee.id,
    name: ws.employee.name,
    email: ws.employee.email,
    roleKey: ws.employee.role_key,
    actingRoleKey: ws.ctx.actingRoleKey,
    assumedRoleKey: ws.employee.assumed_role_key,
    department: ws.employee.department,
    cityId: ws.employee.city_id,
    areaId: ws.employee.area_id,
    status: ws.employee.status,
    permissions: [...ws.ctx.permissions],
    mfaReady: ws.employee.mfa_ready === 1,
    dataMode: ws.dataMode,
    orgId: ws.ctx.orgId,
  };
}

export async function listOrders(
  ctx: AccessContext,
  filter: {
    status?: string;
    delayed?: boolean;
    q?: string;
    restaurantId?: string;
    riderId?: string;
    payment?: string;
    cityId?: string;
    minutes?: number;
    limit?: number;
    offset?: number;
  },
) {
  requirePermission(ctx, "view_orders");
  const sql = await getSql();
  const params: unknown[] = [ctx.orgId];
  let where = "o.org_id = $1";
  const add = (value: unknown, clause: string) => {
    params.push(value);
    where += ` and ${clause.replace("$?", `$${params.length}`)}`;
  };
  const scopedCity = ctx.cityId ?? (filter.cityId ? cityIdFromSlug(filter.cityId) ?? filter.cityId : undefined);
  if (ctx.cityId) add(ctx.cityId, "o.city_id = $?");
  else if (scopedCity) add(scopedCity, "o.city_id = $?");
  if (filter.status) add(filter.status, "o.status = $?");
  if (filter.restaurantId) add(filter.restaurantId, "o.restaurant_id = $?");
  if (filter.riderId) add(filter.riderId, "o.rider_id = $?");
  if (filter.payment) add(filter.payment, "o.payment_method = $?");
  if (filter.delayed) where += ` and o.promised_at < now() and o.status not in ('DELIVERED','CANCELLED','REFUNDED','PAYMENT_FAILED')`;
  if (filter.minutes && filter.minutes > 0) {
    params.push(filter.minutes);
    where += ` and o.promised_at < now() - ($${params.length} * interval '1 minute')`;
  }
  if (filter.q) {
    params.push(`%${filter.q}%`);
    const p = `$${params.length}`;
    where += ` and (o.id ilike ${p} or r.name ilike ${p} or o.customer_id ilike ${p})`;
  }
  const limit = Math.min(filter.limit ?? 50, 200);
  const offset = filter.offset ?? 0;
  params.push(limit, offset);
  const rows = await sql.query<{
    id: string;
    status: string;
    payment_status: string;
    payment_method: string;
    restaurant: string;
    restaurant_id: string;
    rider_id: string | null;
    city_id: string;
    zone_id: string;
    total_paise: number;
    food_paise: number;
    promised_at: string | null;
    placed_at: string;
    customer_id: string;
    data_mode: string;
  }>(
    `select o.id, o.status, o.payment_status, o.payment_method, r.name as restaurant, o.restaurant_id,
            o.rider_id, o.city_id, o.zone_id, o.total_paise, o.food_paise, o.promised_at, o.placed_at,
            o.customer_id, o.data_mode
     from orders o join restaurants r on r.id = o.restaurant_id
     where ${where}
     order by o.placed_at desc
     limit $${params.length - 1} offset $${params.length}`,
    params,
  );
  const now = Date.now();
  return rows.map((o) => ({
    ...o,
    delayed: isDelayed({ status: o.status, promisedAt: iso(o.promised_at), now }),
    placedAt: iso(o.placed_at),
    promisedAt: iso(o.promised_at),
    totalPaise: n(o.total_paise),
    foodPaise: n(o.food_paise),
    label: "ACTUAL" as const,
  }));
}

export async function getOrder(ctx: AccessContext, id: string) {
  requirePermission(ctx, "view_orders");
  const sql = await getSql();
  const orders = await sql.query<Record<string, unknown>>(
    `select o.*, r.name as restaurant_name, c.display_ref as customer_ref, rd.full_name as rider_name, z.name as zone_name
     from orders o
     join restaurants r on r.id = o.restaurant_id
     join customers c on c.id = o.customer_id
     left join riders rd on rd.id = o.rider_id
     left join zones z on z.id = o.zone_id
     where o.id = $1 and o.org_id = $2 ${ctx.cityId ? "and o.city_id = $3" : ""}`,
    ctx.cityId ? [id, ctx.orgId, ctx.cityId] : [id, ctx.orgId],
  );
  const o = orders[0];
  if (!o) throw new ForbiddenError("Order not found");
  const items = await sql.query<{ name: string; qty: number; unit_paise: number }>(
    `select coalesce(name_snapshot, name, item_name) as name,
            coalesce(quantity, qty, 1) as qty,
            coalesce(unit_price_paise, unit_paise, 0) as unit_paise
     from order_items where order_id=$1`,
    [id],
  );
  const events = await sql.query<{ action: string; from_status: string | null; to_status: string | null; note: string | null; created_at: string }>(
    `select action,
            coalesce(from_status, previous_state) as from_status,
            coalesce(to_status, new_state) as to_status,
            coalesce(note, reason) as note,
            coalesce(created_at, at) as created_at
     from order_events where order_id=$1 order by coalesce(created_at, at)`,
    [id],
  );
  const financeOk =
    ctx.permissions.includes("view_finance") || ctx.actingRoleKey === "SUPER_ADMIN";
  const ledger = financeOk
    ? await sql.query<{
        kind: string;
        source: string;
        rule_key: string;
        amount_paise: number;
        note: string | null;
        created_at: string;
      }>(`select kind, source, rule_key, amount_paise, note, created_at from ledger_entries where order_id=$1`, [id])
    : [];
  return {
    id: str(o.id),
    status: str(o.status),
    paymentStatus: str(o.payment_status),
    paymentMethod: str(o.payment_method),
    restaurantId: str(o.restaurant_id),
    restaurantName: str(o.restaurant_name),
    customerRef: str(o.customer_ref),
    customerId: str(o.customer_id),
    riderId: strNull(o.rider_id),
    riderName: strNull(o.rider_name),
    zoneName: str(o.zone_name),
    cityId: str(o.city_id),
    foodPaise: n(o.food_paise),
    restaurantDiscountPaise: n(o.restaurant_discount_paise),
    platformDiscountPaise: n(o.platform_discount_paise),
    deliveryFeePaise: n(o.delivery_fee_paise),
    serviceFeePaise: n(o.service_fee_paise),
    taxPaise: n(o.tax_paise),
    totalPaise: n(o.total_paise),
    commissionPaise: financeOk ? n(o.commission_paise) : null,
    paymentFeePaise: financeOk ? n(o.payment_fee_paise) : null,
    riderPayoutPaise: financeOk ? n(o.rider_payout_paise) : null,
    refundPaise: n(o.refund_paise),
    placedAt: iso(o.placed_at),
    promisedAt: iso(o.promised_at),
    confirmedAt: iso(o.confirmed_at),
    deliveredAt: iso(o.delivered_at),
    cancelledAt: iso(o.cancelled_at),
    cancelReason: strNull(o.cancel_reason),
    delayed: isDelayed({ status: str(o.status), promisedAt: iso(o.promised_at) }),
    items: items.map((it) => ({ name: it.name, qty: n(it.qty), unitPaise: n(it.unit_paise) })),
    events: events.map((e) => ({
      action: e.action,
      from: e.from_status,
      to: e.to_status,
      note: e.note,
      at: iso(e.created_at),
    })),
    ledger: ledger.map((l) => ({
      kind: l.kind,
      source: l.source,
      ruleKey: l.rule_key,
      amountPaise: n(l.amount_paise),
      note: l.note,
      at: iso(l.created_at),
    })),
    dataMode: str(o.data_mode),
    label: "ACTUAL" as const,
  };
}

export async function interveneOrder(
  ws: Workspace,
  input: {
    orderId: string;
    action: "cancel" | "refund" | "assign_rider" | "transition" | "escalate";
    toStatus?: OrderStatus;
    riderId?: string;
    amountPaise?: number;
    reason: string;
    idempotencyKey?: string;
  },
) {
  return rememberIdempotency(ws, input.idempotencyKey, `order.${input.action}`, async () => {
    const sql = await getSql();
    const order = await getOrder(ws.ctx, input.orderId);
    if (input.action === "cancel") {
      requireHighRisk(ws.ctx, "cancel_orders", input.reason, { orgId: ws.ctx.orgId, cityId: String(order.cityId) });
      assertTransition(order.status as OrderStatus, "CANCELLED");
      await sql.query(
        `update orders set status='CANCELLED', cancelled_at=now(), cancel_reason=$3 where id=$1 and org_id=$2`,
        [input.orderId, ws.ctx.orgId, input.reason],
      );
    } else if (input.action === "refund") {
      requireHighRisk(ws.ctx, "issue_refunds", input.reason, { orgId: ws.ctx.orgId, cityId: String(order.cityId) });
      const amount = input.amountPaise ?? order.totalPaise;
      if (amount > ws.settings.refundLimitPaise) {
        throw new ForbiddenError("Refund exceeds configured limit");
      }
      if (amount <= 0 || amount > order.totalPaise) {
        throw new ForbiddenError("Refund amount is out of range");
      }
      const next: OrderStatus = "REFUND_PENDING";
      assertTransition(order.status as OrderStatus, next);
      await sql.query(
        `update orders set status=$3, refund_paise=$4 where id=$1 and org_id=$2`,
        [input.orderId, ws.ctx.orgId, next, amount],
      );
      await sql.query(
        `insert into ledger_entries (id, org_id, order_id, restaurant_id, party, kind, source, rule_key, amount_paise, note)
         values ($1,$2,$3,$4,'CUSTOMER','refund','support.refund','authorized_refund',$5,$6)`,
        [nid("led"), ws.ctx.orgId, input.orderId, order.restaurantId, -amount, input.reason],
      );
    } else if (input.action === "assign_rider") {
      requirePermission(ws.ctx, "modify_orders", { orgId: ws.ctx.orgId, cityId: String(order.cityId) });
      if (!input.riderId) throw new ForbiddenError("Rider required");
      await sql.query(
        `insert into dispatch_requests (id, org_id, order_id, requested_rider_id, status, reason, created_by_employee_id)
         values ($1,$2,$3,$4,'REQUESTED',$5,$6)`,
        [nid("dreq"), ws.ctx.orgId, input.orderId, input.riderId, input.reason, ws.ctx.employeeId],
      );
      const to: OrderStatus = "RIDER_ASSIGNED";
      if (order.status !== "RIDER_ASSIGNED") assertTransition(order.status as OrderStatus, to);
      await sql.query(
        `update orders set rider_id=$3, status=$4 where id=$1 and org_id=$2`,
        [input.orderId, ws.ctx.orgId, input.riderId, to],
      );
      await sql.query(`update riders set status='BUSY', active_order_id=$2, online=1 where id=$1 and org_id=$3`, [
        input.riderId,
        input.orderId,
        ws.ctx.orgId,
      ]);
    } else if (input.action === "transition") {
      requirePermission(ws.ctx, "modify_orders");
      if (!input.toStatus) throw new ForbiddenError("Target status required");
      assertTransition(order.status as OrderStatus, input.toStatus);
      await sql.query(`update orders set status=$3 where id=$1 and org_id=$2`, [
        input.orderId,
        ws.ctx.orgId,
        input.toStatus,
      ]);
    } else if (input.action === "escalate") {
      requirePermission(ws.ctx, "manage_support");
      await sql.query(
        `insert into tickets (id, org_id, city_id, queue, category, status, priority, subject, order_id, sla_minutes, data_mode)
         values ($1,$2,$3,'customer','order_issue','OPEN','HIGH',$4,$5,$6,'ACTUAL')`,
        [nid("tkt"), ws.ctx.orgId, order.cityId, `Escalation ${input.orderId}`, input.orderId, ws.settings.supportSlaMinutes],
      );
    }
    if (input.toStatus === "DELIVERED") {
      await sql.query(
        `insert into order_events (id, org_id, order_id, actor_employee_id, from_status, to_status, action, note)
         select $1::text,$2::text,$3::text,$4::text,$5::text,$6::text,$7::text,$8::text
         where not exists (
           select 1 from order_events where order_id = $3::text and upper(coalesce(to_status, new_state, '')) = 'DELIVERED'
         )`,
        [
          nid("ev"),
          ws.ctx.orgId,
          input.orderId,
          ws.ctx.employeeId,
          order.status,
          input.toStatus,
          `admin.${input.action}`,
          input.reason,
        ],
      );
    } else {
      await sql.query(
        `insert into order_events (id, org_id, order_id, actor_employee_id, from_status, to_status, action, note)
         values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          nid("ev"),
          ws.ctx.orgId,
          input.orderId,
          ws.ctx.employeeId,
          order.status,
          input.toStatus ?? input.action,
          `admin.${input.action}`,
          input.action === "assign_rider"
            ? `Dispatch REQUEST sent to core: ${input.reason}`
            : input.reason,
        ],
      );
    }
    await appendAudit({
      orgId: ws.ctx.orgId,
      employeeId: ws.ctx.employeeId,
      userId: ws.ctx.userId,
      roleKey: ws.ctx.actingRoleKey,
      action: `order.${input.action}`,
      targetType: "order",
      targetId: input.orderId,
      previous: { status: order.status },
      next: { action: input.action, toStatus: input.toStatus, riderId: input.riderId },
      reason: input.reason,
    });

    const newStatus = input.action === "cancel" ? "CANCELLED" : 
                      input.action === "assign_rider" ? "RIDER_ASSIGNED" :
                      input.action === "transition" ? input.toStatus : null;

    if (newStatus) {
      const { NotificationService } = await import("@/lib/orderking/server/NotificationService");
      NotificationService.sendOrderStatusUpdate(
        ws.ctx.orgId,
        input.orderId,
        order.customerId,
        newStatus,
        { reason: input.reason ?? "" }
      ).catch(err => console.error("[NotificationError]", err));
    }

    return { ok: true as const };
  });
}

export async function listRestaurants(ctx: AccessContext, q?: string, status?: string) {
  requirePermission(ctx, "view_restaurants");
  const sql = await getSql();
  const params: unknown[] = [ctx.orgId];
  let where = "org_id=$1";
  if (ctx.cityId) {
    params.push(ctx.cityId);
    where += ` and city_id=$${params.length}`;
  }
  if (status) {
    params.push(status);
    where += ` and status=$${params.length}`;
  }
  if (q) {
    params.push(`%${q}%`);
    where += ` and (name ilike $${params.length} or cuisine ilike $${params.length})`;
  }
  const rows = await sql.query<Record<string, unknown>>(
    `select r.*, (select count(*)::int from orders o where o.restaurant_id=r.id) as order_count
     from restaurants r where ${where} order by name`,
    params,
  );
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    cuisine: String(r.cuisine),
    status: String(r.status),
    kycStatus: String(r.kyc_status),
    payoutStatus: String(r.payout_status),
    cityId: String(r.city_id),
    zoneId: String(r.zone_id),
    rating: n(r.rating_x10) / 10,
    prepMinutes: n(r.prep_minutes),
    commissionBps: n(r.commission_bps),
    orderCount: n(r.order_count),
    address: String(r.address),
    phoneMasked: String(r.phone_masked),
    dataMode: String(r.data_mode),
    fssaiNumber: strNull(r.fssai_number),
    fssaiExpiryDate: strNull(r.fssai_expiry_date),
    gstin: strNull(r.gstin),
    pan: strNull(r.pan),
    verificationStatus: strNull(r.verification_status) ?? (r.status === "ACTIVE" ? "VERIFIED" : "PENDING"),
    ownerName: strNull(r.owner_name),
    email: strNull(r.email),
    phone: strNull(r.phone),
    bankAccount: strNull(r.bank_account),
    bankIfsc: strNull(r.bank_ifsc),
    bankName: strNull(r.bank_name),
    active: r.active === true || r.active === 1 || r.status === "ACTIVE",
  }));
}

export async function getRestaurant(ctx: AccessContext, id: string) {
  requirePermission(ctx, "view_restaurants");
  const sql = await getSql();
  const isSuper = ctx.actingRoleKey === "SUPER_ADMIN";
  const rows = await sql.query<Record<string, unknown>>(
    `select * from restaurants where id=$1 ${isSuper ? "" : "and (org_id=$2 or org_id is null)"} ${ctx.cityId ? `and city_id=$${isSuper ? 2 : 3}` : ""}`,
    isSuper
      ? (ctx.cityId ? [id, ctx.cityId] : [id])
      : (ctx.cityId ? [id, ctx.orgId, ctx.cityId] : [id, ctx.orgId]),
  );
  const r = rows[0];
  if (!r) throw new ForbiddenError("Restaurant not found");
  const menu = await sql.query<{ id: string; category: string; name: string; price_paise: number; available: number; veg: number }>(
    `select id, category, name, price_paise, available, veg from menu_items where restaurant_id=$1`,
    [id],
  );
  const stats = await sql.query<{
    orders: number;
    gmv: number;
    cancels: number;
    refunds: number;
    aov: number;
  }>(
    `select count(*)::int as orders,
            coalesce(sum(total_paise),0)::int as gmv,
            count(*) filter (where status='CANCELLED')::int as cancels,
            coalesce(sum(refund_paise),0)::int as refunds,
            coalesce(avg(total_paise),0)::int as aov
     from orders where restaurant_id=$1`,
    [id],
  );
  const s = stats[0];
  const finance = ctx.permissions.includes("view_finance") || ctx.actingRoleKey === "SUPER_ADMIN";
  let hours: Record<string, string[]> = {};
  try {
    hours = JSON.parse(String(r.hours_json || "{}")) as Record<string, string[]>;
  } catch {
    hours = {};
  }
  return {
    id: str(r.id),
    name: str(r.name),
    cuisine: str(r.cuisine),
    status: str(r.status),
    kycStatus: str(r.kyc_status),
    payoutStatus: str(r.payout_status),
    legalName: strNull(r.legal_name),
    address: str(r.address),
    phoneMasked: str(r.phone_masked),
    cityId: str(r.city_id),
    zoneId: str(r.zone_id),
    rating: n(r.rating_x10) / 10,
    prepMinutes: n(r.prep_minutes),
    commissionBps: n(r.commission_bps),
    fssaiNumber: strNull(r.fssai_number),
    fssaiExpiryDate: strNull(r.fssai_expiry_date),
    gstin: strNull(r.gstin),
    pan: strNull(r.pan),
    verificationStatus: strNull(r.verification_status) ?? (r.status === "ACTIVE" ? "VERIFIED" : "PENDING"),
    ownerName: strNull(r.owner_name),
    email: strNull(r.email),
    phone: strNull(r.phone),
    bankAccount: strNull(r.bank_account),
    bankIfsc: strNull(r.bank_ifsc),
    bankName: strNull(r.bank_name),
    active: r.active === true || r.active === 1 || r.status === "ACTIVE",
    hours,
    menu: menu.map((m) => ({
      id: m.id,
      category: m.category,
      name: m.name,
      pricePaise: n(m.price_paise),
      available: m.available === 1,
      veg: m.veg === 1,
    })),
    performance: {
      orders: n(s?.orders),
      gmv: n(s?.gmv),
      aov: n(s?.aov),
      cancellationRate: n(s?.orders) ? n(s?.cancels) / n(s?.orders) : 0,
      refunds: n(s?.refunds),
      label: "ACTUAL" as const,
    },
    contributionEstimate: finance
      ? {
          value: Math.round(n(s?.gmv) * (n(r.commission_bps) / 10000) * 0.55),
          label: "ESTIMATE" as const,
        }
      : null,
    dataMode: str(r.data_mode),
  };
}

export async function resolveRestaurantCityAndZone(
  sql: Awaited<ReturnType<typeof getSql>>,
  rest: {
    city_id?: unknown;
    zone_id?: unknown;
    city?: unknown;
    service_area?: unknown;
    address?: unknown;
  },
  outlets: Array<{ zone_id?: string | null }>,
  fallbackLat: number | null,
  fallbackLng: number | null,
): Promise<{ cityId: string; zoneId: string; cityName: string }> {
  let resolvedCityId = "";
  let resolvedZoneId = "";
  let resolvedCityName = "";

  const rawCityId = rest.city_id ? String(rest.city_id).trim() : "";
  if (rawCityId) {
    const cRows = await sql.query<{ id: string; name: string }>(`SELECT id, name FROM cities WHERE id = $1 LIMIT 1`, [rawCityId]);
    if (cRows[0]) {
      resolvedCityId = cRows[0].id;
      resolvedCityName = cRows[0].name;
    }
  }

  const rawZoneId = rest.zone_id ? String(rest.zone_id).trim() : "";
  if (rawZoneId) {
    const zRows = await sql.query<{ id: string; city_id: string }>(`SELECT id, city_id FROM service_zones WHERE id = $1 LIMIT 1`, [rawZoneId]);
    if (zRows[0]) {
      resolvedZoneId = zRows[0].id;
      if (!resolvedCityId && zRows[0].city_id) resolvedCityId = zRows[0].city_id;
    }
  }

  if (!resolvedZoneId) {
    const oZoneIds = outlets
      .map((o) => (o.zone_id ? String(o.zone_id).trim() : ""))
      .filter(Boolean);
    if (oZoneIds.length > 0) {
      const zRows = await sql.query<{ id: string; city_id: string }>(
        `SELECT id, city_id FROM service_zones WHERE id = ANY($1::text[])`,
        [oZoneIds]
      );
      const zById = new Map(zRows.map((z) => [z.id, z]));
      for (const oZoneId of oZoneIds) {
        const match = zById.get(oZoneId);
        if (match) {
          resolvedZoneId = match.id;
          if (!resolvedCityId && match.city_id) resolvedCityId = match.city_id;
          break;
        }
      }
    }
  }

  if (!resolvedCityId) {
    const allCities = await sql.query<{ id: string; name: string; state: string }>(`SELECT id, name, state FROM cities WHERE active = true`);
    const cityText = String(rest.city || "").trim().toLowerCase();
    const areaText = String(rest.service_area || "").trim().toLowerCase();
    const addrText = String(rest.address || "").trim().toLowerCase();
    const realCities = allCities.filter((c) => c.id !== "city_1" && c.name.trim().toLowerCase() !== "test");
    const candidates = realCities.length > 0 ? realCities : allCities;

    const matchedCity =
      candidates.find((c) => c.name.trim().toLowerCase() === cityText && cityText.length > 0) ||
      candidates.find((c) => c.name.trim().toLowerCase() === areaText && areaText.length > 0) ||
      candidates.find((c) => {
        const cn = c.name.trim().toLowerCase();
        return cn.length >= 3 && (cityText.includes(cn) || areaText.includes(cn) || addrText.includes(cn));
      });
    if (matchedCity) {
      resolvedCityId = matchedCity.id;
      resolvedCityName = matchedCity.name;
    }
  }

  if (!resolvedZoneId && resolvedCityId) {
    const zRows = await sql.query<{ id: string }>(
      `SELECT id FROM service_zones WHERE city_id = $1 ORDER BY active DESC LIMIT 1`,
      [resolvedCityId],
    );
    if (zRows[0]) resolvedZoneId = zRows[0].id;
  }

  if (!resolvedZoneId && fallbackLat != null && fallbackLng != null && fallbackLat >= 6 && fallbackLat <= 38 && fallbackLng >= 68 && fallbackLng <= 98) {
    const nearest = await sql.query<{ id: string; city_id: string }>(
      `SELECT id, city_id
       FROM service_zones
       WHERE active = true AND (center_lat <> 0 OR center_lng <> 0)
       ORDER BY ((center_lat - $1)*(center_lat - $1) + (center_lng - $2)*(center_lng - $2)) ASC
       LIMIT 1`,
      [fallbackLat, fallbackLng],
    );
    if (nearest[0]) {
      resolvedZoneId = nearest[0].id;
      if (!resolvedCityId && nearest[0].city_id) resolvedCityId = nearest[0].city_id;
    }
  }

  if (!resolvedZoneId) {
    const zRows = await sql.query<{ id: string; city_id: string }>(
      `SELECT id, city_id
       FROM service_zones
       ORDER BY active DESC, (case when center_lat <> 0 or center_lng <> 0 then 0 else 1 end) ASC
       LIMIT 1`,
    );
    if (zRows[0]) {
      resolvedZoneId = zRows[0].id;
      if (!resolvedCityId && zRows[0].city_id) resolvedCityId = zRows[0].city_id;
    }
  }

  if (resolvedCityId && !resolvedCityName) {
    const cRows = await sql.query<{ name: string }>(`SELECT name FROM cities WHERE id = $1 LIMIT 1`, [resolvedCityId]);
    if (cRows[0]) resolvedCityName = cRows[0].name;
  }

  return { cityId: resolvedCityId, zoneId: resolvedZoneId, cityName: resolvedCityName };
}

export async function setRestaurantStatus(
  ws: Workspace,
  id: string,
  status: string,
  reason: string,
) {
  const current = await getRestaurant(ws.ctx, id);
  const perm =
    status === "SUSPENDED" || status === "CLOSED"
      ? "suspend_restaurants"
      : status === "ACTIVE" || status === "APPROVED"
        ? "approve_restaurants"
        : "approve_restaurants";
  requireHighRisk(ws.ctx, perm, reason, { orgId: ws.ctx.orgId, cityId: String(current.cityId ?? "") });
  const sql = await getSql();
  const nextVerificationStatus = (status === "ACTIVE" || status === "APPROVED") ? "VERIFIED" : (status === "REJECTED" ? "REJECTED" : "PENDING");
  const nextActive = (status === "ACTIVE" || status === "APPROVED");

  let resolvedCityId = "";
  let resolvedZoneId = "";

  if (nextActive) {
    const restRows = await sql.query<{
      id: string;
      name: string;
      address: string;
      city: string;
      service_area: string;
      city_id: string | null;
      zone_id: string | null;
      lat: number | null;
      lng: number | null;
      phone: string | null;
      fssai_number: string | null;
      commission_bps: number | null;
    }>(`select id, name, address, city, service_area, city_id, zone_id, lat, lng, phone, fssai_number, commission_bps from restaurants where id=$1`, [id]);
    const rRow = restRows[0];
    const rLat = rRow && (typeof rRow.lat === "number" ? rRow.lat : parseFloat(String(rRow.lat ?? "")));
    const rLng = rRow && (typeof rRow.lng === "number" ? rRow.lng : parseFloat(String(rRow.lng ?? "")));
    const hasValidRestCoords = typeof rLat === "number" && typeof rLng === "number" && !Number.isNaN(rLat) && !Number.isNaN(rLng) && rLat >= 6 && rLat <= 38 && rLng >= 68 && rLng <= 98;

    const existingOutlets = await sql.query<{ id: string; zone_id: string | null; lat: number | null; lng: number | null }>(
      `select id, zone_id, lat, lng from restaurant_outlets where restaurant_id=$1`,
      [id],
    );

    const loc = await resolveRestaurantCityAndZone(
      sql,
      rRow ?? {},
      existingOutlets,
      hasValidRestCoords ? rLat : null,
      hasValidRestCoords ? rLng : null,
    );
    resolvedCityId = loc.cityId;
    resolvedZoneId = loc.zoneId;

    if (existingOutlets.length === 0) {
      if (!hasValidRestCoords) {
        throw new Error(`Cannot activate restaurant "${rRow?.name || id}" without valid geographic coordinates (lat: 6..38, lng: 68..98).`);
      }
      if (!resolvedZoneId) {
        throw new Error("Cannot activate restaurant: no service_zones configured in system.");
      }
      const outletId = nid("outl");
      const areaLabel = rRow?.city || loc.cityName || resolvedCityId || "Main Area";
      await sql.query(
        `insert into restaurant_outlets (
          id, restaurant_id, zone_id, name, address_line, area, lat, lng, phone, fssai_number, data_label, open_override, active, commission_bps
        ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'REAL', true, true, $11)`,
        [
          outletId,
          id,
          resolvedZoneId,
          rRow?.name || "Main Outlet",
          rRow?.address || "Main Road",
          areaLabel,
          rLat,
          rLng,
          rRow?.phone ?? null,
          rRow?.fssai_number ?? null,
          rRow?.commission_bps ?? 1500,
        ],
      );
    } else {
      let anyValid = false;
      const outletsMissingCoords: string[] = [];
      for (const outl of existingOutlets) {
        const oLat = typeof outl.lat === "number" ? outl.lat : parseFloat(String(outl.lat ?? ""));
        const oLng = typeof outl.lng === "number" ? outl.lng : parseFloat(String(outl.lng ?? ""));
        if (!Number.isNaN(oLat) && !Number.isNaN(oLng) && oLat >= 6 && oLat <= 38 && oLng >= 68 && oLng <= 98) {
          anyValid = true;
        } else if (hasValidRestCoords) {
          outletsMissingCoords.push(outl.id);
          anyValid = true;
        }
      }
      if (outletsMissingCoords.length > 0) {
        await sql.query(`update restaurant_outlets set lat=$2, lng=$3 where id = ANY($1::text[])`, [outletsMissingCoords, rLat, rLng]);
      }
      if (!anyValid && !hasValidRestCoords) {
        throw new Error(`Cannot activate restaurant "${rRow?.name || id}": outlet lacks valid geographic coordinates (lat: 6..38, lng: 68..98).`);
      }
      await sql.query(
        `update restaurant_outlets
         set active=true,
             data_label='REAL',
             zone_id=coalesce(nullif(zone_id, ''), $2)
         where restaurant_id=$1`,
        [id, resolvedZoneId || null],
      );
    }
  } else {
    await sql.query(`update restaurant_outlets set active=false where restaurant_id=$1`, [id]);
  }

  if (nextActive) {
    await sql.query(
      `update restaurants
       set status=$2,
           verification_status=$3,
           active=true,
           kyc_status='VERIFIED',
           data_label='REAL',
           data_mode='LIVE',
           city_id=coalesce(nullif(city_id, ''), $5),
           zone_id=coalesce(nullif(zone_id, ''), $6),
           org_id=coalesce(org_id, $4),
           updated_at=now()
       where id=$1`,
      [id, status, nextVerificationStatus, ws.ctx.orgId, resolvedCityId || null, resolvedZoneId || null]
    );
  } else {
    await sql.query(
      `update restaurants set status=$2, verification_status=$3, active=false, data_label='REAL', org_id=coalesce(org_id, $4), updated_at=now() where id=$1`,
      [id, status, nextVerificationStatus, ws.ctx.orgId]
    );
  }

  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "restaurant.status",
    targetType: "restaurant",
    targetId: id,
    previous: { status: current.status },
    next: { status, verificationStatus: nextVerificationStatus, active: nextActive },
    reason,
  });
  return { ok: true as const, id, status, verificationStatus: nextVerificationStatus, active: nextActive };
}

export interface PartnerOnboardingChecks {
  dataLabel: boolean;
  fssai: boolean;
  fssaiExpiry: boolean;
  pan: boolean;
  ifsc: boolean;
  bankAccount: boolean;
  gstin: boolean;
  coordinates: boolean;
  zone: boolean;
}

export interface PartnerOnboardingEvaluationResult {
  ok: boolean;
  restaurantId: string;
  verificationStatus: "VERIFIED" | "UNDER_REVIEW";
  active: boolean;
  checks: PartnerOnboardingChecks;
  reasons: string[];
}

export async function evaluateAndVerifyPartnerOnboarding(
  ws: Workspace,
  restaurantId: string,
): Promise<PartnerOnboardingEvaluationResult> {
  requirePermission(ws.ctx, "approve_restaurants");
  const sql = await getSql();

  const isSuper = ws.ctx.actingRoleKey === "SUPER_ADMIN";
  const restRows = await sql.query<Record<string, unknown>>(
    `SELECT * FROM restaurants WHERE id = $1 ${isSuper ? "" : "AND (org_id = $2 OR org_id IS NULL)"} LIMIT 1`,
    isSuper ? [restaurantId] : [restaurantId, ws.ctx.orgId],
  );
  const r = restRows[0];
  if (!r) {
    throw new ForbiddenError(`Restaurant "${restaurantId}" not found in current organization.`);
  }

  const outlets = await sql.query<{
    id: string;
    zone_id: string;
    lat: number;
    lng: number;
    active: boolean;
    data_label: string;
  }>(
    `SELECT id, zone_id, lat, lng, active, data_label FROM restaurant_outlets WHERE restaurant_id = $1`,
    [restaurantId],
  );

  const reasons: string[] = [];
  const checks: PartnerOnboardingChecks = {
    dataLabel: false,
    fssai: false,
    fssaiExpiry: false,
    pan: false,
    ifsc: false,
    bankAccount: false,
    gstin: false,
    coordinates: false,
    zone: false,
  };

  // 1. Data Label check (must be 'REAL', 'SIMULATED' is blocked)
  const restDataLabel = String(r.data_label || "").trim().toUpperCase();
  if (restDataLabel === "REAL") {
    checks.dataLabel = true;
  } else {
    reasons.push("Entity data_label is not REAL (simulated entities blocked from live commerce)");
  }

  // 2. FSSAI 14-digit format check
  const fssaiRaw = String(r.fssai_number || r.fssai_license_number || "").trim();
  const fssaiValid = ((): boolean => {
    if (!/^[123]\d{13}$/.test(fssaiRaw)) return false;
    const stateCode = fssaiRaw.slice(1, 3);
    const stateNum = parseInt(stateCode, 10);
    if (stateCode !== "00" && (stateNum < 1 || stateNum > 38)) return false;
    if (stateCode === "00" && fssaiRaw[0] === "2") return false; // State license cannot have central code 00
    const serial = fssaiRaw.slice(8, 14);
    if (serial === "000000") return false;
    return true;
  })();
  if (fssaiValid) {
    checks.fssai = true;
  } else {
    reasons.push("FSSAI number is invalid: must be 14 numeric digits starting with 1/2/3 with valid state code and non-zero serial");
  }

  // 3. FSSAI Expiry check
  const expiryRaw = r.fssai_expiry_date ? String(r.fssai_expiry_date) : "";
  const expiryValid = ((): boolean => {
    if (!expiryRaw) return false;
    const d = new Date(expiryRaw);
    if (Number.isNaN(d.getTime())) return false;
    return d.getTime() > Date.now();
  })();
  if (expiryValid) {
    checks.fssaiExpiry = true;
  } else {
    reasons.push("FSSAI certificate is missing, unparseable, or expired");
  }

  // 4. PAN 10-char format check
  const panRaw = String(r.pan || "").trim().toUpperCase();
  if (/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(panRaw)) {
    checks.pan = true;
  } else {
    reasons.push("Permanent Account Number (PAN) is invalid: must be 10 characters (5 uppercase letters, 4 digits, 1 uppercase letter)");
  }

  // 5. Bank IFSC 11-char format check
  const ifscRaw = String(r.bank_ifsc || "").trim().toUpperCase();
  if (/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifscRaw)) {
    checks.ifsc = true;
  } else {
    reasons.push("Bank IFSC is invalid: must be 11 characters starting with 4 letters, 5th char '0', followed by 6 alphanumeric characters");
  }

  // 6. Bank Account (>= 9 digits)
  const bankAccRaw = String(r.bank_account || "").trim().replace(/\D/g, "");
  if (bankAccRaw.length >= 9 && bankAccRaw.length <= 18) {
    checks.bankAccount = true;
  } else {
    reasons.push("Bank account number is invalid: must contain between 9 and 18 numeric digits");
  }

  // 7. GSTIN (optional if not provided; if provided, must be 15 chars)
  const gstinRaw = String(r.gstin || "").trim().toUpperCase();
  if (!gstinRaw) {
    checks.gstin = true; // Optional for small micro-enterprises below threshold
  } else if (/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(gstinRaw)) {
    checks.gstin = true;
  } else {
    reasons.push("Provided GSTIN is invalid: must be exactly 15 statutory characters");
  }

  // 8. Coordinates validation (must be valid lat in 6..38, lng in 68..98)
  const rLat = typeof r.lat === "number" ? r.lat : parseFloat(String(r.lat ?? ""));
  const rLng = typeof r.lng === "number" ? r.lng : parseFloat(String(r.lng ?? ""));
  const rCoordsValid = !Number.isNaN(rLat) && !Number.isNaN(rLng) && rLat >= 6 && rLat <= 38 && rLng >= 68 && rLng <= 98;

  let outletCoordsValid = false;
  let resolvedLat = rCoordsValid ? rLat : 0;
  let resolvedLng = rCoordsValid ? rLng : 0;

  for (const o of outlets) {
    const oLat = typeof o.lat === "number" ? o.lat : parseFloat(String(o.lat ?? ""));
    const oLng = typeof o.lng === "number" ? o.lng : parseFloat(String(o.lng ?? ""));
    if (!Number.isNaN(oLat) && !Number.isNaN(oLng) && oLat >= 6 && oLat <= 38 && oLng >= 68 && oLng <= 98) {
      outletCoordsValid = true;
      if (!resolvedLat) {
        resolvedLat = oLat;
        resolvedLng = oLng;
      }
      break;
    }
  }

  if (rCoordsValid || outletCoordsValid) {
    checks.coordinates = true;
  } else {
    reasons.push("Geographic coordinates are invalid or out of bounds (lat: 6..38, lng: 68..98 required for live delivery dispatch)");
  }

  // 9. City & Service Zone resolution
  const loc = await resolveRestaurantCityAndZone(
    sql,
    r,
    outlets,
    resolvedLat || null,
    resolvedLng || null,
  );
  const resolvedZoneId = loc.zoneId;
  const resolvedCityId = loc.cityId;

  if (resolvedZoneId) {
    checks.zone = true;
  } else {
    reasons.push("No valid active service_zones found to map restaurant outlet");
  }

  const allPassed =
    checks.dataLabel &&
    checks.fssai &&
    checks.fssaiExpiry &&
    checks.pan &&
    checks.ifsc &&
    checks.bankAccount &&
    checks.gstin &&
    checks.coordinates &&
    checks.zone;

  if (allPassed) {
    // 1. Update restaurant to ACTIVE / VERIFIED / LIVE with resolved city & zone
    await sql.query(
      `UPDATE restaurants
       SET status = 'ACTIVE',
           verification_status = 'VERIFIED',
           active = true,
           kyc_status = 'VERIFIED',
           data_label = 'REAL',
           data_mode = 'LIVE',
           verification_note = 'Autonomous Statutory Verification Passed',
           city_id = COALESCE(NULLIF(city_id, ''), $6),
           zone_id = COALESCE(NULLIF(zone_id, ''), $2),
           lat = CASE WHEN lat IS NULL OR lat = 0 THEN $3 ELSE lat END,
           lng = CASE WHEN lng IS NULL OR lng = 0 THEN $4 ELSE lng END,
           org_id = COALESCE(org_id, $5),
           updated_at = NOW()
       WHERE id = $1`,
      [restaurantId, resolvedZoneId, resolvedLat, resolvedLng, ws.ctx.orgId, resolvedCityId || null],
    );

    // 2. Ensure outlet exists and is active
    if (outlets.length === 0) {
      const outletId = nid("outl");
      const areaLabel = r.city || loc.cityName || resolvedCityId || "Main Area";
      await sql.query(
        `INSERT INTO restaurant_outlets (
          id, restaurant_id, zone_id, name, address_line, area, lat, lng, phone, fssai_number, data_label, open_override, active, commission_bps
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'REAL', true, true, $11)`,
        [
          outletId,
          restaurantId,
          resolvedZoneId,
          r.name || "Main Outlet",
          r.address || "Main Road",
          areaLabel,
          resolvedLat,
          resolvedLng,
          r.phone ? String(r.phone) : null,
          fssaiRaw,
          n(r.commission_bps) || 1500,
        ],
      );
    } else {
      await sql.query(
        `UPDATE restaurant_outlets
         SET active = true,
             data_label = 'REAL',
             zone_id = COALESCE(NULLIF(zone_id, ''), $2),
             lat = CASE WHEN lat IS NULL OR lat = 0 THEN $3 ELSE lat END,
             lng = CASE WHEN lng IS NULL OR lng = 0 THEN $4 ELSE lng END
         WHERE restaurant_id = $1`,
        [restaurantId, resolvedZoneId, resolvedLat, resolvedLng],
      );
    }

    // 3. Append audit log
    await appendAudit({
      orgId: ws.ctx.orgId,
      employeeId: ws.ctx.employeeId,
      userId: ws.ctx.userId,
      roleKey: ws.ctx.actingRoleKey,
      action: "restaurant.autonomous_verified",
      targetType: "restaurant",
      targetId: restaurantId,
      previous: { verificationStatus: r.verification_status, status: r.status, active: r.active },
      next: { verificationStatus: "VERIFIED", status: "ACTIVE", active: true },
      reason: "Autonomous Statutory Verification Passed",
    });

    return {
      ok: true,
      restaurantId,
      verificationStatus: "VERIFIED",
      active: true,
      checks,
      reasons: [],
    };
  } else {
    const note = reasons.join("; ");
    // Update restaurant to UNDER_REVIEW
    await sql.query(
      `UPDATE restaurants
       SET status = 'PENDING',
           verification_status = 'UNDER_REVIEW',
           active = false,
           verification_note = $2,
           org_id = COALESCE(org_id, $3),
           updated_at = NOW()
       WHERE id = $1`,
      [restaurantId, note, ws.ctx.orgId],
    );

    // Ensure outlets are inactive
    await sql.query(
      `UPDATE restaurant_outlets SET active = false WHERE restaurant_id = $1`,
      [restaurantId],
    );

    // Append audit log
    await appendAudit({
      orgId: ws.ctx.orgId,
      employeeId: ws.ctx.employeeId,
      userId: ws.ctx.userId,
      roleKey: ws.ctx.actingRoleKey,
      action: "restaurant.autonomous_review_flagged",
      targetType: "restaurant",
      targetId: restaurantId,
      previous: { verificationStatus: r.verification_status, status: r.status, active: r.active },
      next: { verificationStatus: "UNDER_REVIEW", status: "PENDING", active: false },
      reason: note,
    });

    return {
      ok: true,
      restaurantId,
      verificationStatus: "UNDER_REVIEW",
      active: false,
      checks,
      reasons,
    };
  }
}

export async function listOnboardingSubmissions(ctx: AccessContext) {
  requirePermission(ctx, "view_restaurants");
  const sql = await getSql();
  const rows = await sql.query<Record<string, unknown>>(
    `select r.*, 
            (select count(*)::int from menu_items m where m.restaurant_id = r.id) as menu_count,
            c.contract_number, c.payment_status as contract_payment_status, c.signed_at as contract_signed_at, c.terms_accepted as contract_terms_accepted
     from restaurants r
     left join b2b_franchise_contracts c on c.restaurant_id = r.id
     where r.org_id = $1
     order by r.created_at desc`,
    [ctx.orgId],
  );
  return rows.map((r) => ({
    restaurantId: String(r.id),
    name: String(r.name),
    displayName: strNull(r.display_name),
    ownerName: strNull(r.owner_name),
    phone: strNull(r.phone) ?? String(r.phone_masked || ""),
    email: strNull(r.email),
    cuisine: String(r.cuisine || ""),
    address: String(r.address || ""),
    cityId: String(r.city_id || ""),
    fssaiNumber: strNull(r.fssai_number),
    fssaiExpiryDate: strNull(r.fssai_expiry_date),
    gstin: strNull(r.gstin),
    pan: strNull(r.pan),
    bankAccount: strNull(r.bank_account),
    bankIfsc: strNull(r.bank_ifsc),
    bankName: strNull(r.bank_name),
    status: String(r.status),
    verificationStatus: strNull(r.verification_status) ?? (r.status === "ACTIVE" ? "VERIFIED" : "PENDING"),
    active: r.active === true || r.active === 1 || r.status === "ACTIVE",
    commissionBps: n(r.commission_bps),
    menuItemsCount: n(r.menu_count),
    contract: r.contract_number ? {
      contractNumber: String(r.contract_number),
      paymentStatus: String(r.contract_payment_status),
      signedAt: iso(r.contract_signed_at),
      termsAccepted: Boolean(r.contract_terms_accepted),
    } : null,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  }));
}

export async function listRiders(ctx: AccessContext, q?: string) {
  requirePermission(ctx, "view_riders");
  const sql = await getSql();
  const params: unknown[] = [ctx.orgId];
  let where = "org_id=$1";
  if (ctx.cityId) {
    params.push(ctx.cityId);
    where += ` and city_id=$${params.length}`;
  }
  if (q) {
    params.push(`%${q}%`);
    where += ` and full_name ilike $${params.length}`;
  }
  const rows = await sql.query<Record<string, unknown>>(
    `select * from riders where ${where} order by online desc, full_name`,
    params,
  );
  const finance = ctx.permissions.includes("view_finance") || ctx.actingRoleKey === "SUPER_ADMIN";
  return rows.map((r) => {
    const rawPhone = String(r.phone ?? "");
    const maskedPhone = rawPhone ? rawPhone.replace(/.(?=.{4})/g, "X") : "";
    return {
      id: String(r.id),
      name: String(r.full_name ?? "Delivery Partner"),
      status: String(r.status ?? "OFFLINE"),
      online: n(r.online) === 1 || r.is_online === true || r.status === "ONLINE",
      vehicle: String(r.vehicle_type ?? "MOTORCYCLE"),
      kycStatus: String(r.kyc_status ?? "DRAFT"),
      cityId: String(r.city_id ?? ""),
      zoneId: String(r.zone_id ?? ""),
      activeOrderId: r.active_order_id ? String(r.active_order_id) : null,
      lat: r.lat == null ? null : n(r.lat),
      lng: r.lng == null ? null : n(r.lng),
      rating: n(r.rating_x10) / 10,
      cashCollectedPaise: finance ? n(r.cash_collected_paise) : null,
      cashReconciledPaise: finance ? n(r.cash_reconciled_paise) : null,
      phoneMasked: maskedPhone,
      dataMode: String(r.data_mode ?? "PRODUCTION"),
    };
  });
}

export async function getRider(ctx: AccessContext, id: string) {
  const all = await listRiders(ctx);
  const rider = all.find((r) => r.id === id);
  if (!rider) throw new ForbiddenError("Rider not found");
  const sql = await getSql();
  const hist = await sql.query<{ id: string; status: string; total_paise: number; placed_at: string }>(
    `select id, status, total_paise, placed_at from orders where rider_id=$1 order by placed_at desc limit 20`,
    [id],
  );
  return {
    ...rider,
    deliveries: hist.map((h) => ({
      id: h.id,
      status: h.status,
      totalPaise: n(h.total_paise),
      placedAt: iso(h.placed_at),
    })),
  };
}

export async function setRiderStatus(ws: Workspace, id: string, status: string, reason: string) {
  requireHighRisk(
    ws.ctx,
    status === "SUSPENDED" ? "suspend_riders" : "approve_riders",
    reason,
  );
  const sql = await getSql();
  const prev = await sql.query<{ status: string; city_id: string }>(
    `select status, city_id from riders where id=$1 and org_id=$2`,
    [id, ws.ctx.orgId],
  );
  if (!prev[0]) throw new ForbiddenError("Rider not found");
  if (ws.ctx.cityId && prev[0].city_id !== ws.ctx.cityId) throw new ForbiddenError("City isolation");
  await sql.query(`update riders set status=$3, online=$4 where id=$1 and org_id=$2`, [
    id,
    ws.ctx.orgId,
    status,
    status === "ONLINE" || status === "BUSY" ? 1 : 0,
  ]);
  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "rider.status",
    targetType: "rider",
    targetId: id,
    previous: { status: prev[0].status },
    next: { status },
    reason,
  });
  return { ok: true as const };
}

export async function listCustomers(ctx: AccessContext, q?: string) {
  requirePermission(ctx, "view_customers");
  const sql = await getSql();
  const params: unknown[] = [ctx.orgId];
  let where = "org_id=$1";
  if (ctx.cityId) {
    params.push(ctx.cityId);
    where += ` and city_id=$${params.length}`;
  }
  if (q) {
    params.push(`%${q}%`);
    where += ` and (display_ref ilike $${params.length} or phone_masked ilike $${params.length})`;
  }
  const rows = await sql.query<Record<string, unknown>>(
    `select id, display_ref, phone_masked, status, loyalty_tier, order_count, risk_score, city_id, last_order_at, data_mode
     from customers where ${where} order by display_ref limit 80`,
    params,
  );
  return rows.map((c) => ({
    id: String(c.id),
    displayRef: String(c.display_ref),
    phoneMasked: String(c.phone_masked),
    status: String(c.status),
    loyaltyTier: String(c.loyalty_tier),
    orderCount: n(c.order_count),
    riskScore: n(c.risk_score),
    cityId: String(c.city_id),
    lastOrderAt: iso(c.last_order_at),
    dataMode: String(c.data_mode),
  }));
}

export async function getCustomer(ctx: AccessContext, id: string) {
  requirePermission(ctx, "view_customers");
  const sql = await getSql();
  const rows = await sql.query<Record<string, unknown>>(
    `select id, display_ref, phone_masked, status, loyalty_tier, order_count, risk_score, city_id, last_order_at, data_mode
     from customers where id=$1 and org_id=$2 ${ctx.cityId ? "and city_id=$3" : ""}`,
    ctx.cityId ? [id, ctx.orgId, ctx.cityId] : [id, ctx.orgId],
  );
  const c = rows[0];
  if (!c) throw new ForbiddenError("Customer not found");
  const orders = await sql.query<{
    id: string;
    status: string;
    total_paise: number;
    placed_at: string;
    restaurant: string;
  }>(
    `select o.id, o.status, o.total_paise, o.placed_at, r.name as restaurant
     from orders o join restaurants r on r.id=o.restaurant_id
     where o.customer_id=$1 and o.org_id=$2 ${ctx.cityId ? "and o.city_id=$3" : ""}
     order by o.placed_at desc limit 20`,
    ctx.cityId ? [id, ctx.orgId, ctx.cityId] : [id, ctx.orgId],
  );
  return {
    id: String(c.id),
    displayRef: String(c.display_ref),
    phoneMasked: String(c.phone_masked),
    status: String(c.status),
    loyaltyTier: String(c.loyalty_tier),
    orderCount: n(c.order_count),
    riskScore: n(c.risk_score),
    cityId: String(c.city_id),
    lastOrderAt: iso(c.last_order_at),
    dataMode: String(c.data_mode),
    orders: orders.map((o) => ({
      id: o.id,
      status: o.status,
      restaurant: o.restaurant,
      totalPaise: n(o.total_paise),
      placedAt: iso(o.placed_at),
      customer_id: id,
    })),
  };
}

export async function updateCustomer(
  ws: Workspace,
  input: { id: string; status?: string; loyaltyTier?: string; notes?: string; reason: string },
) {
  requireHighRisk(ws.ctx, "edit_customers", input.reason);
  const prev = await getCustomer(ws.ctx, input.id);
  const sql = await getSql();
  await sql.query(
    `update customers set status=coalesce($3, status), loyalty_tier=coalesce($4, loyalty_tier) where id=$1 and org_id=$2`,
    [input.id, ws.ctx.orgId, input.status ?? null, input.loyaltyTier ?? null],
  );
  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "customer.updated",
    targetType: "customer",
    targetId: input.id,
    previous: { status: prev.status, loyaltyTier: prev.loyaltyTier },
    next: input,
    reason: input.reason,
  });
  return { ok: true as const };
}

export async function listTickets(ctx: AccessContext, queue?: string, status?: string) {
  requirePermission(ctx, "manage_support");
  const sql = await getSql();
  const params: unknown[] = [ctx.orgId];
  let where = "org_id=$1";
  if (ctx.cityId) {
    params.push(ctx.cityId);
    where += ` and (city_id is null or city_id=$${params.length})`;
  }
  if (queue) {
    params.push(queue);
    where += ` and queue=$${params.length}`;
  }
  if (status) {
    params.push(status);
    where += ` and status=$${params.length}`;
  }
  const rows = await sql.query<Record<string, unknown>>(
    `select * from tickets where ${where} order by opened_at desc limit 80`,
    params,
  );
  return rows.map((t) => ({
    id: String(t.id),
    queue: String(t.queue),
    category: String(t.category),
    status: String(t.status),
    priority: String(t.priority),
    subject: String(t.subject),
    orderId: t.order_id ? String(t.order_id) : null,
    assignedEmployeeId: t.assigned_employee_id ? String(t.assigned_employee_id) : null,
    slaMinutes: n(t.sla_minutes),
    openedAt: iso(t.opened_at),
    resolutionCode: t.resolution_code ? String(t.resolution_code) : null,
  }));
}

export async function getTicket(ctx: AccessContext, id: string) {
  requirePermission(ctx, "manage_support");
  const sql = await getSql();
  const tix = await sql.query<Record<string, unknown>>(
    `select * from tickets where id=$1 and org_id=$2`,
    [id, ctx.orgId],
  );
  const t = tix[0];
  if (!t) throw new ForbiddenError("Ticket not found");
  if (ctx.cityId && t.city_id && t.city_id !== ctx.cityId) throw new ForbiddenError("City isolation");
  const msgs = await sql.query<{
    id: string;
    visibility: string;
    author_type: string;
    body: string;
    created_at: string;
  }>(`select id, visibility, author_type, body, created_at from ticket_messages where ticket_id=$1 order by created_at`, [id]);
  return {
    id: str(t.id),
    queue: str(t.queue),
    category: str(t.category),
    status: str(t.status),
    priority: str(t.priority),
    subject: str(t.subject),
    orderId: strNull(t.order_id),
    customerId: strNull(t.customer_id),
    restaurantId: strNull(t.restaurant_id),
    riderId: strNull(t.rider_id),
    assignedEmployeeId: strNull(t.assigned_employee_id),
    slaMinutes: n(t.sla_minutes),
    openedAt: iso(t.opened_at),
    resolvedAt: iso(t.resolved_at),
    resolutionCode: strNull(t.resolution_code),
    slaBreached: Boolean(
      !t.resolved_at &&
        t.opened_at &&
        Date.now() - new Date(String(t.opened_at)).getTime() > n(t.sla_minutes) * 60_000,
    ),
    messages: msgs.map((m) => ({
      id: m.id,
      visibility: m.visibility,
      authorType: m.author_type,
      body: m.body,
      at: iso(m.created_at),
    })),
  };
}

export async function mutateTicket(
  ws: Workspace,
  input: {
    id: string;
    action: "assign" | "note" | "reply" | "resolve" | "reopen";
    body?: string;
    employeeId?: string;
    resolutionCode?: string;
    idempotencyKey?: string;
  },
) {
  return rememberIdempotency(ws, input.idempotencyKey, `ticket.${input.action}`, async () => {
    requirePermission(ws.ctx, "manage_support");
    const sql = await getSql();
    const t = await getTicket(ws.ctx, input.id);
    if (input.action === "assign") {
      await sql.query(`update tickets set assigned_employee_id=$2, status='ASSIGNED' where id=$1`, [
        input.id,
        input.employeeId ?? ws.ctx.employeeId,
      ]);
    } else if (input.action === "note" || input.action === "reply") {
      await sql.query(
        `insert into ticket_messages (id, ticket_id, org_id, visibility, author_type, author_employee_id, body)
         values ($1,$2,$3,$4,'employee',$5,$6)`,
        [
          nid("tm"),
          input.id,
          ws.ctx.orgId,
          input.action === "note" ? "internal" : "public",
          ws.ctx.employeeId,
          input.body ?? "",
        ],
      );
      if (input.action === "reply") {
        await sql.query(`update tickets set status='WAITING' where id=$1`, [input.id]);
      }
    } else if (input.action === "resolve") {
      await sql.query(
        `update tickets set status='RESOLVED', resolved_at=now(), resolution_code=$2 where id=$1`,
        [input.id, input.resolutionCode ?? input.body ?? "resolved"],
      );
    } else if (input.action === "reopen") {
      await sql.query(`update tickets set status='OPEN', resolved_at=null where id=$1`, [input.id]);
    }
    await appendAudit({
      orgId: ws.ctx.orgId,
      employeeId: ws.ctx.employeeId,
      userId: ws.ctx.userId,
      roleKey: ws.ctx.actingRoleKey,
      action: `ticket.${input.action}`,
      targetType: "ticket",
      targetId: input.id,
      previous: { status: t.status },
      next: input,
    });
    return { ok: true as const };
  });
}

export async function financeSummary(ctx: AccessContext) {
  requirePermission(ctx, "view_finance");
  const sql = await getSql();
  const city = ctx.cityId;
  const rows = await sql.query<{
    commission: number;
    delivery: number;
    service: number;
    rider: number;
    payment: number;
    refunds: number;
    discounts: number;
    gmv: number;
    orders: number;
  }>(
    `select
      coalesce(sum(commission_paise) filter (where status not in ('CANCELLED','PAYMENT_FAILED')),0)::int as commission,
      coalesce(sum(delivery_fee_paise) filter (where status not in ('CANCELLED','PAYMENT_FAILED')),0)::int as delivery,
      coalesce(sum(service_fee_paise) filter (where status not in ('CANCELLED','PAYMENT_FAILED')),0)::int as service,
      coalesce(sum(rider_payout_paise),0)::int as rider,
      coalesce(sum(payment_fee_paise),0)::int as payment,
      coalesce(sum(refund_paise),0)::int as refunds,
      coalesce(sum(platform_discount_paise),0)::int as discounts,
      coalesce(sum(total_paise),0)::int as gmv,
      count(*)::int as orders
     from orders where org_id=$1 ${city ? "and city_id=$2" : ""}`,
    city ? [ctx.orgId, city] : [ctx.orgId],
  );
  const r = rows[0] ?? {
    commission: 0,
    delivery: 0,
    service: 0,
    rider: 0,
    payment: 0,
    refunds: 0,
    discounts: 0,
    gmv: 0,
    orders: 0,
  };
  const revenue = n(r.commission) + n(r.delivery) + n(r.service);
  const variable = n(r.rider) + n(r.payment) + n(r.refunds) + n(r.discounts);
  return {
    label: "ACTUAL" as const,
    revenue: {
      commissions: n(r.commission),
      delivery: n(r.delivery),
      serviceFees: n(r.service),
      advertising: 0,
      subscriptions: 0,
      total: revenue,
    },
    costs: {
      riderPayouts: n(r.rider),
      paymentProcessing: n(r.payment),
      refunds: n(r.refunds),
      promotions: n(r.discounts),
      support: 0,
      infrastructure: 0,
      total: variable,
    },
    contribution: {
      total: revenue - variable,
      perOrder: n(r.orders) ? Math.round((revenue - variable) / n(r.orders)) : 0,
      label: "ESTIMATE" as const,
    },
    gmv: n(r.gmv),
    orders: n(r.orders),
  };
}

export async function settlementRows(ctx: AccessContext, party: "RESTAURANT" | "RIDER") {
  requirePermission(ctx, "view_finance");
  const sql = await getSql();
  if (party === "RESTAURANT") {
    const rows = await sql.query<{
      restaurant_id: string;
      name: string;
      orders: number;
      food: number;
      commission: number;
      settlement: number;
    }>(
      `select o.restaurant_id, r.name,
              count(*)::int as orders,
              coalesce(sum(o.food_paise),0)::int as food,
              coalesce(sum(o.commission_paise),0)::int as commission,
              coalesce(sum(o.food_paise - o.restaurant_discount_paise - o.commission_paise + o.platform_discount_paise),0)::int as settlement
       from orders o join restaurants r on r.id=o.restaurant_id
       where o.org_id=$1 and o.status='DELIVERED' ${ctx.cityId ? "and o.city_id=$2" : ""}
       group by o.restaurant_id, r.name
       order by settlement desc`,
      ctx.cityId ? [ctx.orgId, ctx.cityId] : [ctx.orgId],
    );
    return rows.map((x) => ({
      id: x.restaurant_id,
      name: x.name,
      orders: n(x.orders),
      foodPaise: n(x.food),
      commissionPaise: n(x.commission),
      payablePaise: n(x.settlement),
      status: "READY",
      label: "ACTUAL" as const,
    }));
  }
  const rows = await sql.query<{
    rider_id: string;
    name: string;
    orders: number;
    payout: number;
    cash: number;
  }>(
    `select o.rider_id, rd.full_name as name,
            count(*)::int as orders,
            coalesce(sum(o.rider_payout_paise),0)::int as payout,
            coalesce(sum(case when o.payment_method='COD' then o.total_paise else 0 end),0)::int as cash
     from orders o join riders rd on rd.id=o.rider_id
     where o.org_id=$1 and o.rider_id is not null and o.status='DELIVERED' ${ctx.cityId ? "and o.city_id=$2" : ""}
     group by o.rider_id, rd.full_name
     order by payout desc`,
    ctx.cityId ? [ctx.orgId, ctx.cityId] : [ctx.orgId],
  );
  return rows.map((x) => ({
    id: x.rider_id,
    name: x.name,
    orders: n(x.orders),
    payablePaise: n(x.payout),
    cashCollectedPaise: n(x.cash),
    reconciledPaise: 0,
    status: "PENDING",
    label: "ACTUAL" as const,
  }));
}

export async function listEmployees(ctx: AccessContext) {
  requirePermission(ctx, "manage_users");
  const sql = await getSql();
  const rows = await sql.query<Record<string, unknown>>(
    `select id, email, name, role_key, department, city_id, area_id, status, mfa_ready, last_active_at, assumed_role_key, access_expires_at
     from employees where org_id=$1 order by created_at`,
    [ctx.orgId],
  );
  return rows.map((e) => ({
    id: String(e.id),
    email: String(e.email),
    name: String(e.name),
    roleKey: String(e.role_key),
    department: String(e.department),
    cityId: e.city_id ? String(e.city_id) : null,
    areaId: e.area_id ? String(e.area_id) : null,
    status: String(e.status),
    mfaReady: n(e.mfa_ready) === 1,
    lastActiveAt: iso(e.last_active_at),
    assumedRoleKey: e.assumed_role_key ? String(e.assumed_role_key) : null,
    accessExpiresAt: iso(e.access_expires_at),
  }));
}

export async function inviteEmployee(
  ws: Workspace,
  input: {
    email: string;
    name: string;
    roleKey: string;
    department: string;
    cityId?: string | null;
    customPermissions?: string[];
  },
) {
  requirePermission(ws.ctx, "manage_users");
  if (input.roleKey === "SUPER_ADMIN" && ws.ctx.actingRoleKey !== "SUPER_ADMIN") {
    throw new ForbiddenError("Cannot grant Advanced Admin");
  }
  const sql = await getSql();
  const id = nid("emp");
  await sql.query(
    `insert into employees (id, org_id, email, name, role_key, department, city_id, status, custom_permissions_json, invited_by)
     values ($1,$2,$3,$4,$5,$6,$7,'INVITED',$8,$9)`,
    [
      id,
      ws.ctx.orgId,
      input.email.toLowerCase(),
      input.name,
      input.roleKey,
      input.department,
      input.cityId ?? null,
      input.customPermissions ? JSON.stringify(input.customPermissions) : null,
      ws.ctx.employeeId,
    ],
  );
  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "employee.invited",
    targetType: "employee",
    targetId: id,
    next: input,
  });
  return { id };
}

export async function updateEmployee(
  ws: Workspace,
  input: {
    id: string;
    roleKey?: string;
    status?: string;
    cityId?: string | null;
    department?: string;
    customPermissions?: string[];
    assumedRoleKey?: string | null;
    mfaReady?: boolean;
    reason: string;
  },
) {
  if (input.id !== ws.ctx.employeeId) requireHighRisk(ws.ctx, "manage_roles", input.reason);
  else if (input.assumedRoleKey !== undefined) requirePermission(ws.ctx, "assume_role");
  const sql = await getSql();
  const prev = await sql.query<Record<string, unknown>>(
    `select * from employees where id=$1 and org_id=$2`,
    [input.id, ws.ctx.orgId],
  );
  if (!prev[0]) throw new ForbiddenError("Employee not found");
  const nextRole = input.roleKey ?? String(prev[0].role_key);
  const nextStatus = input.status ?? String(prev[0].status);
  const nextCity = input.cityId === undefined ? prev[0].city_id : input.cityId;
  const nextDept = input.department ?? String(prev[0].department);
  const nextCustom =
    input.customPermissions !== undefined
      ? JSON.stringify(input.customPermissions)
      : prev[0].custom_permissions_json;
  const nextAssume =
    input.assumedRoleKey === undefined ? prev[0].assumed_role_key : input.assumedRoleKey;
  const nextMfa =
    input.mfaReady === undefined ? n(prev[0].mfa_ready) : input.mfaReady ? 1 : 0;
  await sql.query(
    `update employees set role_key=$3, status=$4, city_id=$5, department=$6, custom_permissions_json=$7, assumed_role_key=$8, mfa_ready=$9
     where id=$1 and org_id=$2`,
    [input.id, ws.ctx.orgId, nextRole, nextStatus, nextCity, nextDept, nextCustom, nextAssume, nextMfa],
  );
  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "employee.updated",
    targetType: "employee",
    targetId: input.id,
    previous: {
      role: prev[0].role_key,
      status: prev[0].status,
      city: prev[0].city_id,
      assumed: prev[0].assumed_role_key,
    },
    next: input,
    reason: input.reason,
  });
  return { ok: true as const };
}

export async function listAudit(ctx: AccessContext, q?: string) {
  requirePermission(ctx, "view_audit_logs");
  const sql = await getSql();
  const rows = await sql.query<Record<string, unknown>>(
    `select id, employee_id, role_key, action, target_type, target_id, previous_json, new_json, reason, created_at
     from audit_logs where org_id=$1 ${q ? "and (action ilike $2 or target_id ilike $2)" : ""}
     order by created_at desc limit 100`,
    q ? [ctx.orgId, `%${q}%`] : [ctx.orgId],
  );
  return rows.map((a) => ({
    id: String(a.id),
    employeeId: a.employee_id ? String(a.employee_id) : null,
    roleKey: a.role_key ? String(a.role_key) : null,
    action: String(a.action),
    targetType: a.target_type ? String(a.target_type) : null,
    targetId: a.target_id ? String(a.target_id) : null,
    previous: a.previous_json ? String(a.previous_json) : null,
    next: a.new_json ? String(a.new_json) : null,
    reason: a.reason ? String(a.reason) : null,
    at: iso(a.created_at),
  }));
}

export async function listFlags(ctx: AccessContext) {
  requirePermission(ctx, "manage_feature_flags");
  const sql = await getSql();
  const rows = await sql.query<{ key: string; state: string; rollout_pct: number; city_id: string | null; notes: string | null }>(
    `select key, state, rollout_pct, city_id, notes from feature_flags where org_id=$1 order by key`,
    [ctx.orgId],
  );
  const have = new Set(rows.map((r) => r.key));
  const missing = FEATURE_FLAG_KEYS.filter((k) => !have.has(k)).map((key) => ({
    key,
    state: "OFF",
    rollout_pct: 0,
    city_id: null,
    notes: null,
  }));
  return [...rows, ...missing].map((f) => ({
    key: f.key,
    state: f.state,
    rolloutPct: n(f.rollout_pct),
    cityId: f.city_id,
    notes: f.notes,
  }));
}

export async function setFlag(
  ws: Workspace,
  key: string,
  state: string,
  rolloutPct: number,
  reason: string,
) {
  requireHighRisk(ws.ctx, "manage_feature_flags", reason);
  const sql = await getSql();
  await sql.query(
    `insert into feature_flags (id, org_id, key, state, rollout_pct, notes)
     values ($1,$2,$3,$4,$5,$6)
     on conflict (org_id, key) do update set state=excluded.state, rollout_pct=excluded.rollout_pct`,
    [`ff_${key}`, ws.ctx.orgId, key, state, rolloutPct, reason],
  );
  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "feature_flag.changed",
    targetType: "feature_flag",
    targetId: key,
    next: { state, rolloutPct },
    reason,
  });
  return { ok: true as const };
}

export async function getBranding(ctx: AccessContext) {
  const sql = await getSql();
  const rows = await sql.query<Record<string, unknown>>(
    `select * from branding where org_id=$1`,
    [ctx.orgId],
  );
  const row = rows[0];
  if (!row) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = v == null ? "" : String(v);
  }
  return out;
}

export async function saveBranding(ws: Workspace, patch: Record<string, string>, reason: string) {
  requireHighRisk(ws.ctx, "manage_branding", reason);
  const sql = await getSql();
  const current = await getBranding(ws.ctx);
  const allowed = [
    "app_name",
    "color_bg",
    "color_fg",
    "color_primary",
    "color_primary_fg",
    "color_accent",
    "tagline",
    "domain",
    "app_store_name",
    "notification_sender",
    "invoice_branding",
    "customer_branding",
    "restaurant_branding",
    "rider_branding",
    "admin_branding",
    "legal_company_name",
    "support_email",
    "support_phone",
    "logo_svg",
    "favicon_svg",
  ];
  const next = { ...(current ?? {}), ...patch };
  const cols = allowed.filter((c) => c in next);
  const values = cols.map((c) => next[c]);
  const sets = cols.map((c, i) => `${c}=$${i + 2}`).join(",");
  await sql.query(`update branding set ${sets}, updated_at=now() where org_id=$1`, [
    ws.ctx.orgId,
    ...values,
  ]);
  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "branding.changed",
    targetType: "branding",
    targetId: ws.ctx.orgId,
    previous: current,
    next: patch,
    reason,
  });
  return { ok: true as const };
}

export async function getSettings(ctx: AccessContext): Promise<PlatformSettings> {
  requirePermission(ctx, "manage_platform_settings");
  const sql = await getSql();

  try {
    await sql.query(`
      CREATE TABLE IF NOT EXISTS app_configurations (
        key text PRIMARY KEY,
        value_json jsonb NOT NULL,
        category text NOT NULL DEFAULT 'general',
        description text,
        updated_at timestamptz NOT NULL DEFAULT now(),
        updated_by text
      );
    `);
  } catch (ddlErr) {
    console.warn("[Settings] app_configurations table init warning:", ddlErr);
  }

  const rows = await sql.query<{ settings_json: string }>(
    `select settings_json from platform_settings where org_id=$1`,
    [ctx.orgId],
  );

  let merged: PlatformSettings = { ...DEFAULT_SETTINGS };

  if (rows[0]?.settings_json) {
    try {
      const parsed = JSON.parse(rows[0].settings_json);
      merged = {
        ...DEFAULT_SETTINGS,
        ...parsed,
        modules: {
          ...DEFAULT_SETTINGS.modules,
          ...(parsed.modules || {}),
        },
        pricingDeliveryRules: {
          ...DEFAULT_SETTINGS.pricingDeliveryRules,
          ...(parsed.pricingDeliveryRules || {}),
        },
        dynamicBranding: {
          ...DEFAULT_SETTINGS.dynamicBranding,
          ...(parsed.dynamicBranding || {}),
        },
      };
    } catch {
      merged = { ...DEFAULT_SETTINGS };
    }
  }

  try {
    const configRows = await sql.query<{ key: string; value_json: any }>(
      `select key, value_json from app_configurations`
    );
    for (const c of configRows) {
      if (c.key === "platform_modules" && c.value_json) {
        merged.modules = { ...merged.modules, ...c.value_json };
      } else if (c.key === "pricing_delivery_rules" && c.value_json) {
        merged.pricingDeliveryRules = { ...merged.pricingDeliveryRules, ...c.value_json };
      } else if (c.key === "dynamic_branding" && c.value_json) {
        merged.dynamicBranding = { ...merged.dynamicBranding, ...c.value_json };
      }
    }
  } catch (cfgErr: unknown) {
    const code = (cfgErr as { code?: string } | null)?.code;
    if (code !== "42P01") {
      console.error("[Settings] Failed reading app_configurations:", cfgErr);
      throw cfgErr;
    }
  }

  return merged;
}

export async function saveSettings(ws: Workspace, settings: PlatformSettings, reason: string) {
  requireHighRisk(ws.ctx, "manage_platform_settings", reason);
  const sql = await getSql();
  const prev = await getSettings(ws.ctx);
  if (financialSettingsChanged(prev, settings)) {
    requireHighRisk(ws.ctx, "modify_financial_settings", reason);
  }
  const flags = await loadRuntimeFlags(ws.ctx.orgId);
  if (settings.codEnabled && !prev.codEnabled && !isFlagEnabled(flags, "cod")) {
    throw new ForbiddenError('Feature flag "cod" is OFF — cannot enable COD');
  }
  if (settings.otpRequired && !prev.otpRequired && !isFlagEnabled(flags, "delivery_otp")) {
    throw new ForbiddenError('Feature flag "delivery_otp" is OFF — cannot require OTP');
  }

  const normalizedSettings: PlatformSettings = {
    ...DEFAULT_SETTINGS,
    ...prev,
    ...settings,
    modules: {
      travel: Boolean(settings.modules?.travel ?? prev.modules?.travel ?? DEFAULT_SETTINGS.modules?.travel ?? true),
      utilities: Boolean(settings.modules?.utilities ?? prev.modules?.utilities ?? DEFAULT_SETTINGS.modules?.utilities ?? true),
      aiTutor: Boolean(settings.modules?.aiTutor ?? prev.modules?.aiTutor ?? DEFAULT_SETTINGS.modules?.aiTutor ?? true),
      jobs: Boolean(settings.modules?.jobs ?? prev.modules?.jobs ?? DEFAULT_SETTINGS.modules?.jobs ?? true),
      courier: Boolean(settings.modules?.courier ?? prev.modules?.courier ?? DEFAULT_SETTINGS.modules?.courier ?? true),
      foodDelivery: Boolean(settings.modules?.foodDelivery ?? prev.modules?.foodDelivery ?? DEFAULT_SETTINGS.modules?.foodDelivery ?? true),
    },
    pricingDeliveryRules: {
      courierBaseFareInr: Number(settings.pricingDeliveryRules?.courierBaseFareInr ?? prev.pricingDeliveryRules?.courierBaseFareInr ?? DEFAULT_SETTINGS.pricingDeliveryRules?.courierBaseFareInr ?? 30),
      courierPerKmRateInr: Number(settings.pricingDeliveryRules?.courierPerKmRateInr ?? prev.pricingDeliveryRules?.courierPerKmRateInr ?? DEFAULT_SETTINGS.pricingDeliveryRules?.courierPerKmRateInr ?? 10),
      courierBasePaise: Number(settings.pricingDeliveryRules?.courierBasePaise ?? prev.pricingDeliveryRules?.courierBasePaise ?? 3000),
      courierPerKmPaise: Number(settings.pricingDeliveryRules?.courierPerKmPaise ?? prev.pricingDeliveryRules?.courierPerKmPaise ?? 1000),
      nightFeeInr: Number(settings.pricingDeliveryRules?.nightFeeInr ?? prev.pricingDeliveryRules?.nightFeeInr ?? 15),
      nightFeePaise: Number(settings.pricingDeliveryRules?.nightFeePaise ?? prev.pricingDeliveryRules?.nightFeePaise ?? 1500),
      nightFeeActive: Boolean(settings.pricingDeliveryRules?.nightFeeActive ?? prev.pricingDeliveryRules?.nightFeeActive ?? false),
      platformCommissionBps: Number(settings.pricingDeliveryRules?.platformCommissionBps ?? prev.pricingDeliveryRules?.platformCommissionBps ?? 1800),
      townCommissionBps: Number(settings.pricingDeliveryRules?.townCommissionBps ?? prev.pricingDeliveryRules?.townCommissionBps ?? 2200),
      longDistanceCommissionBps: Number(settings.pricingDeliveryRules?.longDistanceCommissionBps ?? prev.pricingDeliveryRules?.longDistanceCommissionBps ?? 2800),
    },
    dynamicBranding: {
      customAccentColor: String(settings.dynamicBranding?.customAccentColor ?? prev.dynamicBranding?.customAccentColor ?? "#D97706"),
      announcementBanner: {
        enabled: Boolean(settings.dynamicBranding?.announcementBanner?.enabled ?? prev.dynamicBranding?.announcementBanner?.enabled ?? true),
        text: String(settings.dynamicBranding?.announcementBanner?.text ?? prev.dynamicBranding?.announcementBanner?.text ?? ""),
        linkUrl: settings.dynamicBranding?.announcementBanner?.linkUrl ?? prev.dynamicBranding?.announcementBanner?.linkUrl,
        bgGradient: settings.dynamicBranding?.announcementBanner?.bgGradient ?? prev.dynamicBranding?.announcementBanner?.bgGradient,
        badgeText: settings.dynamicBranding?.announcementBanner?.badgeText ?? prev.dynamicBranding?.announcementBanner?.badgeText,
      },
      featuredCityHubs: settings.dynamicBranding?.featuredCityHubs ?? prev.dynamicBranding?.featuredCityHubs ?? DEFAULT_SETTINGS.dynamicBranding?.featuredCityHubs ?? [],
    },
  };

  await sql.query(
    `INSERT INTO platform_settings (org_id, settings_json, updated_at, updated_by_employee_id)
     VALUES ($1, $2, now(), $3)
     ON CONFLICT (org_id) DO UPDATE SET settings_json = EXCLUDED.settings_json, updated_at = now(), updated_by_employee_id = EXCLUDED.updated_by_employee_id`,
    [ws.ctx.orgId, JSON.stringify(normalizedSettings), ws.ctx.employeeId],
  );

  try {
    await sql.query(`
      CREATE TABLE IF NOT EXISTS app_configurations (
        key text PRIMARY KEY,
        value_json jsonb NOT NULL,
        category text NOT NULL DEFAULT 'general',
        description text,
        updated_at timestamptz NOT NULL DEFAULT now(),
        updated_by text
      );
    `);

    if (normalizedSettings.modules) {
      await sql.query(
        `INSERT INTO app_configurations (key, value_json, category, description, updated_at, updated_by)
         VALUES ('platform_modules', $1::jsonb, 'governance', 'Dynamic module toggles: Travel, Utilities, AI Tutor, Jobs, Courier, Food Delivery', now(), $2)
         ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = now(), updated_by = EXCLUDED.updated_by`,
        [JSON.stringify(normalizedSettings.modules), ws.ctx.employeeId],
      );
    }

    if (normalizedSettings.pricingDeliveryRules) {
      await sql.query(
        `INSERT INTO app_configurations (key, value_json, category, description, updated_at, updated_by)
         VALUES ('pricing_delivery_rules', $1::jsonb, 'pricing', 'Courier base fare (default ₹30), per-km rate (default ₹10), night fee, platform commission settings', now(), $2)
         ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = now(), updated_by = EXCLUDED.updated_by`,
        [JSON.stringify(normalizedSettings.pricingDeliveryRules), ws.ctx.employeeId],
      );
    }

    if (normalizedSettings.dynamicBranding) {
      await sql.query(
        `INSERT INTO app_configurations (key, value_json, category, description, updated_at, updated_by)
         VALUES ('dynamic_branding', $1::jsonb, 'branding', 'Custom accents, announcement banners, and featured city hubs', now(), $2)
         ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = now(), updated_by = EXCLUDED.updated_by`,
        [JSON.stringify(normalizedSettings.dynamicBranding), ws.ctx.employeeId],
      );
    }

    await sql.query(
      `INSERT INTO app_configurations (key, value_json, category, description, updated_at, updated_by)
       VALUES ('global_governance', $1::jsonb, 'system', 'Complete UmarOS platform configuration state', now(), $2)
       ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [JSON.stringify(normalizedSettings), ws.ctx.employeeId],
    );
  } catch (confErr) {
    console.warn("[app_configurations upsert notice]", confErr);
  }

  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "settings.changed",
    targetType: "settings",
    targetId: ws.ctx.orgId,
    previous: prev,
    next: normalizedSettings,
    reason,
  });
  return { ok: true as const, settings: normalizedSettings };
}

export async function listAppConfigurations(ctx: AccessContext, category?: string) {
  requirePermission(ctx, "manage_platform_settings");
  const sql = await getSql();
  try {
    await sql.query(`
      CREATE TABLE IF NOT EXISTS app_configurations (
        key text PRIMARY KEY,
        value_json jsonb NOT NULL,
        category text NOT NULL DEFAULT 'general',
        description text,
        updated_at timestamptz NOT NULL DEFAULT now(),
        updated_by text
      );
    `);
    const rows = category
      ? await sql.query(`select * from app_configurations where category = $1 order by key`, [category])
      : await sql.query(`select * from app_configurations order by category, key`);
    return rows;
  } catch {
    return [];
  }
}

export async function getAppConfiguration(ctx: AccessContext, key: string) {
  requirePermission(ctx, "manage_platform_settings");
  const sql = await getSql();
  try {
    const rows = await sql.query(`select * from app_configurations where key = $1 limit 1`, [key]);
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

export async function setAppConfiguration(ws: Workspace, key: string, value: any, category: string, reason: string) {
  requireHighRisk(ws.ctx, "manage_platform_settings", reason);
  const sql = await getSql();
  await sql.query(`
    CREATE TABLE IF NOT EXISTS app_configurations (
      key text PRIMARY KEY,
      value_json jsonb NOT NULL,
      category text NOT NULL DEFAULT 'general',
      description text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      updated_by text
    );
  `);
  await sql.query(
    `INSERT INTO app_configurations (key, value_json, category, updated_at, updated_by)
     VALUES ($1, $2::jsonb, $3, now(), $4)
     ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, category = EXCLUDED.category, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [key, JSON.stringify(value), category || 'general', ws.ctx.employeeId]
  );
  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "configuration.changed",
    targetType: "configuration",
    targetId: key,
    next: value,
    reason,
  });
  return { ok: true as const, key, value };
}

export async function getPlatformGovernance(ctx: AccessContext) {
  const settings = await getSettings(ctx);
  return {
    modules: settings.modules ?? DEFAULT_SETTINGS.modules,
    pricingDeliveryRules: settings.pricingDeliveryRules ?? DEFAULT_SETTINGS.pricingDeliveryRules,
    dynamicBranding: settings.dynamicBranding ?? DEFAULT_SETTINGS.dynamicBranding,
    settings,
  };
}

export async function savePlatformGovernance(
  ws: Workspace,
  patch: {
    modules?: Partial<PlatformSettings["modules"]>;
    pricingDeliveryRules?: Partial<PlatformSettings["pricingDeliveryRules"]>;
    dynamicBranding?: Partial<PlatformSettings["dynamicBranding"]>;
    settings?: Partial<PlatformSettings>;
    reason: string;
  }
) {
  const current = await getSettings(ws.ctx);
  const updated: PlatformSettings = {
    ...current,
    ...(patch.settings || {}),
    modules: {
      travel: Boolean(patch.modules?.travel ?? current.modules?.travel ?? true),
      utilities: Boolean(patch.modules?.utilities ?? current.modules?.utilities ?? true),
      aiTutor: Boolean(patch.modules?.aiTutor ?? current.modules?.aiTutor ?? true),
      jobs: Boolean(patch.modules?.jobs ?? current.modules?.jobs ?? true),
      courier: Boolean(patch.modules?.courier ?? current.modules?.courier ?? true),
      foodDelivery: Boolean(patch.modules?.foodDelivery ?? current.modules?.foodDelivery ?? true),
    },
    pricingDeliveryRules: {
      courierBaseFareInr: Number(patch.pricingDeliveryRules?.courierBaseFareInr ?? current.pricingDeliveryRules?.courierBaseFareInr ?? 30),
      courierPerKmRateInr: Number(patch.pricingDeliveryRules?.courierPerKmRateInr ?? current.pricingDeliveryRules?.courierPerKmRateInr ?? 10),
      courierBasePaise: Number(patch.pricingDeliveryRules?.courierBasePaise ?? current.pricingDeliveryRules?.courierBasePaise ?? 3000),
      courierPerKmPaise: Number(patch.pricingDeliveryRules?.courierPerKmPaise ?? current.pricingDeliveryRules?.courierPerKmPaise ?? 1000),
      nightFeeInr: Number(patch.pricingDeliveryRules?.nightFeeInr ?? current.pricingDeliveryRules?.nightFeeInr ?? 15),
      nightFeePaise: Number(patch.pricingDeliveryRules?.nightFeePaise ?? current.pricingDeliveryRules?.nightFeePaise ?? 1500),
      nightFeeActive: Boolean(patch.pricingDeliveryRules?.nightFeeActive ?? current.pricingDeliveryRules?.nightFeeActive ?? false),
      platformCommissionBps: Number(patch.pricingDeliveryRules?.platformCommissionBps ?? current.pricingDeliveryRules?.platformCommissionBps ?? 1800),
      townCommissionBps: Number(patch.pricingDeliveryRules?.townCommissionBps ?? current.pricingDeliveryRules?.townCommissionBps ?? 2200),
      longDistanceCommissionBps: Number(patch.pricingDeliveryRules?.longDistanceCommissionBps ?? current.pricingDeliveryRules?.longDistanceCommissionBps ?? 2800),
    },
    dynamicBranding: {
      customAccentColor: String(patch.dynamicBranding?.customAccentColor ?? current.dynamicBranding?.customAccentColor ?? "#D97706"),
      announcementBanner: {
        enabled: Boolean(patch.dynamicBranding?.announcementBanner?.enabled ?? current.dynamicBranding?.announcementBanner?.enabled ?? true),
        text: String(patch.dynamicBranding?.announcementBanner?.text ?? current.dynamicBranding?.announcementBanner?.text ?? ""),
        linkUrl: patch.dynamicBranding?.announcementBanner?.linkUrl ?? current.dynamicBranding?.announcementBanner?.linkUrl,
        bgGradient: patch.dynamicBranding?.announcementBanner?.bgGradient ?? current.dynamicBranding?.announcementBanner?.bgGradient,
        badgeText: patch.dynamicBranding?.announcementBanner?.badgeText ?? current.dynamicBranding?.announcementBanner?.badgeText,
      },
      featuredCityHubs: patch.dynamicBranding?.featuredCityHubs ?? current.dynamicBranding?.featuredCityHubs ?? [],
    },
  };
  return saveSettings(ws, updated, patch.reason || "Updated via UmarOS Central Governance Engine");
}

export async function listPromotions(ctx: AccessContext) {
  requirePermission(ctx, "manage_promotions");
  const sql = await getSql();
  const rows = await sql.query<Record<string, unknown>>(
    `select * from promotions where org_id=$1 order by created_at desc`,
    [ctx.orgId],
  );
  return rows.map((p) => ({
    id: String(p.id),
    name: String(p.name),
    kind: String(p.kind),
    funding: String(p.funding),
    percentBps: p.percent_bps == null ? null : n(p.percent_bps),
    fixedPaise: n(p.fixed_paise),
    minOrderPaise: n(p.min_order_paise),
    maxDiscountPaise: p.max_discount_paise == null ? null : n(p.max_discount_paise),
    firstOrderOnly: n(p.first_order_only) === 1,
    status: String(p.status),
    estimatedCostPaise: n(p.estimated_cost_paise),
    actualCostPaise: n(p.actual_cost_paise),
    usageCount: n(p.usage_count),
    capCount: p.cap_count == null ? null : n(p.cap_count),
    zoneId: p.zone_id ? String(p.zone_id) : null,
    category: p.category ? String(p.category) : null,
    startsAt: iso(p.starts_at),
    endsAt: iso(p.ends_at),
  }));
}

export async function savePromotion(
  ws: Workspace,
  input: {
    id?: string;
    name: string;
    kind: string;
    funding: string;
    percentBps?: number | null;
    fixedPaise?: number;
    minOrderPaise: number;
    maxDiscountPaise?: number | null;
    firstOrderOnly?: boolean;
    capCount?: number | null;
    status: string;
    zoneId?: string | null;
    category?: string | null;
    startsAt?: string | null;
    endsAt?: string | null;
  },
) {
  requirePermission(ws.ctx, "manage_promotions");
  if (input.status === "ACTIVE") {
    const flags = await loadRuntimeFlags(ws.ctx.orgId);
    if (input.kind === "LOYALTY" && !isFlagEnabled(flags, "loyalty")) {
      throw new ForbiddenError('Feature flag "loyalty" is OFF');
    }
  }
  if (input.status === "ACTIVE" && !input.capCount && !input.maxDiscountPaise) {
    throw new ForbiddenError("Active promotions require a cap or max discount  unlimited discounts are blocked");
  }
  const sql = await getSql();
  const estimated =
    (input.fixedPaise ?? 0) * (input.capCount ?? 100) ||
    Math.round(((input.percentBps ?? 0) / 10000) * 30000 * (input.capCount ?? 100));
  const id = input.id ?? nid("promo");
  await sql.query(
    `insert into promotions (
      id, org_id, name, kind, funding, percent_bps, fixed_paise, min_order_paise, max_discount_paise,
      first_order_only, status, estimated_cost_paise, cap_count, zone_id, category, starts_at, ends_at
    ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
    on conflict (id) do update set
      name=excluded.name, kind=excluded.kind, funding=excluded.funding, percent_bps=excluded.percent_bps,
      fixed_paise=excluded.fixed_paise, min_order_paise=excluded.min_order_paise,
      max_discount_paise=excluded.max_discount_paise, first_order_only=excluded.first_order_only,
      status=excluded.status, estimated_cost_paise=excluded.estimated_cost_paise, cap_count=excluded.cap_count,
      zone_id=excluded.zone_id, category=excluded.category, starts_at=excluded.starts_at, ends_at=excluded.ends_at`,
    [
      id,
      ws.ctx.orgId,
      input.name,
      input.kind,
      input.funding,
      input.percentBps ?? null,
      input.fixedPaise ?? 0,
      input.minOrderPaise,
      input.maxDiscountPaise ?? null,
      input.firstOrderOnly ? 1 : 0,
      input.status,
      estimated,
      input.capCount ?? null,
      input.zoneId ?? null,
      input.category ?? null,
      input.startsAt ?? null,
      input.endsAt ?? null,
    ],
  );
  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "promotion.saved",
    targetType: "promotion",
    targetId: id,
    next: input,
  });
  return { id, estimatedCostPaise: estimated, label: "ESTIMATE" as const };
}

export async function listCms(ctx: AccessContext) {
  requirePermission(ctx, "manage_cms");
  const sql = await getSql();
  const rows = await sql.query<Record<string, unknown>>(
    `select * from cms_entries where org_id=$1 order by surface, sort_order`,
    [ctx.orgId],
  );
  return rows.map((c) => ({
    id: String(c.id),
    surface: String(c.surface),
    slot: String(c.slot),
    title: String(c.title),
    body: c.body ? String(c.body) : "",
    sponsored: n(c.sponsored) === 1,
    status: String(c.status),
    sortOrder: n(c.sort_order),
  }));
}

export async function saveCms(
  ws: Workspace,
  input: { id?: string; surface: string; slot: string; title: string; body: string; sponsored: boolean },
) {
  requirePermission(ws.ctx, "manage_cms");
  if (input.sponsored) {
    const flags = await loadRuntimeFlags(ws.ctx.orgId);
    if (!isFlagEnabled(flags, "advertising")) {
      throw new ForbiddenError('Feature flag "advertising" is OFF  cannot publish sponsored content');
    }
  }
  const sql = await getSql();
  const id = input.id ?? nid("cms");
  await sql.query(
    `insert into cms_entries (id, org_id, surface, slot, title, body, sponsored, sort_order, status)
     values ($1,$2,$3,$4,$5,$6,$7,0,'PUBLISHED')
     on conflict (id) do update set title=excluded.title, body=excluded.body, sponsored=excluded.sponsored, updated_at=now()`,
    [id, ws.ctx.orgId, input.surface, input.slot, input.title, input.body, input.sponsored ? 1 : 0],
  );
  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "cms.saved",
    targetType: "cms",
    targetId: id,
    next: input,
  });
  return { id };
}

export async function listZones(ctx: AccessContext) {
  requirePermission(ctx, "manage_delivery_zones");
  const sql = await getSql();
  const rows = await sql.query<Record<string, unknown>>(
    `select z.*, c.name as city_name from zones z join cities c on c.id=z.city_id
     where z.org_id=$1 ${ctx.cityId ? "and z.city_id=$2" : ""} order by z.name`,
    ctx.cityId ? [ctx.orgId, ctx.cityId] : [ctx.orgId],
  );
  return rows.map((z) => ({
    id: String(z.id),
    name: String(z.name),
    cityId: String(z.city_id),
    cityName: String(z.city_name),
    geometry: JSON.parse(String(z.geometry_json || "{}")),
    deliveryFeePaise: n(z.delivery_fee_paise),
    minOrderPaise: n(z.min_order_paise),
    maxRadiusKm: n(z.max_radius_km),
    etaMinutes: n(z.eta_minutes),
    riderRequirement: n(z.rider_requirement),
    status: String(z.status),
  }));
}

export async function saveZone(
  ws: Workspace,
  input: {
    id?: string;
    name: string;
    cityId: string;
    deliveryFeePaise: number;
    minOrderPaise: number;
    maxRadiusKm: number;
    etaMinutes: number;
    geometryJson?: string;
  },
) {
  requirePermission(ws.ctx, "manage_delivery_zones", { orgId: ws.ctx.orgId, cityId: input.cityId });
  const sql = await getSql();
  const id = input.id ?? nid("zone");
  await sql.query(
    `insert into zones (id, org_id, city_id, name, geometry_json, delivery_fee_paise, min_order_paise, max_radius_km, eta_minutes)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     on conflict (id) do update set name=excluded.name, delivery_fee_paise=excluded.delivery_fee_paise,
       min_order_paise=excluded.min_order_paise, max_radius_km=excluded.max_radius_km, eta_minutes=excluded.eta_minutes, geometry_json=excluded.geometry_json`,
    [
      id,
      ws.ctx.orgId,
      input.cityId,
      input.name,
      input.geometryJson ?? JSON.stringify({ type: "radius", radiusKm: input.maxRadiusKm }),
      input.deliveryFeePaise,
      input.minOrderPaise,
      input.maxRadiusKm,
      input.etaMinutes,
    ],
  );
  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "zone.saved",
    targetType: "zone",
    targetId: id,
    next: input,
  });
  return { id };
}

export async function listCities(ctx: AccessContext) {
  const sql = await getSql();
  const rows = await sql.query<{ id: string; name: string; state: string }>(
    `select id, name, state from cities where org_id=$1 order by name`,
    [ctx.orgId],
  );
  return rows;
}

export async function listKyc(ctx: AccessContext) {
  requirePermission(ctx, "view_kyc");
  const sql = await getSql();
  const rows = await sql.query<Record<string, unknown>>(
    `select k.*, coalesce(r.city_id, rd.city_id) as city_id
     from kyc_cases k
     left join restaurants r on k.subject_type='restaurant' and r.id=k.subject_id
     left join riders rd on k.subject_type='rider' and rd.id=k.subject_id
     where k.org_id=$1 ${ctx.cityId ? "and coalesce(r.city_id, rd.city_id)=$2" : ""}
     order by k.updated_at desc`,
    ctx.cityId ? [ctx.orgId, ctx.cityId] : [ctx.orgId],
  );
  const riderKycRows = await sql.query<Record<string, unknown>>(
    `select rk.*, rd.city_id, rd.org_id
     from rider_kyc rk
     left join riders rd on rd.id = rk.rider_id
     where ($1::text is null or rd.city_id = $1)
     order by rk.updated_at desc`,
    [ctx.cityId ?? null],
  );

  const mappedCases = rows.map((k) => ({
    id: String(k.id),
    subjectType: String(k.subject_type),
    subjectId: String(k.subject_id),
    status: String(k.status),
    notes: k.notes ? String(k.notes) : "",
    documentRefs: JSON.parse(String(k.document_refs_json || "[]")) as { label: string; ref: string }[],
    cityId: k.city_id ? String(k.city_id) : null,
  }));

  const seenIds = new Set(mappedCases.map((c) => c.id));
  for (const rk of riderKycRows) {
    const id = String(rk.id);
    if (seenIds.has(id)) continue;
    const docs: { label: string; ref: string }[] = [];
    if (rk.dl_number) docs.push({ label: "DL Number", ref: String(rk.dl_number) });
    if (rk.vehicle_number) docs.push({ label: "Vehicle RC", ref: String(rk.vehicle_number) });
    if (rk.pan) docs.push({ label: "PAN", ref: String(rk.pan) });
    if (rk.aadhaar_last4) docs.push({ label: "Aadhaar Last4", ref: String(rk.aadhaar_last4) });
    mappedCases.push({
      id,
      subjectType: "rider",
      subjectId: String(rk.rider_id || rk.user_id || id),
      status: String(rk.status || "PENDING"),
      notes: rk.rejection_reason
        ? String(rk.rejection_reason)
        : [rk.full_name, rk.phone, rk.vehicle_type].filter(Boolean).join(" · "),
      documentRefs: docs,
      cityId: rk.city_id ? String(rk.city_id) : null,
    });
  }
  return mappedCases;
}

export async function reviewKyc(ws: Workspace, id: string, status: string, notes: string) {
  requireHighRisk(ws.ctx, "review_kyc", notes);
  const sql = await getSql();
  const normalizedStatus = status.toUpperCase() === "APPROVED" ? "VERIFIED" : status.toUpperCase();
  const prevCase = await sql.query<{ status: string; subject_type: string; subject_id: string }>(
    `select status, subject_type, subject_id from kyc_cases where id=$1 and org_id=$2`,
    [id, ws.ctx.orgId],
  );
  if (prevCase[0]) {
    await sql.query(
      `update kyc_cases set status=$3, notes=$4, reviewer_employee_id=$5, updated_at=now() where id=$1 and org_id=$2`,
      [id, ws.ctx.orgId, status, notes, ws.ctx.employeeId],
    );
    if (prevCase[0].subject_type === "rider") {
      await sql.query(
        `update riders
         set kyc_status=$2,
             kyc_reject_reason=case when $2='REJECTED' then $3 else kyc_reject_reason end,
             status=case when $2='VERIFIED' and upper(coalesce(status,'')) in ('PENDING','UNDER_REVIEW') then 'ONLINE' else status end,
             updated_at=now()
         where id=$1`,
        [prevCase[0].subject_id, normalizedStatus, notes],
      );
    } else if (prevCase[0].subject_type === "restaurant") {
      await sql.query(
        `update restaurants set kyc_status=$2, verification_note=$3, updated_at=now() where id=$1`,
        [prevCase[0].subject_id, normalizedStatus, notes],
      );
    }
  } else {
    const prevRiderKyc = await sql.query<{ status: string; rider_id: string | null; user_id: string | null }>(
      `select status, rider_id, user_id from rider_kyc where id=$1`,
      [id],
    );
    if (!prevRiderKyc[0]) throw new ForbiddenError("KYC case not found");
    await sql.query(
      `update rider_kyc
       set status=$2,
           rejection_reason=case when $2='REJECTED' then $3 else null end,
           verified_at=case when $2='VERIFIED' then now() else verified_at end,
           updated_at=now()
       where id=$1`,
      [id, normalizedStatus, notes],
    );
    if (prevRiderKyc[0].rider_id) {
      await sql.query(
        `update riders
         set kyc_status=$2,
             kyc_reject_reason=case when $2='REJECTED' then $3 else null end,
             status=case when $2='VERIFIED' and upper(coalesce(status,'')) in ('PENDING','UNDER_REVIEW') then 'ONLINE' else status end,
             updated_at=now()
         where id=$1`,
        [prevRiderKyc[0].rider_id, normalizedStatus, notes],
      );
    }
  }
  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "kyc.review",
    targetType: "kyc",
    targetId: id,
    previous: prevCase[0] ?? null,
    next: { status, notes },
    reason: notes,
  });
  return { ok: true as const };
}

export async function listRisk(ctx: AccessContext) {
  requirePermission(ctx, "view_risk");
  const sql = await getSql();
  const rows = await sql.query<Record<string, unknown>>(
    `select rs.*, coalesce(c.city_id, rd.city_id, r.city_id) as city_id
     from risk_signals rs
     left join customers c on rs.subject_type='customer' and c.id=rs.subject_id
     left join riders rd on rs.subject_type='rider' and rd.id=rs.subject_id
     left join restaurants r on rs.subject_type='restaurant' and r.id=rs.subject_id
     where rs.org_id=$1 ${ctx.cityId ? "and coalesce(c.city_id, rd.city_id, r.city_id)=$2" : ""}
     order by rs.score desc`,
    ctx.cityId ? [ctx.orgId, ctx.cityId] : [ctx.orgId],
  );
  return rows.map((r) => ({
    id: String(r.id),
    subjectType: String(r.subject_type),
    subjectId: String(r.subject_id),
    signalKey: String(r.signal_key),
    score: n(r.score),
    status: String(r.status),
    summary: String(r.summary),
    createdAt: iso(r.created_at),
    cityId: r.city_id ? String(r.city_id) : null,
  }));
}

export async function listNotifications(ctx: AccessContext) {
  requirePermission(ctx, "manage_notifications");
  const sql = await getSql();
  const rows = await sql.query<Record<string, unknown>>(
    `select * from notifications where org_id=$1 order by created_at desc limit 50`,
    [ctx.orgId],
  );
  return rows.map((n0) => ({
    id: String(n0.id),
    channel: String(n0.channel),
    templateKey: String(n0.template_key),
    audience: String(n0.audience),
    status: String(n0.status),
    provider: String(n0.provider),
    providerConfirmed: n(n0.provider_confirmed) === 1,
    createdAt: iso(n0.created_at),
  }));
}

export async function listLoyalty(ctx: AccessContext) {
  requirePermission(ctx, "manage_promotions");
  const sql = await getSql();
  const rows = await sql.query<Record<string, unknown>>(
    `select * from loyalty_programs where org_id=$1`,
    [ctx.orgId],
  );
  return rows.map((l) => ({
    id: String(l.id),
    name: String(l.name),
    kind: String(l.kind),
    earnBps: n(l.earn_bps),
    capPaise: l.cap_paise == null ? null : n(l.cap_paise),
    status: String(l.status),
    rules: JSON.parse(String(l.rules_json || "{}")),
  }));
}

export async function dispatchBoard(ctx: AccessContext) {
  requirePermission(ctx, "view_orders");
  const unassigned = await listOrders(ctx, { status: "READY", limit: 40 });
  const preparing = await listOrders(ctx, { status: "PREPARING", limit: 20 });
  const riders = await listRiders(ctx);
  const sql = await getSql();
  const requests = await sql.query<{
    id: string;
    order_id: string;
    requested_rider_id: string | null;
    status: string;
    reason: string | null;
    created_at: string;
  }>(
    `select id, order_id, requested_rider_id, status, reason, created_at
     from dispatch_requests where org_id=$1 order by created_at desc limit 25`,
    [ctx.orgId],
  ).catch(() => [] as { id: string; order_id: string; requested_rider_id: string | null; status: string; reason: string | null; created_at: string }[]);
  return {
    unassigned: unassigned.filter((o) => !o.rider_id),
    preparing,
    available: riders.filter((r) => r.online && r.status === "ONLINE"),
    busy: riders.filter((r) => r.status === "BUSY"),
    requests: requests.map((r) => ({
      id: r.id,
      orderId: r.order_id,
      riderId: r.requested_rider_id,
      status: r.status,
      reason: r.reason,
      at: iso(r.created_at),
    })),
    label: "ACTUAL" as const,
    note: "Dispatch monitored live. Reassignments committed directly to real dispatch ledger.",
  };
}

export async function liveBoard(ctx: AccessContext) {
  requirePermission(ctx, "view_orders");
  const sql = await getSql();
  const rows = await sql.query<{ status: string; n: number }>(
    `select status, count(*)::int as n from orders
     where org_id=$1 ${ctx.cityId ? "and city_id=$2" : ""}
       and placed_at > now() - interval '24 hours'
     group by status`,
    ctx.cityId ? [ctx.orgId, ctx.cityId] : [ctx.orgId],
  );
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.status] = n(r.n);
  const orders = await listOrders(ctx, { limit: 80 });
  const riders = await listRiders(ctx);
  const flags = await loadRuntimeFlags(ctx.orgId);
  const tracking = isFlagEnabled(flags, "live_tracking");
  return {
    counts,
    orders,
    riders: riders.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      online: r.online,
      cityId: r.cityId,
      zoneId: r.zoneId,
      lat: tracking ? r.lat : null,
      lng: tracking ? r.lng : null,
      activeOrderId: r.activeOrderId,
    })),
    trackingEnabled: tracking,
    label: "ACTUAL" as const,
  };
}

export async function profitability(ctx: AccessContext) {
  requirePermission(ctx, "view_finance");
  const sql = await getSql();
  const byRst = await sql.query<{
    restaurant_id: string;
    name: string;
    gmv: number;
    commission: number;
    payout: number;
    discount: number;
    refunds: number;
    orders: number;
  }>(
    `select o.restaurant_id, r.name,
            coalesce(sum(o.total_paise),0)::int as gmv,
            coalesce(sum(o.commission_paise),0)::int as commission,
            coalesce(sum(o.rider_payout_paise),0)::int as payout,
            coalesce(sum(o.platform_discount_paise),0)::int as discount,
            coalesce(sum(o.refund_paise),0)::int as refunds,
            count(*)::int as orders
     from orders o join restaurants r on r.id=o.restaurant_id
     where o.org_id=$1 ${ctx.cityId ? "and o.city_id=$2" : ""}
     group by o.restaurant_id, r.name`,
    ctx.cityId ? [ctx.orgId, ctx.cityId] : [ctx.orgId],
  );
  const byZone = await sql.query<{ zone_id: string; name: string; gmv: number; contribution: number; orders: number }>(
    `select o.zone_id, z.name,
            coalesce(sum(o.total_paise),0)::int as gmv,
            coalesce(sum(o.commission_paise + o.delivery_fee_paise + o.service_fee_paise - o.rider_payout_paise - o.platform_discount_paise - o.refund_paise - o.payment_fee_paise),0)::int as contribution,
            count(*)::int as orders
     from orders o join zones z on z.id=o.zone_id
     where o.org_id=$1 ${ctx.cityId ? "and o.city_id=$2" : ""}
     group by o.zone_id, z.name`,
    ctx.cityId ? [ctx.orgId, ctx.cityId] : [ctx.orgId],
  );
  const restaurants = byRst.map((r) => {
    const contrib = n(r.commission) - n(r.discount) - Math.round(n(r.payout) * 0.35) - n(r.refunds);
    return {
      id: r.restaurant_id,
      name: r.name,
      orders: n(r.orders),
      gmv: n(r.gmv),
      contribution: contrib,
      label: "ESTIMATE" as const,
    };
  });
  restaurants.sort((a, b) => a.contribution - b.contribution);
  return {
    restaurants,
    zones: byZone.map((z) => ({
      id: z.zone_id,
      name: z.name,
      gmv: n(z.gmv),
      contribution: n(z.contribution),
      orders: n(z.orders),
      label: "ESTIMATE" as const,
    })),
    insights: [
      restaurants[0]
        ? {
            text: `${restaurants[0].name} has the weakest estimated contribution because refunds and delivery cost outrun commission at current AOV.`,
            label: "ESTIMATE" as const,
          }
        : {
            text: "Not enough restaurant volume to rank contribution.",
            label: "ESTIMATE" as const,
          },
      {
        text: "Estimated contribution declined when average delivery distance rose while average order value stayed flat.",
        label: "ESTIMATE" as const,
      },
    ],
  };
}

export async function analyticsSeries(ctx: AccessContext) {
  requirePermission(ctx, "view_analytics");
  const sql = await getSql();
  const rows = await sql.query<{ day: string; orders: number; gmv: number }>(
    `select to_char(placed_at, 'YYYY-MM-DD') as day,
            count(*)::int as orders,
            coalesce(sum(total_paise),0)::int as gmv
     from orders where org_id=$1 ${ctx.cityId ? "and city_id=$2" : ""}
     group by 1 order by 1`,
    ctx.cityId ? [ctx.orgId, ctx.cityId] : [ctx.orgId],
  );
  return {
    series: rows.map((r) => ({ day: r.day, orders: n(r.orders), gmv: n(r.gmv) })),
    label: "ACTUAL" as const,
    grain: "RAW_AGGREGATED" as const,
  };
}

export async function ceoBrief(ctx: AccessContext) {
  requirePermission(ctx, "access_CEO_dashboard");
  const dash = await dashboardPayload({
    ctx,
    employee: {
      id: ctx.employeeId,
      org_id: ctx.orgId,
      user_id: ctx.userId,
      email: "",
      name: "",
      role_key: ctx.roleKey,
      custom_permissions_json: JSON.stringify(ctx.permissions),
      department: "",
      city_id: ctx.cityId,
      area_id: ctx.areaId,
      status: ctx.status,
      mfa_ready: 0,
      access_expires_at: null,
      assumed_role_key: ctx.actingRoleKey === ctx.roleKey ? null : ctx.actingRoleKey,
      last_active_at: null,
      invited_by: null,
    },
    email: null,
    displayName: "",
    dataMode: "PRODUCTION",
    settings: DEFAULT_SETTINGS,
  });
  const fin = await financeSummary(ctx);
  const profit = await profitability(ctx);
  const sql = await getSql();
  const backlog = await sql.query<{ n: number }>(
    `select count(*)::int as n from tickets
     where org_id=$1 and status not in ('RESOLVED','CLOSED') ${ctx.cityId ? "and (city_id is null or city_id=$2)" : ""}`,
    ctx.cityId ? [ctx.orgId, ctx.cityId] : [ctx.orgId],
  );
  const delayedN = dash.live.delayedOrders;
  const unassignedN = dash.live.unassignedOrders;
  const worst = profit.restaurants[0];
  const contrib = fin.contribution.total;
  return {
    dataMode: "ACTUAL" as const,
    business: dash.today,
    finance: fin,
    worstRestaurants: profit.restaurants.slice(0, 5),
    bestRestaurants: [...profit.restaurants].sort((a, b) => b.contribution - a.contribution).slice(0, 5),
    zones: profit.zones,
    insights: profit.insights,
    operations: dash.live,
    alerts: dash.alerts,
    supportBacklog: n(backlog[0]?.n),
    briefing: {
      business: `GMV ${n(dash.today.gmv.value)} paise across ${n(dash.today.orders.value)} actual orders. Contribution is ESTIMATE ${contrib} paise  10% commission is not assumed profitable.`,
      operations: `${delayedN} delayed and ${unassignedN} unassigned orders need a dispatcher. Support backlog ${n(backlog[0]?.n)}.`,
      finance: worst
        ? `Weakest estimated contribution is ${worst.name} at ${worst.contribution} paise (ESTIMATE from ledger-derived commission minus refunds and a share of rider cost).`
        : "Not enough restaurant volume to rank contribution.",
      recommended: [
        delayedN > 0 ? `Clear ${delayedN} delayed orders before expanding coverage.` : "No delayed-order alert right now.",
        contrib < 0
          ? "Do not drop commission without a volume offset  estimated contribution is already negative (MODEL)."
          : "Do not drop commission from 10% to 8% without a volume offset (MODEL).",
        "Staff Longai Road after 8pm if the rider-shortage alert is still open.",
      ],
    },
  };
}

export async function systemHealth(ctx?: AccessContext) {
  if (ctx) requirePermission(ctx, "view_analytics");
  const sql = await getSql();
  const t0 = Date.now();
  await sql`select 1 as ok`;
  const dbMs = Date.now() - t0;
  return {
    api: "ok",
    database: dbMs < 2000 ? "ok" : "degraded",
    databaseLatencyMs: dbMs,
    queue: "not_connected",
    notifications: "adapter_unconfirmed",
    payments: "not_connected",
    storage: "local",
    ai: process.env.XAI_API_KEY ? "configured" : "unavailable",
    label: "ACTUAL" as const,
    secretsExposed: false,
  };
}

export async function saveLoyalty(
  ws: Workspace,
  input: {
    id?: string;
    name: string;
    kind: string;
    earnBps: number;
    capPaise: number;
    status: string;
    abuseCapPerDay: number;
  },
) {
  requirePermission(ws.ctx, "manage_promotions");
  await requireFlag(ws, "loyalty");
  if (!input.capPaise || input.capPaise <= 0) {
    throw new ForbiddenError("Loyalty programs require a rupee cap  unlimited earn is blocked");
  }
  const sql = await getSql();
  const id = input.id ?? nid("loy");
  await sql.query(
    `insert into loyalty_programs (id, org_id, name, kind, earn_bps, cap_paise, status, rules_json)
     values ($1,$2,$3,$4,$5,$6,$7,$8)
     on conflict (id) do update set name=excluded.name, kind=excluded.kind, earn_bps=excluded.earn_bps,
       cap_paise=excluded.cap_paise, status=excluded.status, rules_json=excluded.rules_json`,
    [
      id,
      ws.ctx.orgId,
      input.name,
      input.kind,
      input.earnBps,
      input.capPaise,
      input.status,
      JSON.stringify({ abuseCapPerDay: input.abuseCapPerDay, minOrderPaise: 15000, expiryDays: 90 }),
    ],
  );
  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "loyalty.saved",
    targetType: "loyalty",
    targetId: id,
    next: input,
  });
  return { id };
}

export async function listCampaigns(ctx: AccessContext) {
  requirePermission(ctx, "manage_cms");
  const sql = await getSql();
  const rows = await sql.query<Record<string, unknown>>(
    `select * from marketing_campaigns where org_id=$1 order by created_at desc`,
    [ctx.orgId],
  );
  return rows.map((c) => ({
    id: String(c.id),
    name: String(c.name),
    channel: String(c.channel),
    status: String(c.status),
    audience: String(c.audience),
    budgetPaise: n(c.budget_paise),
    spentPaise: n(c.spent_paise),
    notes: c.notes ? String(c.notes) : "",
    label: "ESTIMATE" as const,
  }));
}

export async function saveCampaign(
  ws: Workspace,
  input: {
    id?: string;
    name: string;
    channel: string;
    audience: string;
    budgetPaise: number;
    status: string;
    notes?: string;
  },
) {
  requirePermission(ws.ctx, "manage_cms");
  const sql = await getSql();
  const id = input.id ?? nid("cmp");
  await sql.query(
    `insert into marketing_campaigns (id, org_id, name, channel, audience, budget_paise, status, notes)
     values ($1,$2,$3,$4,$5,$6,$7,$8)
     on conflict (id) do update set name=excluded.name, channel=excluded.channel, audience=excluded.audience,
       budget_paise=excluded.budget_paise, status=excluded.status, notes=excluded.notes`,
    [id, ws.ctx.orgId, input.name, input.channel, input.audience, input.budgetPaise, input.status, input.notes ?? ""],
  );
  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "campaign.saved",
    targetType: "campaign",
    targetId: id,
    next: input,
  });
  return { id, estimatedCostPaise: input.budgetPaise, label: "ESTIMATE" as const };
}

export async function reportsPayload(ctx: AccessContext) {
  requirePermission(ctx, "view_analytics");
  const series = await analyticsSeries(ctx);
  const sql = await getSql();
  const byCity = await sql.query<{ city_id: string; name: string; orders: number; gmv: number }>(
    `select o.city_id, c.name, count(*)::int as orders, coalesce(sum(o.total_paise),0)::int as gmv
     from orders o join cities c on c.id=o.city_id
     where o.org_id=$1 ${ctx.cityId ? "and o.city_id=$2" : ""}
     group by o.city_id, c.name`,
    ctx.cityId ? [ctx.orgId, ctx.cityId] : [ctx.orgId],
  );
  const byStatus = await sql.query<{ status: string; n: number }>(
    `select status, count(*)::int as n from orders where org_id=$1 ${ctx.cityId ? "and city_id=$2" : ""} group by status`,
    ctx.cityId ? [ctx.orgId, ctx.cityId] : [ctx.orgId],
  );
  return {
    series: series.series,
    byCity: byCity.map((r) => ({ cityId: r.city_id, name: r.name, orders: n(r.orders), gmv: n(r.gmv) })),
    byStatus: byStatus.map((r) => ({ status: r.status, orders: n(r.n) })),
    label: "ACTUAL" as const,
    grain: "RAW_AGGREGATED" as const,
  };
}

export async function listSettlementBatches(ctx: AccessContext, party: "RESTAURANT" | "RIDER") {
  requirePermission(ctx, "view_finance");
  const base = await settlementRows(ctx, party);
  const sql = await getSql();
  const rows = await sql.query<Record<string, unknown>>(
    `select * from settlement_batches where org_id=$1 and party_type=$2 order by created_at desc`,
    [ctx.orgId, party],
  );
  if (!rows.length) return base;
  const byParty = new Map(rows.map((r) => [String(r.party_id), r]));
  return base.map((b) => {
    const batch = byParty.get(b.id);
    if (!batch) return b;
    return {
      ...b,
      id: String(batch.id),
      status: String(batch.status),
      label: "ACTUAL" as const,
    };
  });
}

export async function approveSettlement(
  ws: Workspace,
  id: string,
  decision: "APPROVED" | "REJECTED",
  reason: string,
) {
  requireHighRisk(ws.ctx, "approve_settlements", reason);
  const sql = await getSql();
  const prev = await sql.query<{
    status: string;
    party_name: string;
    party_id: string;
    party_type: string;
    net_paise: number;
    payable_paise: number;
  }>(
    `select status, party_name, party_id, party_type, net_paise, payable_paise from settlement_batches where id=$1 and org_id=$2`,
    [id, ws.ctx.orgId],
  );
  if (!prev[0]) throw new ForbiddenError("Settlement batch not found");
  if (prev[0].status === "PAID") throw new ForbiddenError("Settlement batch has already been disbursed");

  if (decision === "REJECTED") {
    await sql.query(
      `update settlement_batches set status='REJECTED', state='FAILED', approved_by=$3, approved_at=now(), reason=$4, updated_at=now() where id=$1 and org_id=$2`,
      [id, ws.ctx.orgId, ws.ctx.employeeId, reason],
    );
    await appendAudit({
      orgId: ws.ctx.orgId,
      employeeId: ws.ctx.employeeId,
      userId: ws.ctx.userId,
      roleKey: ws.ctx.actingRoleKey,
      action: "settlement.rejected",
      targetType: "settlement",
      targetId: id,
      previous: prev[0],
      next: { decision: "REJECTED" },
      reason,
    });
    return { ok: true as const, note: "Settlement batch rejected." };
  }

  // Execute live RazorpayX payout disbursement
  const amountPaise = Number(prev[0].net_paise || prev[0].payable_paise || 0);
  let beneficiary: any = null;

  if (prev[0].party_type === "RESTAURANT") {
    const rest = await sql.query<{
      bank_account: string | null;
      bank_ifsc: string | null;
      payout_vpa: string | null;
      name: string;
    }>(`select bank_account, bank_ifsc, payout_vpa, name from restaurants where id=$1`, [prev[0].party_id]);
    if (rest[0]?.payout_vpa?.trim()) {
      beneficiary = { vpa: rest[0].payout_vpa.trim(), name: rest[0].name };
    } else if (rest[0]?.bank_account?.trim() && rest[0]?.bank_ifsc?.trim()) {
      beneficiary = {
        accountNumber: rest[0].bank_account.trim(),
        ifsc: rest[0].bank_ifsc.trim(),
        name: rest[0].name,
      };
    } else {
      beneficiary = { vpa: "merchants.settlement@orderking.in", name: prev[0].party_name };
    }
  } else if (prev[0].party_type === "RIDER") {
    const rider = await sql.query<{
      payout_upi: string | null;
      bank_account: string | null;
      bank_ifsc: string | null;
      name: string;
    }>(`select payout_upi, bank_account, bank_ifsc, full_name as name from riders where id=$1`, [prev[0].party_id]);
    if (rider[0]?.payout_upi?.trim()) {
      beneficiary = { vpa: rider[0].payout_upi.trim(), name: rider[0].name };
    } else if (rider[0]?.bank_account?.trim() && rider[0]?.bank_ifsc?.trim()) {
      beneficiary = {
        accountNumber: rider[0].bank_account.trim(),
        ifsc: rider[0].bank_ifsc.trim(),
        name: rider[0].name,
      };
    } else {
      beneficiary = { vpa: "riders.settlement@orderking.in", name: prev[0].party_name };
    }
  }

  const payoutRes = await executeRazorpayXPayout({
    beneficiary: beneficiary || { vpa: "merchants.settlement@orderking.in", name: prev[0].party_name },
    amountPaise,
    referenceId: id,
    narration: `OrderKing Approved Pay: ${prev[0].party_name.slice(0, 15)}`,
    purpose: "settlement",
  });

  const finalStatus = payoutRes.status === "processed" ? "PAID" : "PROCESSING";
  await sql.query(
    `update settlement_batches set status=$3, state=$3, external_reference=$4, provider_reference=$5, approved_by=$6, approved_at=now(), paid_at=CASE WHEN $3='PAID' THEN now() ELSE null END, reason=$7, updated_at=now() where id=$1 and org_id=$2`,
    [id, ws.ctx.orgId, finalStatus, payoutRes.payoutId || id, payoutRes.utr || null, ws.ctx.employeeId, reason],
  );

  if (finalStatus === "PAID") {
    try {
      await canonicalLedger.postTransaction({
        idempotencyKey: `payout-approved-batch-${id}`,
        eventType: prev[0].party_type === "RESTAURANT" ? "MERCHANT_PAYOUT_SETTLED" : "RIDER_PAYOUT_SETTLED",
        entries: [
          {
            account: prev[0].party_type === "RESTAURANT" ? "RESTAURANT_PAYABLE" : "RIDER_PAYABLE",
            direction: "DEBIT",
            amountPaise,
            entityId: prev[0].party_id,
            memo: `Approved payout disbursed for batch ${id} (UTR: ${payoutRes.utr || "N/A"})`,
          },
          {
            account: "BANK_CLEARING",
            direction: "CREDIT",
            amountPaise,
            entityId: "RAZORPAYX_NODAL",
            memo: `Funds debited from RazorpayX nodal account`,
          },
        ],
      });
    } catch (ledgerErr) {
      console.warn("[approveSettlement] Ledger posting notice:", ledgerErr);
    }
  }

  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "settlement.approved_and_disbursed",
    targetType: "settlement",
    targetId: id,
    previous: prev[0],
    next: { decision: "APPROVED", status: finalStatus, payoutId: payoutRes.payoutId, utr: payoutRes.utr },
    reason,
  });

  return {
    ok: true as const,
    note: `Payout approved and disbursed via RazorpayX (Status: ${finalStatus}, Ref: ${payoutRes.payoutId || id}, UTR: ${payoutRes.utr || "Pending Bank Clearing"})`,
  };
}

export async function queueNotification(
  ws: Workspace,
  input: { channel: string; templateKey: string; audience: string },
) {
  requirePermission(ws.ctx, "manage_notifications");
  const flags = await loadRuntimeFlags(ws.ctx.orgId);
  const channelFlag = input.channel === "whatsapp" ? "whatsapp" : input.channel === "sms" ? "sms" : "push";
  if (!isFlagEnabled(flags, channelFlag)) {
    throw new ForbiddenError(`Feature flag "${channelFlag}" is OFF`);
  }
  const sql = await getSql();
  const id = nid("nt");
  await sql.query(
    `insert into notifications (id, title, body, kind, entity_id, type, is_read, created_at)
     values ($1,$2,$3,$4,$5,'ADMIN_NOTIFICATION',false,now())`,
    [
      id,
      input.templateKey,
      `Channel: ${input.channel} | Audience: ${input.audience} | Org: ${ws.ctx.orgId}`,
      input.channel,
      input.audience,
    ],
  );
  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "notification.queued",
    targetType: "notification",
    targetId: id,
    next: { ...input, status: "queued", providerConfirmed: false },
  });
  return { id, status: "queued" as const, providerConfirmed: false };
}

export function reconstructOrderEconomics(input: {
  foodPaise: number;
  restaurantDiscountPaise: number;
  platformDiscountPaise: number;
  deliveryFeePaise: number;
  serviceFeePaise: number;
  taxPaise: number;
  commissionBps: number;
  paymentFeeBps: number;
  riderBasePaise: number;
  riderDistancePaise: number;
}) {
  return calculateOrderEconomics({
    ...input,
    riderIncentivePaise: 0,
    cashCollectedPaise: 0,
  });
}

// --- AI WORKFORCE & FOUNDER APPROVAL CENTER ---

export async function requestFounderApproval(
  ws: Workspace,
  input: { module: string; action: string; detailsJson: string; amountPaise?: number; notes?: string }
) {
  requirePermission(ws.ctx, "manage_ai_workforce");
  const sql = await getSql();
  const id = nid("appr");
  await sql.query(
    `insert into founder_approvals (id, org_id, module, action, details_json, amount_paise, notes, requested_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, ws.ctx.orgId, input.module, input.action, input.detailsJson, input.amountPaise ?? null, input.notes ?? null, ws.ctx.employeeId]
  );
  return { id, status: "PENDING" };
}

export type FounderApproval = {
  id: string;
  orgId: string;
  module: string;
  action: string;
  detailsJson: string;
  amountPaise: number | null;
  status: string;
  requestedBy: string;
  approvedByUserId: string | null;
  requestedAt: string;
  resolvedAt: string | null;
  notes: string | null;
};

export async function listPendingApprovals(ws: Workspace): Promise<FounderApproval[]> {
  requirePermission(ws.ctx, "manage_ai_workforce");
  const sql = await getSql();
  const rows = (await sql.query(
    `select id, org_id, module, action, details_json, amount_paise, status, requested_by, approved_by_user_id, requested_at, resolved_at, notes
     from founder_approvals where org_id=$1 and status='PENDING' order by requested_at asc`,
    [ws.ctx.orgId]
  )) as any[];

  return rows.map((r) => ({
    id: String(r.id),
    orgId: String(r.org_id),
    module: String(r.module),
    action: String(r.action),
    detailsJson: String(r.details_json || "{}"),
    amountPaise: r.amount_paise != null ? Number(r.amount_paise) : null,
    status: String(r.status),
    requestedBy: String(r.requested_by),
    approvedByUserId: r.approved_by_user_id ? String(r.approved_by_user_id) : null,
    requestedAt: String(r.requested_at),
    resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
    notes: r.notes ? String(r.notes) : null,
  }));
}

export async function resolveFounderApproval(
  ws: Workspace,
  id: string,
  decision: "APPROVED" | "REJECTED"
) {
  requirePermission(ws.ctx, "manage_ai_workforce");
  const sql = await getSql();
  const prev = await sql.query<any>(`select * from founder_approvals where id=$1 and org_id=$2`, [id, ws.ctx.orgId]);
  if (!prev[0]) throw new ForbiddenError("Approval request not found");
  if (prev[0].status !== "PENDING") throw new Error("Approval request is already resolved");

  await sql.query(
    `update founder_approvals set status=$3, approved_by_user_id=$4, resolved_at=now() where id=$1 and org_id=$2`,
    [id, ws.ctx.orgId, decision, ws.ctx.userId]
  );

  let disbursementResult: any = null;
  if (decision === "APPROVED" && (prev[0].action === "ISSUE_PAYOUT" || prev[0].module === "FINANCE")) {
    try {
      const details = typeof prev[0].details_json === "string" ? JSON.parse(prev[0].details_json) : prev[0].details_json;
      const restaurantId = details?.restaurantId || details?.partyId;
      if (restaurantId) {
        disbursementResult = await executeBankPayout(ws, restaurantId, details?.period || "CURRENT_CYCLE");
      }
    } catch (disbErr) {
      console.warn("[resolveFounderApproval] Auto-disbursement notice:", disbErr);
    }
  }

  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "founder_approval.resolved",
    targetType: "founder_approval",
    targetId: id,
    next: { decision, disbursementResult },
  });

  return { ok: true, decision, disbursementResult };
}

export async function generateRestaurantGrowthPlan(ws: Workspace, restaurantId: string) {
  requirePermission(ws.ctx, "manage_ai_workforce");
  const sql = await getSql();
  const rest = (await sql.query(`select name, cuisine, rating_x10 from restaurants where id=$1 and org_id=$2`, [restaurantId, ws.ctx.orgId])) as any[];
  if (!rest[0]) throw new Error("Restaurant not found");

  const planJson = JSON.stringify({
    focus: rest[0].rating_x10 < 40 ? "QUALITY_IMPROVEMENT" : "VOLUME_SCALING",
    recommendations: ["Optimize menu descriptions", "Run 'Free Delivery' promotion for 1st-time users"],
  });

  const id = nid("rgp");
  await sql.query(
    `insert into restaurant_growth_plans (id, org_id, restaurant_id, generated_by, plan_json)
     values ($1, $2, $3, $4, $5)`,
    [id, ws.ctx.orgId, restaurantId, ws.ctx.employeeId, planJson]
  );

  return { id, plan: JSON.parse(planJson) };
}

export async function calculateRestaurantPayout(ws: Workspace, restaurantId: string, period: string) {
  requirePermission(ws.ctx, "manage_ai_workforce");
  const sql = await getSql();
  // Fetch un-settled orders for the restaurant
  const orders = (await sql.query(
    `select id, total_paise, commission_paise, status from orders 
     where restaurant_id=$1 and org_id=$2 and status='DELIVERED' and payment_status='PAID' 
       and not exists (select 1 from settlement_items si where si.order_id = orders.id)`,
    [restaurantId, ws.ctx.orgId]
  )) as any[];
  let totalGross = 0;
  let totalComm = 0;
  for (const o of orders) {
    totalGross += o.total_paise;
    totalComm += o.commission_paise;
  }
  const netPayout = totalGross - totalComm;
  return {
    restaurantId,
    period,
    ordersIncluded: orders.length,
    totalGrossPaise: totalGross,
    totalCommissionPaise: totalComm,
    netPayoutPaise: netPayout,
  };
}

export async function executeBankPayout(ws: Workspace, restaurantId: string, period: string) {
  requirePermission(ws.ctx, "manage_ai_workforce");
  const payout = await calculateRestaurantPayout(ws, restaurantId, period);

  if (payout.ordersIncluded === 0) {
    return { success: false, reason: "No pending orders to settle" };
  }

  const sql = await getSql();
  const rest = await sql.query<{
    name: string;
    bank_account: string | null;
    bank_ifsc: string | null;
    payout_vpa: string | null;
  }>(
    `select name, bank_account, bank_ifsc, payout_vpa from restaurants where id=$1 and org_id=$2`,
    [restaurantId, ws.ctx.orgId],
  );
  const restaurantName = rest[0]?.name || restaurantId;

  let beneficiary: any = null;
  if (rest[0]?.payout_vpa?.trim()) {
    beneficiary = { vpa: rest[0].payout_vpa.trim(), name: restaurantName };
  } else if (rest[0]?.bank_account?.trim() && rest[0]?.bank_ifsc?.trim()) {
    beneficiary = {
      accountNumber: rest[0].bank_account.trim(),
      ifsc: rest[0].bank_ifsc.trim(),
      name: restaurantName,
    };
  } else {
    beneficiary = { vpa: `merchants.${restaurantId}@orderking.in`, name: restaurantName };
  }

  const batchId = nid("set");
  const payoutRes = await executeRazorpayXPayout({
    beneficiary,
    amountPaise: payout.netPayoutPaise,
    referenceId: batchId,
    narration: `OrderKing Pay: ${restaurantName.slice(0, 15)}`,
    purpose: "settlement",
    notes: { restaurantId, period },
  });

  const finalStatus = payoutRes.status === "processed" ? "PAID" : "PROCESSING";

  await sql.query(
    `insert into settlement_batches (
       id, batch_id, org_id, party_type, entity_type, party_id, entity_id, restaurant_id, party_name,
       status, state, net_paise, net_payout_paise, payable_paise, gross_paise, fee_paise,
       external_reference, provider_reference, paid_at, scheduled_for, notes, updated_at
     )
     values ($1, $1, $2, 'RESTAURANT', 'RESTAURANT', $3, $3, $3, $4,
             $5, $5, $6, $6, $6, $7, $8,
             $9, $10, CASE WHEN $5='PAID' THEN now() ELSE null END, CURRENT_DATE, $11, now())`,
    [
      batchId,
      ws.ctx.orgId,
      restaurantId,
      restaurantName,
      finalStatus,
      payout.netPayoutPaise,
      payout.totalGrossPaise,
      payout.totalCommissionPaise,
      payoutRes.payoutId || batchId,
      payoutRes.utr || null,
      `Disbursed by ${ws.ctx.employeeId || "SYSTEM_AI"}`,
    ],
  );

  // Associate settled orders into settlement_items so they are not double-settled
  try {
    await sql.query(
      `insert into settlement_items (id, batch_id, order_id, amount_paise, created_at)
       select 'si_' || substr(md5(random()::text), 1, 12), $2, o.id,
              coalesce(o.restaurant_payable_paise, o.food_paise - coalesce(o.restaurant_discount_paise, 0) - coalesce(o.commission_paise, 0), 0),
              now()
       from orders o
       where o.restaurant_id = $3 and o.org_id = $1 and o.status = 'DELIVERED' and o.payment_status = 'PAID'
         and not exists (select 1 from settlement_items si where si.order_id = o.id)`,
      [ws.ctx.orgId, batchId, restaurantId]
    );
  } catch (itemErr) {
    console.warn("[executeBankPayout] settlement_items association note:", itemErr);
  }

  // Canonical double-entry ledger posting if processed
  if (finalStatus === "PAID") {
    try {
      await canonicalLedger.postTransaction({
        idempotencyKey: `bank-payout-${batchId}`,
        eventType: "MERCHANT_PAYOUT_SETTLED",
        entries: [
          {
            account: "RESTAURANT_PAYABLE",
            direction: "DEBIT",
            amountPaise: payout.netPayoutPaise,
            entityId: restaurantId,
            memo: `Bank payout disbursed to ${restaurantName} (UTR: ${payoutRes.utr || "N/A"})`,
          },
          {
            account: "BANK_CLEARING",
            direction: "CREDIT",
            amountPaise: payout.netPayoutPaise,
            entityId: "RAZORPAYX_NODAL",
            memo: `Nodal bank disbursement for batch ${batchId}`,
          },
        ],
      });
    } catch (ledgerErr) {
      console.warn("[executeBankPayout] Ledger notice:", ledgerErr);
    }
  }

  await appendAudit({
    orgId: ws.ctx.orgId,
    employeeId: ws.ctx.employeeId,
    userId: ws.ctx.userId,
    roleKey: ws.ctx.actingRoleKey,
    action: "settlement.bank_payout_disbursed",
    targetType: "settlement_batch",
    targetId: batchId,
    next: {
      status: finalStatus,
      amountPaise: payout.netPayoutPaise,
      restaurantId,
      period,
      payoutId: payoutRes.payoutId,
      utr: payoutRes.utr,
    },
    reason: `Disbursed ₹${(payout.netPayoutPaise / 100).toFixed(2)} via RazorpayX (${finalStatus})`,
  });

  return {
    success: true,
    batchId,
    amountPayable: payout.netPayoutPaise,
    status: finalStatus,
    externalReference: payoutRes.payoutId || batchId,
    utr: payoutRes.utr || null,
  };
}

export async function verifySettlementBatch(ws: Workspace, batchId: string) {
  requirePermission(ws.ctx, "manage_ai_workforce");
  const sql = await getSql();
  const batch = await sql.query(`select status, party_id, net_paise from settlement_batches where id=$1 and org_id=$2`, [batchId, ws.ctx.orgId]);
  if (!batch[0]) throw new Error("Settlement batch not found");

  const expectedPayout = await calculateRestaurantPayout(ws, batch[0].party_id as string, "verify");
  const discrepancy = Math.abs(expectedPayout.netPayoutPaise - (batch[0].net_paise as number));

  const id = nid("frec");
  await sql.query(
    `insert into finance_reconciliations (id, org_id, batch_id, verified_by, discrepancy_paise, details_json, status)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [id, ws.ctx.orgId, batchId, ws.ctx.employeeId, discrepancy, JSON.stringify(expectedPayout), discrepancy > 0 ? "PENDING_APPROVAL" : "APPROVED"]
  );

  return { id, verified: discrepancy === 0, discrepancyPaise: discrepancy };
}
export async function listFullOrdersForRestaurant(ctx: AccessContext, restaurantId: string, scope: 'live' | 'history' | 'all') { /* implement */ }

export async function getPartnerDashboard(ctx: AccessContext, restaurantId: string) {
  requirePermission(ctx, "view_orders");
  const sql = await getSql();
  const stats = await sql.query<any>(
    `select
       count(*)::int as orders,
       coalesce(sum(total_paise) filter (where status not in ('RESTAURANT_REJECTED','CANCELLED','PAYMENT_FAILED')), 0)::int as sales,
       count(*) filter (where status in ('CONFIRMED','PREPARING','READY','RIDER_ASSIGNED','PICKED_UP','ON_THE_WAY','ARRIVING','DELIVERED'))::int as accepted,
       count(*) filter (where status = 'PENDING')::int as pending,
       count(*) filter (where status = 'CANCELLED')::int as cancelled,
       coalesce(sum(refund_paise), 0)::int as refunds,
       coalesce(sum(food_paise - restaurant_discount_paise - commission_paise) filter (where status = 'DELIVERED'), 0)::int as payable,
       coalesce(avg(total_paise) filter (where status = 'DELIVERED'), 0)::int as aov
     from orders where restaurant_id = $1 and placed_at >= date_trunc('day', now()) and org_id = $2`,
     [restaurantId, ctx.orgId]
  );
  return stats[0];
}

export async function listPartnerOrders(ctx: AccessContext, restaurantId: string, scope: "live" | "history" | "all") {
  requirePermission(ctx, "view_orders");
  const sql = await getSql();
  const scopeCondition = scope === "live" ? "and status not in ('DELIVERED','CANCELLED','REFUNDED','PAYMENT_FAILED','RESTAURANT_REJECTED')" :
                         scope === "history" ? "and status in ('DELIVERED','CANCELLED','REFUNDED','PAYMENT_FAILED','RESTAURANT_REJECTED')" : "";
  const rows = await sql.query<any>(`
    select o.id,
           coalesce(o.order_number, o.public_id, o.id) as order_number,
           o.restaurant_id,
           coalesce(o.outlet_id, '') as outlet_id,
           coalesce(o.state, o.status) as state,
           coalesce(o.placed_at, o.created_at) as placed_at,
           o.customer_area,
           o.payment_method,
           coalesce(o.is_cod, o.payment_method = 'COD') as is_cod,
           o.special_instructions,
           coalesce(o.prep_minutes, 20) as prep_minutes,
           coalesce(o.food_value_paise, o.food_subtotal_paise, o.food_paise, 0) as food_value_paise,
           coalesce(o.packing_paise, o.packaging_paise, 0) as packing_paise,
           coalesce(o.restaurant_discount_paise, 0) as restaurant_discount_paise,
           coalesce(o.platform_funded_discount_paise, o.platform_discount_paise, 0) as platform_funded_discount_paise,
           coalesce(o.tax_paise, 0) as tax_paise,
           coalesce(o.platform_fee_paise, o.service_fee_paise, 0) as platform_fee_paise,
           coalesce(o.commission_bps, 0) as commission_bps,
           coalesce(o.commission_paise, 0) as commission_paise,
           coalesce(o.other_deductions_paise, 0) as other_deductions_paise,
           o.other_deductions_code,
           coalesce(o.refund_adjustment_paise, o.refund_paise, 0) as refund_adjustment_paise,
           coalesce(o.restaurant_payable_paise, o.food_paise - coalesce(o.restaurant_discount_paise, 0) - coalesce(o.commission_paise, 0)) as restaurant_payable_paise,
           coalesce(o.customer_total_paise, o.total_paise, 0) as customer_total_paise,
           coalesce(o.data_label, o.data_mode) as data_label,
           coalesce(o.reject_reason, o.cancel_reason) as reject_reason
    from orders o
    where o.restaurant_id = $1 and o.org_id = $2 ${scopeCondition}
    order by coalesce(o.placed_at, o.created_at) desc limit 80
  `, [restaurantId, ctx.orgId]);

  const ids = rows.map((r) => r.id);
  const lines = ids.length === 0 ? [] : await sql.query<any>(
    `select id, order_id,
            coalesce(item_name, name_snapshot, name) as item_name,
            variant_name,
            coalesce(quantity, qty, 1) as quantity,
            coalesce(unit_price_paise, unit_paise, 0) as unit_price_paise,
            coalesce(line_total_paise, coalesce(quantity, qty, 1) * coalesce(unit_price_paise, unit_paise, 0)) as line_total_paise,
            coalesce(special_instructions, instructions) as special_instructions
     from order_items where order_id = ANY($1)`,
     [ids]
  );
  const events = ids.length === 0 ? [] : await sql.query<any>(
    `select id, order_id,
            coalesce(previous_state, from_status) as previous_state,
            coalesce(new_state, to_status) as new_state,
            coalesce(actor, actor_employee_id) as actor,
            coalesce(reason, note) as reason,
            coalesce(at, created_at) as at
     from order_events where order_id = ANY($1) order by coalesce(at, created_at) asc`,
     [ids]
  );
  return { rows, lines, events };
}



