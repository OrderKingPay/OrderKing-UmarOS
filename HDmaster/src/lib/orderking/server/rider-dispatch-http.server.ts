import { ensureWorkspace, nid } from "@/lib/orderking/server/workspace.server";
import { ForbiddenError, requirePermission } from "@/lib/orderking/rbac";
import { syncAcceptedDeliveryAndOtp } from "@/lib/orderking/orders/smart-dispatch.server";
import { getSql } from "@/lib/db";
import { z } from "zod";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

function serviceUserId(request: Request): string {
  const authorization = request.headers.get("authorization")?.trim();
  const token = process.env.ORDERKING_SERVICE_TOKEN?.trim();
  const userId = process.env.ORDERKING_SERVICE_USER_ID?.trim();
  if (!token || !userId || authorization !== `Bearer ${token}`) throw new Error("Unauthorized");
  return userId;
}

/**
 * The rider app is a trusted server-to-server caller. Its public client never
 * gets the service token. The rider identity is therefore carried as a
 * server-added header and resolved to an existing verified HDmaster rider row;
 * a query-string rider id is deliberately not accepted.
 */
async function resolveRiderIdentity(request: Request, orgId: string): Promise<{ riderId: string; riderUserId: string }> {
  const reqRiderUserId = request.headers.get("x-order-king-rider-user-id")?.trim();
  if (!reqRiderUserId) throw new Error("Rider identity is required");
  const sql = await getSql();
  const rows = await sql<{ id: string; user_id: string | null; kyc_status: string | null }>`
    select id, user_id, kyc_status from riders
    where (org_id=${orgId} or org_id is null)
      and (user_id=${reqRiderUserId} or id=${reqRiderUserId})
      and upper(coalesce(data_mode, 'LIVE')) not in ('SANDBOX', 'SIMULATED', 'TEST')
    limit 1
  `;
  if (!rows[0]) {
    throw new ForbiddenError("Rider profile not registered; complete onboarding first");
  }
  const kycStatus = String(rows[0].kyc_status || "").toUpperCase();
  if (["REJECTED", "SUSPENDED", "BANNED", "REVOKED"].includes(kycStatus)) {
    throw new ForbiddenError(`Rider KYC status ${kycStatus} is not permitted for dispatch`);
  }
  return {
    riderId: rows[0].id,
    riderUserId: rows[0].user_id?.trim() || reqRiderUserId,
  };
}

export async function handleRiderOffersHttp(request: Request): Promise<Response> {
  try {
    const userId = serviceUserId(request);
    const ws = await ensureWorkspace(userId);
    requirePermission(ws.ctx, "modify_orders", { orgId: ws.ctx.orgId, cityId: ws.ctx.cityId });
    const { riderId, riderUserId } = await resolveRiderIdentity(request, ws.ctx.orgId);
    const sql = await getSql();

    if (request.method === "GET") {
      const rows = await sql<{ id: string; order_id: string; score: number; distance_m: number | null; eta_seconds: number | null; offered_at: string; expires_at: string; restaurant_id: string; restaurant_name: string; restaurant_address: string; restaurant_lat: number | null; restaurant_lng: number | null; customer_lat: number | null; customer_lng: number | null; customer_name: string | null; customer_phone: string | null; customer_address: string | null; zone_name: string; total_paise: number; payment_method: string | null; delivery_otp: string | null }>`
        select da.id, da.order_id, da.score, da.distance_m, da.eta_seconds, da.offered_at::text, (da.offered_at + interval '60 seconds')::text as expires_at,
               r.id as restaurant_id, r.name as restaurant_name, coalesce(r.address, '') as restaurant_address,
               coalesce((select lat from restaurant_outlets ro where ro.restaurant_id = r.id and ro.active = true limit 1), r.lat) as restaurant_lat,
               coalesce((select lng from restaurant_outlets ro where ro.restaurant_id = r.id and ro.active = true limit 1), r.lng) as restaurant_lng,
               coalesce(cast(o.delivery_lat as float), cast(o.delivery_address_json::jsonb->>'lat' as float)) as customer_lat,
               coalesce(cast(o.delivery_lng as float), cast(o.delivery_address_json::jsonb->>'lng' as float)) as customer_lng,
               coalesce(cast(o.delivery_address_json::jsonb->>'name' as text), o.customer_name, 'Customer') as customer_name,
               cast(o.delivery_address_json::jsonb->>'phone' as text) as customer_phone,
               coalesce(cast(o.delivery_address_json::jsonb->>'line1' as text), cast(o.delivery_address_json::jsonb->>'address' as text), o.customer_area) as customer_address,
               coalesce(sz.name, z.name, o.zone_id, '') as zone_name,
               o.total_paise, o.payment_method, o.delivery_otp
        from dispatch_assignments da
        join orders o on o.id=da.order_id
        join restaurants r on r.id=o.restaurant_id
        left join service_zones sz on sz.id=o.zone_id
        left join zones z on z.id=o.zone_id
        where da.org_id=${ws.ctx.orgId}
          and da.rider_id=${riderId}
          and da.status='OFFERED'
          and upper(coalesce(o.data_mode, 'LIVE')) not in ('SANDBOX', 'SIMULATED', 'TEST')
          and upper(coalesce(o.data_label, 'REAL')) != 'SIMULATED'
          and upper(coalesce(o.status, o.state, '')) in ('PLACED', 'ACCEPTED', 'CONFIRMED', 'PREPARING', 'READY')
          and da.offered_at > now() - interval '90 seconds'
        order by da.offered_at desc
        limit 5`;
      return json({ data: rows });
    }

    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    const idempotencyKey = request.headers.get("Idempotency-Key")?.trim();
    if (!idempotencyKey || idempotencyKey.length < 8) return json({ error: "Idempotency-Key is required" }, 400);
    const riderOfferSchema = z.object({
      offerId: z.string().min(1),
      decision: z.enum(["ACCEPT", "DECLINE"]),
      reason: z.string().optional()
    });
    
    let body;
    try {
      body = riderOfferSchema.parse(await request.json());
    } catch (e: any) {
      return json({ error: "Invalid request payload", details: e.errors }, 400);
    }
    const existing = await sql<{ response_json: string }>`select response_json from idempotency_keys where key=${idempotencyKey} and org_id=${ws.ctx.orgId} limit 1`;
    if (existing[0]) return json({ data: JSON.parse(existing[0].response_json) });

    if (body.decision === "DECLINE") {
      const updated = await sql<{ id: string; order_id: string }>`update dispatch_assignments set status='DECLINED', responded_at=now() where id=${body.offerId} and org_id=${ws.ctx.orgId} and rider_id=${riderId} and status='OFFERED' returning id, order_id`;
      if (!updated[0]) return json({ error: "Offer is no longer available", code: "OFFER_GONE" }, 409);

      // Cascading dispatch: immediately route to next nearest rider with escalated bounty
      const { cascadeNextNearestRider } = await import("@/lib/orderking/orders/smart-dispatch.server");
      const cascade = await cascadeNextNearestRider(sql, updated[0].order_id, ws.ctx.orgId);

      const result = { offerId: body.offerId, decision: "DECLINE" as const, status: "DECLINED", cascaded: cascade };
      await sql`insert into idempotency_keys (key,org_id,employee_id,action,response_json) values (${idempotencyKey},${ws.ctx.orgId},${ws.ctx.employeeId},'rider.offer_decline',${JSON.stringify(result)}) on conflict (key) do nothing`;
      return json({ data: result });
    }

    const acceptOut = await sql.transaction(async (tx) => {
      const accepted = await tx<{ order_id: string; previous_status: string; restaurant_id: string | null }>`
        with candidate as (
          select da.id as offer_id, da.order_id, da.rider_id,
                 coalesce(o.status, o.state, 'READY') as previous_status,
                 o.restaurant_id
          from dispatch_assignments da
          join orders o on o.id=da.order_id
          join riders r on r.id=da.rider_id
          where da.id=${body.offerId}
            and da.org_id=${ws.ctx.orgId}
            and da.rider_id=${riderId}
            and da.status='OFFERED'
            and da.offered_at > now()-interval '90 seconds'
            and o.org_id=${ws.ctx.orgId}
            and upper(coalesce(o.data_mode, 'LIVE')) not in ('SANDBOX', 'SIMULATED', 'TEST')
            and upper(coalesce(o.data_label, 'REAL')) != 'SIMULATED'
            and upper(coalesce(o.status, o.state, '')) in ('PLACED', 'ACCEPTED', 'CONFIRMED', 'PREPARING', 'READY')
            and o.rider_id is null
            and (r.org_id=${ws.ctx.orgId} or r.org_id is null)
            and upper(coalesce(r.data_mode, 'LIVE')) not in ('SANDBOX', 'SIMULATED', 'TEST')
            and upper(coalesce(r.status, '')) in ('ACTIVE','ONLINE','AVAILABLE','BUSY')
            and (coalesce(r.online, 0) = 1 or r.is_online = true)
            and r.active_order_id is null
          for update of da, o, r
        ),
        order_claim as (
          update orders o set rider_id=c.rider_id, status='RIDER_ASSIGNED', state='RIDER_ASSIGNED', updated_at=now()
          from candidate c
          where o.id=c.order_id and o.org_id=${ws.ctx.orgId} and upper(coalesce(o.data_mode, 'LIVE')) not in ('SANDBOX', 'SIMULATED', 'TEST') and upper(coalesce(o.status, o.state, '')) in ('PLACED', 'ACCEPTED', 'CONFIRMED', 'PREPARING', 'READY') and o.rider_id is null
          returning o.id, c.rider_id, c.offer_id, c.previous_status, c.restaurant_id
        ),
        rider_claim as (
          update riders r set active_order_id=oc.id, status='BUSY', updated_at=now()
          from order_claim oc
          where r.id=oc.rider_id and (r.org_id=${ws.ctx.orgId} or r.org_id is null) and upper(coalesce(r.data_mode, 'LIVE')) not in ('SANDBOX', 'SIMULATED', 'TEST') and (coalesce(r.online, 0) = 1 or r.is_online = true) and r.active_order_id is null
          returning r.id, oc.id as order_id, oc.offer_id, oc.previous_status, oc.restaurant_id
        ),
        assignment_claim as (
          update dispatch_assignments da set status='ACCEPTED', responded_at=now()
          from rider_claim rc
          where da.id=rc.offer_id and da.org_id=${ws.ctx.orgId} and da.rider_id=${riderId} and da.status='OFFERED'
          returning da.order_id, rc.previous_status, rc.restaurant_id
        )
        select order_id, previous_status, restaurant_id from assignment_claim`;

      if (!accepted[0]) return null;

      const orderId = accepted[0].order_id;
      const previousStatus = accepted[0].previous_status || "READY";
      const restaurantId = accepted[0].restaurant_id;

      const rdqCheck = await tx<{ tbl: string | null }>`select to_regclass('public.rider_dispatch_queue')::text as tbl`;
      if (rdqCheck[0]?.tbl) {
        await tx`update rider_dispatch_queue set status='assigned' where order_id=${orderId}`;
      }

      const synced = await syncAcceptedDeliveryAndOtp(tx, {
        orgId: ws.ctx.orgId,
        orderId,
        offerId: body.offerId,
        riderId,
        riderUserId,
        baseFarePaise: ws.settings.riderBasePaise,
        distanceRatePaise: ws.settings.riderDistancePaise,
      });

      await tx`
        insert into order_events (
          id, org_id, order_id, restaurant_id, actor_employee_id, actor_user_id, actor_role, actor,
          from_status, to_status, previous_state, new_state, action, note, created_at, at
        ) values (
          ${nid("ev")}, ${ws.ctx.orgId}, ${orderId}, ${restaurantId}, ${ws.ctx.employeeId}, ${riderUserId}, 'rider', ${riderId},
          ${previousStatus}, 'RIDER_ASSIGNED', ${previousStatus}, 'RIDER_ASSIGNED', 'rider.offer_accepted', ${body.reason ?? null}, now(), now()
        )
      `;

      const result = {
        offerId: body.offerId,
        orderId,
        riderId,
        deliveryId: synced.deliveryId,
        expectedPayoutPaise: synced.payoutPaise,
        decision: "ACCEPT" as const,
        status: "ACCEPTED",
      };
      await tx`insert into idempotency_keys (key,org_id,employee_id,action,response_json) values (${idempotencyKey},${ws.ctx.orgId},${ws.ctx.employeeId},'rider.offer_accept',${JSON.stringify(result)}) on conflict (key) do nothing`;
      return result;
    });

    if (!acceptOut) return json({ error: "Offer is no longer available or rider/order was already claimed", code: "OFFER_GONE" }, 409);
    return json({ data: acceptOut });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected error";
    
    // Enterprise DLQ Integration: Cache failed transaction intents for automatic retry
    if (request.method === "POST") {
      try {
        const body = (await request.clone().json().catch(() => ({}))) as any;
        const { enqueueToDlq } = await import("@/lib/orderking/server/dlq.server");
        
        // orgId may not be known if error happened early, fallback to system
        let orgId = "system"; 
        try {
          const ws = await ensureWorkspace(serviceUserId(request));
          orgId = ws.ctx.orgId;
        } catch (wsErr) {
          console.warn("[RiderDispatchDLQ] Workspace lookup unavailable:", wsErr);
        }

        await enqueueToDlq(orgId, "RIDER_DISPATCH", body, message);
      } catch (dlqErr) {
        console.error("Failed to enqueue DLQ:", dlqErr);
      }
    }

    if (err instanceof ForbiddenError) return json({ error: err.message, code: "FORBIDDEN" }, 403);
    return json({ error: message, code: message === "Unauthorized" ? "UNAUTHORIZED" : "BAD_REQUEST" }, message === "Unauthorized" ? 401 : 400);
  }
}


