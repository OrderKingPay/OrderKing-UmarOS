import { requireUserId } from "@/lib/auth/verify.server";
import { ensureWorkspace, appendAudit, nid } from "@/lib/orderking/server/workspace.server";
import { ForbiddenError, requirePermission } from "@/lib/orderking/rbac";
import { assertCanonicalTransition, ORDER_CONTRACT_VERSION, type CanonicalOrderStatus } from "@/lib/orderking/orders/canonical-contract";
import { getSql } from "@/lib/db";

function json(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } }); }
function fail(err: unknown) { if (err instanceof ForbiddenError) return json({ error: err.message, code: "FORBIDDEN" }, 403); const message = err instanceof Error ? err.message : "Unexpected error"; if (message === "Unauthorized") return json({ error: message, code: "UNAUTHORIZED" }, 401); return json({ error: message, code: "BAD_REQUEST" }, 400); }
async function resolveServiceUserId(request: Request): Promise<string> { const authorization = request.headers.get("authorization")?.trim(); const configuredToken = process.env.ORDERKING_SERVICE_TOKEN?.trim(); const configuredUserId = process.env.ORDERKING_SERVICE_USER_ID?.trim(); if (configuredToken && configuredUserId && authorization === `Bearer ${configuredToken}`) return configuredUserId; return requireUserId(); }

export async function handleRiderOrderTransition(request: Request, input: { orderId: string; riderId: string; from: CanonicalOrderStatus; to: CanonicalOrderStatus; reason?: string; idempotencyKey: string; correlationId?: string; lat?: number; lng?: number; accuracy?: number }): Promise<Response> {
  try {
    const userId = await resolveServiceUserId(request); const ws = await ensureWorkspace(userId); requirePermission(ws.ctx, "modify_orders", { orgId: ws.ctx.orgId, cityId: ws.ctx.cityId });
    const sql = await getSql();
    const riderUserId = request.headers.get("x-order-king-rider-user-id")?.trim();
    if (!riderUserId) throw new ForbiddenError("Rider identity is required");
    let riderRows = await sql.query<{ id: string }>(
      `select id from riders
       where (org_id=$1 or org_id is null)
         and (user_id=$2 or id=$2)
         and upper(coalesce(data_mode, 'LIVE')) not in ('SANDBOX', 'SIMULATED', 'TEST')
         and upper(coalesce(status, '')) in ('ACTIVE','ONLINE','AVAILABLE','BUSY')
       limit 1`,
      [ws.ctx.orgId, riderUserId],
    );
    const rider = riderRows[0];
    if (!rider) {
      throw new ForbiddenError("Active rider profile not found; complete KYC verification first");
    }
    const riderId = rider.id;
    assertCanonicalTransition({ contractVersion: ORDER_CONTRACT_VERSION, orderId: input.orderId, from: input.from, to: input.to, actor: "rider", idempotencyKey: input.idempotencyKey, reason: input.reason, correlationId: input.correlationId });
    const existing = await sql.query<{ response_json: string }>(`select response_json from idempotency_keys where key=$1 and org_id=$2 limit 1`, [input.idempotencyKey, ws.ctx.orgId]); if (existing[0]) return json({ data: JSON.parse(existing[0].response_json) });
    const rows = await sql.query<{ id: string; status: CanonicalOrderStatus; state: string | null; restaurant_id: string | null; city_id: string | null; data_mode: string; rider_id: string | null; customer_id: string | null; payment_method: string | null; payment_status: string | null; total_paise: number | null; delivery_fee_paise: number | null; rider_payout_paise: number | null }>(
      `select id, upper(coalesce(status, state)) as status, state, restaurant_id, city_id, data_mode, rider_id, customer_id, payment_method, payment_status, total_paise, delivery_fee_paise, rider_payout_paise
       from orders
       where id=$1 and org_id=$2 ${ws.ctx.cityId ? "and city_id=$3" : ""}
       limit 1`,
      ws.ctx.cityId ? [input.orderId, ws.ctx.orgId, ws.ctx.cityId] : [input.orderId, ws.ctx.orgId],
    );
    const order = rows[0]; if (!order) throw new ForbiddenError("Order not found");
    if (["SANDBOX", "SIMULATED", "TEST"].includes(String(order.data_mode || "").toUpperCase())) throw new Error("Rider LIVE transition endpoint does not accept SANDBOX/SIMULATED orders");
    if (input.to !== "RIDER_ASSIGNED" && order.rider_id && order.rider_id !== riderId) throw new ForbiddenError("Rider is not assigned to this order");
    if (input.to === "RIDER_ASSIGNED" && input.from === "READY" && order.status === "RIDER_ASSIGNED" && order.rider_id === riderId) return json({ data: { ok: true as const, contractVersion: ORDER_CONTRACT_VERSION, orderId: input.orderId, from: "READY" as const, state: "RIDER_ASSIGNED" as const, actor: "rider" as const, riderId, duplicate: true as const, dataMode: order.data_mode } });
    if (String(order.status || "").toUpperCase() !== input.from) throw new Error(`Stale order state: expected ${input.from}, found ${order.status}`);
    const updated = await sql.query<{ id: string }>(
      `update orders
       set status=$4,
           state=$4,
           rider_id=case when $4='RIDER_ASSIGNED' then $6 else rider_id end,
           delivered_at=case when $4='DELIVERED' then coalesce(delivered_at, now()) else delivered_at end,
           payment_status=case when $4='DELIVERED' and upper(coalesce(payment_method,''))='COD' then 'CAPTURED' else payment_status end,
           rider_payout_paise=case when $4='DELIVERED' then coalesce(nullif(rider_payout_paise, 0), greatest(3000, coalesce(delivery_fee_paise, 3000))) else rider_payout_paise end,
           updated_at=now()
       where id=$1 and org_id=$2 and upper(coalesce(status, state))=$5
       returning id`,
      [input.orderId, ws.ctx.orgId, order.restaurant_id, input.to, input.from, riderId],
    );
    if (!updated[0]) throw new Error("Order transition lost a concurrency race; retry with fresh state");

    if (input.to === "RIDER_ASSIGNED") {
      await sql.query(
        `update riders set active_order_id=$1, status='BUSY', updated_at=now() where id=$2 and (org_id=$3 or org_id is null)`,
        [input.orderId, riderId, ws.ctx.orgId],
      );
    } else if (input.to === "DELIVERED" || input.to === "CANCELLED") {
      const isCodCapture =
        input.to === "DELIVERED" &&
        String(order.payment_method || "").toUpperCase() === "COD" &&
        String(order.payment_status || "").toUpperCase() !== "CAPTURED";
      const codIncrementPaise = isCodCapture ? Math.max(0, Number(order.total_paise || 0)) : 0;
      await sql.query(
        `update riders
         set active_order_id=null,
             status=case when coalesce(is_online, false) or coalesce(online, 0)=1 then 'ONLINE' else 'ACTIVE' end,
             cash_collected_paise=coalesce(cash_collected_paise, 0) + $4,
             updated_at=now()
         where id=$2 and (org_id=$3 or org_id is null) and active_order_id=$1`,
        [input.orderId, riderId, ws.ctx.orgId, codIncrementPaise],
      );
    }

    let h3Index = null;
    if (input.lat && input.lng) {
      const { latLngToCell } = await import("h3-js");
      h3Index = latLngToCell(input.lat, input.lng, 9);
    }
    
    await sql.query(
      `insert into order_events (id, org_id, order_id, restaurant_id, actor_employee_id, actor_user_id, actor_role, actor, from_status, to_status, previous_state, new_state, action, note, reason, lat, lng, h3_index, at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,now())`,
      [
        nid("ev"),
        ws.ctx.orgId,
        input.orderId,
        order.restaurant_id,
        ws.ctx.employeeId,
        riderUserId,
        "rider",
        riderId,
        input.from,
        input.to,
        input.from,
        input.to,
        `rider.${input.to.toLowerCase()}`,
        input.reason ?? null,
        input.reason ?? null,
        input.lat ?? null,
        input.lng ?? null,
        h3Index,
      ],
    );
    await appendAudit({ orgId: ws.ctx.orgId, employeeId: ws.ctx.employeeId, userId: ws.ctx.userId, roleKey: ws.ctx.actingRoleKey, action: "order.rider_transition", targetType: "order", targetId: input.orderId, previous: { status: input.from, riderId: order.rider_id }, next: { status: input.to, riderId, actor: "rider" }, reason: input.reason, lat: input.lat, lng: input.lng, h3Index, gpsAccuracy: input.accuracy });
    
    // Fire push notification in the background
    if (order.customer_id) {
      const { NotificationService } = await import("@/lib/orderking/server/NotificationService");
      NotificationService.sendOrderStatusUpdate(
        ws.ctx.orgId,
        input.orderId,
        order.customer_id,
        input.to,
        { reason: input.reason ?? "" }
      ).catch(err => console.error("[NotificationError]", err));
    }

    const result = { ok: true as const, contractVersion: ORDER_CONTRACT_VERSION, orderId: input.orderId, from: input.from, state: input.to, actor: "rider" as const, riderId, duplicate: false as const, dataMode: order.data_mode };
    await sql.query(`insert into idempotency_keys (key, org_id, employee_id, action, response_json) values ($1,$2,$3,$4,$5) on conflict (key) do nothing`, [input.idempotencyKey, ws.ctx.orgId, ws.ctx.employeeId, "order.rider_transition", JSON.stringify(result)]); return json({ data: result });
  } catch (err) { return fail(err); }
}
