import { getSql, type Sql } from "@/lib/db";
import { newId } from "@/lib/utils";
import type { Permission } from "@/lib/rbac";
import { loadMemberships, requireRestaurant, type StaffContext } from "./isolation";

export async function withVendor<T>(
  userId: string,
  restaurantId: string | undefined,
  permission: Permission,
  fn: (sql: Sql, ctx: StaffContext) => Promise<T>,
): Promise<T> {
  const sql = await getSql();
  const ctx = await requireRestaurant(sql, userId, restaurantId, permission);
  return fn(sql, ctx);
}

export async function writeAudit(
  sql: Sql,
  input: {
    restaurantId?: string | null;
    actorUserId?: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    detail?: string;
  },
): Promise<void> {
  await sql`
    insert into audit_logs (id, restaurant_id, actor_user_id, action, entity_type, entity_id, detail)
    values (
      ${newId("aud")},
      ${input.restaurantId ?? null},
      ${input.actorUserId ?? null},
      ${input.action},
      ${input.entityType},
      ${input.entityId ?? null},
      ${input.detail ?? ""}
    )
  `;
}

export async function notifyInApp(
  sql: Sql,
  input: { restaurantId: string; type: string; title: string; body: string },
): Promise<void> {
  await sql`
    insert into notifications (id, restaurant_id, type, title, body)
    values (${newId("ntf")}, ${input.restaurantId}, ${input.type}, ${input.title}, ${input.body})
  `;
}

export async function recordOrderEvent(
  sql: Sql,
  input: {
    orderId: string;
    restaurantId?: string | null;
    orgId?: string | null;
    previousState?: string | null;
    newState: string;
    fromStatus?: string | null;
    toStatus?: string | null;
    actor?: string;
    actorRole?: string;
    actorUserId?: string | null;
    action?: string;
    reason?: string | null;
  },
): Promise<void> {
  const id = newId("evt");
  const prevState = input.previousState ?? null;
  const fromStatus = input.fromStatus ?? prevState;
  const toStatus = input.toStatus ?? input.newState;
  const actor = input.actor ?? "restaurant";
  const actorRole = input.actorRole ?? actor;
  const action = input.action ?? `${actorRole}.${toStatus.toLowerCase()}`;
  const note = input.reason ?? null;

  let orgId = input.orgId ?? null;
  if (!orgId) {
    try {
      const orgRows = await sql<{ org_id: string | null }>`
        select org_id from orders where id = ${input.orderId} limit 1
      `;
      orgId = orgRows[0]?.org_id || "org_1";
    } catch {
      orgId = "org_1";
    }
  }

  try {
    await sql`
      insert into order_events (
        id, org_id, order_id, restaurant_id,
        previous_state, new_state, from_status, to_status,
        actor, actor_role, actor_user_id, action, reason, note, at, created_at
      )
      values (
        ${id}, ${orgId}, ${input.orderId}, ${input.restaurantId ?? null},
        ${prevState}, ${input.newState}, ${fromStatus}, ${toStatus},
        ${actor}, ${actorRole}, ${input.actorUserId ?? null}, ${action}, ${note}, ${note}, now(), now()
      )
    `;
    return;
  } catch {
    // Fall through to narrower schema shapes (e.g. isolated PGLite or customer-only migrations)
  }

  try {
    await sql`
      insert into order_events (id, org_id, order_id, actor_user_id, actor_role, from_status, to_status, action, note, created_at)
      values (${id}, ${orgId}, ${input.orderId}, ${input.actorUserId ?? null}, ${actorRole}, ${fromStatus}, ${toStatus}, ${action}, ${note}, now())
    `;
    return;
  } catch {
    // Fall through to base partner vendor migration schema
  }

  try {
    await sql`
      insert into order_events (id, order_id, from_status, to_status, actor_user_id, actor_role, note, created_at)
      values (${id}, ${input.orderId}, ${fromStatus}, ${toStatus}, ${input.actorUserId ?? null}, ${actorRole}, ${note}, now())
    `;
    return;
  } catch {
    // Fall through to partner-only table columns
  }

  await sql`
    insert into order_events (id, order_id, restaurant_id, previous_state, new_state, actor, actor_user_id, reason, at)
    values (${id}, ${input.orderId}, ${input.restaurantId ?? "rst_default"}, ${prevState}, ${input.newState}, ${actor}, ${input.actorUserId ?? null}, ${note}, now())
  `;
}

export { loadMemberships, requireRestaurant };
export type { StaffContext };
