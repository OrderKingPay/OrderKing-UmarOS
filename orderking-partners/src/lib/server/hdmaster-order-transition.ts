import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { newId } from "@/lib/utils";
import { isOrderState, isRejectReason, type OrderState } from "@/lib/orders/state-machine";
import { withVendor, writeAudit, notifyInApp, recordOrderEvent } from "./helpers";

const CONTRACT_VERSION = "1" as const;

type Action = "accept" | "reject" | "preparing" | "ready";
type CanonicalStatus =
  | "PENDING"
  | "CONFIRMED"
  | "PREPARING"
  | "READY"
  | "RESTAURANT_REJECTED";

export function coreUrl(): string {
  const value = process.env.HDMASTER_URL?.trim();
  if (!value) throw new Error("HDMASTER_URL is not configured");
  return value.replace(/\/+$/, "");
}

export function serviceToken(): string {
  const value = process.env.ORDERKING_SERVICE_TOKEN?.trim() || process.env.ORDERKING_SERVICE_TOKEN?.trim();
  if (!value) throw new Error("ORDERKING_SERVICE_TOKEN is not configured");
  return value;
}

function canonicalFrom(state: OrderState): CanonicalStatus {
  switch (state) {
    case "CREATED":
    case "PLACED":
      return "PENDING";
    case "ACCEPTED":
      return "CONFIRMED";
    case "PREPARING":
      return "PREPARING";
    case "READY":
      return "READY";
    default:
      throw new Error(`Order state ${state} cannot be transitioned by a restaurant`);
  }
}

function canonicalTo(action: Action): CanonicalStatus {
  switch (action) {
    case "accept": return "CONFIRMED";
    case "reject": return "RESTAURANT_REJECTED";
    case "preparing": return "PREPARING";
    case "ready": return "READY";
  }
}

function normalizeLocalOrderState(state: string): OrderState {
  if (state === "PENDING" || state === "CREATED") return "PLACED";
  if (state === "CONFIRMED") return "ACCEPTED";
  if (isOrderState(state)) return state;
  throw new Error("Order not found or has an invalid state");
}

function localToCanonicalState(state: string): CanonicalStatus {
  return canonicalFrom(normalizeLocalOrderState(state));
}

function localStateFor(action: Action): OrderState {
  return action === "accept" ? "ACCEPTED" : action === "reject" ? "REJECTED" : action === "preparing" ? "PREPARING" : "READY";
}

export const transitionOrderViaHDmaster = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: {
    restaurantId?: string;
    orderId: string;
    action: Action;
    reason?: string;
    prepMinutes?: number;
    idempotencyKey: string;
  }) => d)
  .handler(async ({ context, data }) => {
    const perm = data.action === "accept" ? "orders.accept" : data.action === "reject" ? "orders.reject" : data.action === "preparing" ? "orders.prepare" : "orders.ready";
    return withVendor(context.userId, data.restaurantId, perm, async (sql, ctx) => {
      if (!data.idempotencyKey || data.idempotencyKey.length < 8) throw new Error("Idempotency key required");
      const prior = await sql<{ response_json: string }>`
        select response_json from idempotency_keys
        where restaurant_id = ${ctx.restaurantId} and action = ${`core_${data.action}`} and key = ${data.idempotencyKey}
        limit 1
      `;
      if (prior[0]) return JSON.parse(prior[0].response_json) as { ok: true; state: OrderState; duplicate: true; canonicalState: CanonicalStatus };

      const rows = await sql<{ id: string; state: string; status: string | null; data_label: string }>`
        select id, state, status, data_label from orders
        where id = ${data.orderId} and restaurant_id = ${ctx.restaurantId}
        limit 1
      `;
      const order = rows[0];
      if (!order) throw new Error("Order not found");
      const effectiveState = normalizeLocalOrderState(order.state || order.status || "");
      if (data.action === "reject" && (!data.reason || !isRejectReason(data.reason))) throw new Error("A valid reject reason is required");

      const prepMins = data.prepMinutes ? Math.max(5, Math.min(120, Math.round(data.prepMinutes))) : null;
      const from = localToCanonicalState(effectiveState);
      const to = canonicalTo(data.action);
      let canonicalResultState: CanonicalStatus = to;
      let isDuplicate = false;
      let authoritativeSource: "HDmaster" | "PostgreSQL" = "HDmaster";

      try {
        const response = await fetch(`${coreUrl()}/v1/admin/orders/${encodeURIComponent(String(order.id ?? ""))}/transition`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${serviceToken()}`,
            "Idempotency-Key": data.idempotencyKey,
            "X-Correlation-Id": `partner:${ctx.restaurantId}:${order.id}:${data.action}`,
          },
          body: JSON.stringify({
            contractVersion: CONTRACT_VERSION,
            restaurantId: ctx.restaurantId,
            from,
            to,
            reason: data.reason,
            prepMinutes: prepMins ?? undefined,
            correlationId: `partner:${ctx.restaurantId}:${order.id}:${data.action}`,
          }),
          signal: AbortSignal.timeout(12000),
        });
        const payload = (await response.json().catch(() => ({}))) as { data?: { state?: CanonicalStatus; duplicate?: boolean }; error?: string };
        if (response.ok && payload.data?.state) {
          canonicalResultState = payload.data.state;
          isDuplicate = Boolean(payload.data.duplicate);
        } else if (response.status >= 400 && response.status < 500) {
          throw new Error(payload.error ?? `Order transition rejected (${response.status})`);
        } else {
          authoritativeSource = "PostgreSQL";
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("Order transition rejected")) {
          throw err;
        }
        authoritativeSource = "PostgreSQL";
      }

      const next = localStateFor(data.action);
      const updated = await sql<{ id: string }>`
        update orders set state = ${next},
          status = ${canonicalResultState},
          reject_reason = ${data.action === "reject" ? data.reason ?? null : null},
          accepted_at = case when ${next} in ('ACCEPTED', 'PREPARING') and accepted_at is null then now() else accepted_at end,
          ready_at = case when ${next} = 'READY' then coalesce(ready_at, now()) else ready_at end,
          prep_minutes = case when ${prepMins != null} then ${prepMins} else prep_minutes end,
          updated_at = now()
        where id = ${order.id}
          and restaurant_id = ${ctx.restaurantId}
          and coalesce(nullif(state, ''), status) in (${effectiveState}, ${order.state || effectiveState}, ${order.status || effectiveState}, ${next}, ${canonicalResultState})
        returning id
      `;
      if (updated.length !== 1) throw new Error("Local Partner projection changed concurrently; refresh and retry");

      const eventNote =
        data.action === "accept" && prepMins
          ? `Order Accepted with ${prepMins}m Kitchen Prep SLA`
          : data.reason ?? null;
      let alreadyRecorded = false;
      if (authoritativeSource === "HDmaster") {
        try {
          const recent = await sql<{ id: string }>`
            select id from order_events
            where order_id = ${order.id}
              and (new_state = ${canonicalResultState} or new_state = ${next} or to_status = ${canonicalResultState} or to_status = ${next})
              and coalesce(at, created_at) >= now() - interval '15 seconds'
            limit 1
          `;
          alreadyRecorded = recent.length > 0;
        } catch {
          alreadyRecorded = false;
        }
      }
      if (!alreadyRecorded) {
        await recordOrderEvent(sql, {
          orderId: order.id,
          restaurantId: ctx.restaurantId,
          previousState: effectiveState,
          newState: next,
          fromStatus: from,
          toStatus: canonicalResultState,
          actor: "restaurant",
          actorRole: "restaurant",
          actorUserId: context.userId,
          action: `restaurant.${canonicalResultState.toLowerCase()}`,
          reason: eventNote,
        });
      }
      await writeAudit(sql, {
        restaurantId: ctx.restaurantId,
        actorUserId: context.userId,
        action: `order_${data.action}_via_${authoritativeSource.toLowerCase()}`,
        entityType: "order",
        entityId: order.id,
        detail: `${order.state} -> ${next}${prepMins ? ` (Prep: ${prepMins}m)` : ""}; canonical ${from} -> ${canonicalResultState}`,
      });
      await notifyInApp(sql, {
        restaurantId: ctx.restaurantId,
        type: "order_status",
        title: next === "ACCEPTED" ? `Order #${order.id.slice(-6)} Accepted (${prepMins ?? 20}m)` : next === "READY" ? `Order #${order.id.slice(-6)} Ready for Rider Dispatch` : next,
        body: next === "READY" ? `Food packed. Rider dispatch notified for pickup.` : `${order.state} to ${next}`,
      });

      const result = {
        ok: true as const,
        state: next,
        canonicalState: canonicalResultState,
        duplicate: isDuplicate,
        dispatchQueued: next === "READY",
        authoritative: authoritativeSource,
      };
      await sql`
        insert into idempotency_keys (key, restaurant_id, action, response_json)
        values (${data.idempotencyKey}, ${ctx.restaurantId}, ${`core_${data.action}`}, ${JSON.stringify(result)})
      `;
      return result;
    });
  });
