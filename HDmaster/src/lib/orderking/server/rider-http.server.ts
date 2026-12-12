import { requireUserId } from "@/lib/auth/verify.server";
import { ensureWorkspace, appendAudit, nid } from "@/lib/orderking/server/workspace.server";
import { ForbiddenError, requirePermission } from "@/lib/orderking/rbac";
import { assertCanonicalTransition, ORDER_CONTRACT_VERSION, type CanonicalOrderStatus } from "@/lib/orderking/orders/canonical-contract";
import {
  calculateDistanceKm,
  computeStatutoryRiderPayoutPaise,
  extractDropCoordinates,
  syncAcceptedDeliveryAndOtp,
} from "@/lib/orderking/orders/smart-dispatch.server";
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
    const rows = await sql.query<{ id: string; status: CanonicalOrderStatus; state: string | null; restaurant_id: string | null; city_id: string | null; data_mode: string; rider_id: string | null; customer_id: string | null; payment_method: string | null; is_cod: boolean | null; payment_status: string | null; total_paise: number | null; customer_total_paise: number | null; delivery_fee_paise: number | null; rider_payout_paise: number | null; delivery_lat: number | null; delivery_lng: number | null; delivery_address_json: string | null; address_snapshot: string | null }>(
      `select id, upper(coalesce(status, state)) as status, state, restaurant_id, city_id, data_mode, rider_id, customer_id, payment_method, is_cod, payment_status, total_paise, customer_total_paise, delivery_fee_paise, rider_payout_paise, delivery_lat, delivery_lng, delivery_address_json, address_snapshot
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

    let h3Index = null;
    if (input.lat && input.lng) {
      const { latLngToCell } = await import("h3-js");
      h3Index = latLngToCell(input.lat, input.lng, 9);
    }

    let finalRiderPayoutPaise = Number(order.rider_payout_paise || 0);
    if (input.to === "DELIVERED") {
      const [delRows, daRows, restRows] = await Promise.all([
        sql.query<{ payload: Record<string, unknown> | null }>(
          `select payload from deliveries where order_id=$1 and rider_id=$2 order by created_at desc limit 1`,
          [input.orderId, riderId],
        ),
        sql.query<{ distance_km: number | null; distance_m: number | null; bounty_paise: number | null }>(
          `select distance_km, distance_m, bounty_paise from dispatch_assignments where order_id=$1 and rider_id=$2 order by offered_at desc limit 1`,
          [input.orderId, riderId],
        ),
        order.restaurant_id
          ? sql.query<{ lat: number | null; lng: number | null }>(
              `select coalesce(ro.lat, r.lat) as lat, coalesce(ro.lng, r.lng) as lng
               from restaurants r
               left join restaurant_outlets ro on ro.restaurant_id = r.id and ro.active = true
               where r.id = $1 limit 1`,
              [order.restaurant_id],
            )
          : Promise.resolve([]),
      ]);
      const delPayload = delRows[0]?.payload && typeof delRows[0].payload === "object" ? delRows[0].payload : {};
      const da = daRows[0];
      const pLat = Number(restRows[0]?.lat ?? 0);
      const pLng = Number(restRows[0]?.lng ?? 0);
      const drop = extractDropCoordinates(order.delivery_lat, order.delivery_lng, order.delivery_address_json, order.address_snapshot, pLat, pLng);
      const distKm =
        da?.distance_km != null && Number(da.distance_km) > 0
          ? Number(da.distance_km)
          : da?.distance_m != null && Number(da.distance_m) > 0
            ? Number(da.distance_m) / 1000
            : pLat !== 0 && pLng !== 0 && (drop.lat !== pLat || drop.lng !== pLng)
              ? Math.max(0.5, calculateDistanceKm(pLat, pLng, drop.lat, drop.lng))
              : 2.5;
      finalRiderPayoutPaise = computeStatutoryRiderPayoutPaise({
        distanceKm: distKm,
        baseFarePaise: ws.settings.riderBasePaise,
        distanceRatePaise: ws.settings.riderDistancePaise,
        bountyPaise: Number(da?.bounty_paise ?? 0),
        existingOrderPayoutPaise: Number(order.rider_payout_paise ?? 0),
        deliveryExpectedPayoutPaise: Number(delPayload.expectedPayoutPaise ?? 0),
        waitPayPaise: Number(delPayload.waitPayPaise ?? 0),
        tipPaise: Number(delPayload.tipPaise ?? 0),
      });
    }

    const result = {
      ok: true as const,
      contractVersion: ORDER_CONTRACT_VERSION,
      orderId: input.orderId,
      from: input.from,
      state: input.to,
      actor: "rider" as const,
      riderId,
      ...(input.to === "DELIVERED" ? { riderPayoutPaise: finalRiderPayoutPaise } : {}),
      duplicate: false as const,
      dataMode: order.data_mode,
    };

    const deliveryStateMap: Partial<Record<CanonicalOrderStatus, string>> = {
      RIDER_ASSIGNED: "ACCEPTED",
      PICKED_UP: "PICKED_UP",
      ON_THE_WAY: "ON_THE_WAY",
      ARRIVING: "ARRIVED_AT_CUSTOMER",
      DELIVERED: "DELIVERED",
      CUSTOMER_UNAVAILABLE: "CUSTOMER_UNAVAILABLE",
      RIDER_CANCELLED: "RIDER_CANCELLED",
      CANCELLED: "ORDER_CANCELLED",
      DELIVERY_FAILED: "DELIVERY_FAILED",
    };

    await sql.transaction(async (tx) => {
      const updated = await tx.query<{ id: string }>(
        `update orders
         set status=$3::text,
             state=$3::text,
             rider_id=case when $3::text='RIDER_ASSIGNED' then $5::text else rider_id end,
             delivered_at=case when $3::text='DELIVERED' then coalesce(delivered_at, now()) else delivered_at end,
             payment_status=case when $3::text='DELIVERED' and (coalesce(is_cod, false) or upper(coalesce(payment_method,''))='COD') then 'CAPTURED' else payment_status end,
             rider_payout_paise=case when $3::text='DELIVERED' then greatest(coalesce(rider_payout_paise, 0), $6::int) else rider_payout_paise end,
             updated_at=now()
         where id=$1 and org_id=$2 and upper(coalesce(status, state))=$4::text
         returning id`,
        [input.orderId, ws.ctx.orgId, input.to, input.from, riderId, finalRiderPayoutPaise],
      );
      if (!updated[0]) throw new Error("Order transition lost a concurrency race; retry with fresh state");

      if (input.to === "RIDER_ASSIGNED") {
        await tx.query(
          `update riders set active_order_id=$1, status='BUSY', updated_at=now() where id=$2 and (org_id=$3 or org_id is null)`,
          [input.orderId, riderId, ws.ctx.orgId],
        );
        await syncAcceptedDeliveryAndOtp(tx, {
          orgId: ws.ctx.orgId,
          orderId: input.orderId,
          offerId: `direct_${input.orderId}`,
          riderId,
          riderUserId,
          baseFarePaise: ws.settings.riderBasePaise,
          distanceRatePaise: ws.settings.riderDistancePaise,
        });
      } else {
        const nextDeliveryState = deliveryStateMap[input.to];
        if (nextDeliveryState) {
          const nowIso = new Date().toISOString();
          const payloadPatch: Record<string, string> = { state: nextDeliveryState, updatedAt: nowIso };
          if (nextDeliveryState === "PICKED_UP") payloadPatch.pickedUpAt = nowIso;
          if (nextDeliveryState === "ARRIVED_AT_CUSTOMER") payloadPatch.arrivedCustomerAt = nowIso;
          if (nextDeliveryState === "DELIVERED") payloadPatch.deliveredAt = nowIso;
          await tx.query(
            `update deliveries
             set state = $3::text,
                 payload = coalesce(payload, '{}'::jsonb) || $4::jsonb,
                 updated_at = now()
             where order_id = $1 and rider_id = $2`,
            [input.orderId, riderId, nextDeliveryState, JSON.stringify(payloadPatch)],
          );
        }

        if (input.to === "DELIVERED") {
          await tx.query(
            `update delivery_otps
             set verified_at = coalesce(verified_at, now())
             where delivery_id in (select id from deliveries where order_id = $1 and rider_id = $2)`,
            [input.orderId, riderId],
          );
          if (order.is_cod === true || String(order.payment_method || "").toUpperCase() === "COD") {
            await tx.query(
              `update cash_reconciliation
               set state = 'COLLECTED',
                   collected_paise = coalesce(collected_paise, expected_paise),
                   updated_at = now()
               where delivery_id in (select id from deliveries where order_id = $1 and rider_id = $2)
                 and state = 'EXPECTED'`,
              [input.orderId, riderId],
            );
          }
          const rdqCheck = await tx.query<{ tbl: string | null }>(`select to_regclass('public.rider_dispatch_queue')::text as tbl`);
          if (rdqCheck[0]?.tbl) {
            await tx.query(`update rider_dispatch_queue set status='completed' where order_id=$1`, [input.orderId]);
          }
        }

        if (input.to === "DELIVERED" || input.to === "CANCELLED" || input.to === "RIDER_CANCELLED" || input.to === "CUSTOMER_UNAVAILABLE" || input.to === "DELIVERY_FAILED") {
          const isCodCapture =
            input.to === "DELIVERED" &&
            (order.is_cod === true || String(order.payment_method || "").toUpperCase() === "COD") &&
            String(order.payment_status || "").toUpperCase() !== "CAPTURED";
          const codIncrementPaise = isCodCapture ? Math.max(0, Number(order.customer_total_paise ?? order.total_paise ?? 0)) : 0;
          await tx.query(
            `update riders
             set active_order_id=null,
                 status=case when coalesce(is_online, false) or coalesce(online, 0)=1 then 'ONLINE' else 'ACTIVE' end,
                 cash_collected_paise=coalesce(cash_collected_paise, 0) + $4,
                 updated_at=now()
             where id=$2 and (org_id=$3 or org_id is null) and active_order_id=$1`,
            [input.orderId, riderId, ws.ctx.orgId, codIncrementPaise],
          );
        }
      }

      if (input.to === "DELIVERED") {
        await tx.query(
          `insert into order_events (id, org_id, order_id, restaurant_id, actor_employee_id, actor_user_id, actor_role, actor, from_status, to_status, previous_state, new_state, action, note, reason, lat, lng, h3_index, at)
           select $1::text,$2::text,$3::text,$4::text,$5::text,$6::text,$7::text,$8::text,$9::text,$10::text,$11::text,$12::text,$13::text,$14::text,$15::text,$16::double precision,$17::double precision,$18::varchar,now()
           where not exists (
             select 1 from order_events
             where order_id = $3::text and upper(coalesce(to_status, new_state, '')) = 'DELIVERED'
           )`,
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
      } else {
        await tx.query(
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
      }

      await tx.query(
        `insert into idempotency_keys (key, org_id, employee_id, action, response_json) values ($1,$2,$3,$4,$5) on conflict (key) do nothing`,
        [input.idempotencyKey, ws.ctx.orgId, ws.ctx.employeeId, "order.rider_transition", JSON.stringify(result)],
      );
    });

    await appendAudit({ orgId: ws.ctx.orgId, employeeId: ws.ctx.employeeId, userId: ws.ctx.userId, roleKey: ws.ctx.actingRoleKey, action: "order.rider_transition", targetType: "order", targetId: input.orderId, previous: { status: input.from, riderId: order.rider_id }, next: { status: input.to, riderId, actor: "rider", ...(input.to === "DELIVERED" ? { riderPayoutPaise: finalRiderPayoutPaise } : {}) }, reason: input.reason, lat: input.lat, lng: input.lng, h3Index, gpsAccuracy: input.accuracy });
    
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

    return json({ data: result });
  } catch (err) { return fail(err); }
}
