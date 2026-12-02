import type { Sql } from "@/lib/db";
import { assertCan, isRestaurantRole, type Permission, type RestaurantRole } from "@/lib/rbac";
import { IsolationError, assertSameRestaurant } from "@/lib/isolation-guard";

export { IsolationError, assertSameRestaurant };

export type StaffContext = {
  userId: string;
  restaurantId: string;
  outletId: string | null;
  role: RestaurantRole;
  restaurantName: string;
  dataLabel: "SIMULATED" | "REAL" | "VERIFIED";
  verificationStatus: string;
  commissionBps: number;
};

async function resolvePartnerPhone(sql: Sql, userId: string): Promise<string> {
  const rawDigits = userId.replace(/^prt_/, "").replace(/\D/g, "");
  if (rawDigits.length >= 10) return rawDigits.slice(-10);
  try {
    const users = await sql<{ email: string | null }>`
      select email from "user" where id = ${userId} limit 1
    `;
    const email = users[0]?.email?.trim() ?? "";
    const match = email.match(/^(\d{10})@partner\./i);
    if (match?.[1]) return match[1];
  } catch {
    // Non-fatal when "user" table is absent in isolated unit schemas
  }
  return rawDigits;
}

export async function loadMemberships(
  sql: Sql,
  userId: string,
): Promise<StaffContext[]> {
  const cleanPhone = await resolvePartnerPhone(sql, userId);
  let rows: Array<{
    restaurant_id: string;
    outlet_id: string | null;
    role: string;
    restaurant_name: string;
    data_label: string;
    verification_status: string;
    commission_bps: number;
  }> = [];

  try {
    rows = await sql<{
      restaurant_id: string;
      outlet_id: string | null;
      role: string;
      restaurant_name: string;
      data_label: string;
      verification_status: string;
      commission_bps: number;
    }>`
      select s.restaurant_id, s.outlet_id, s.role,
             coalesce(nullif(r.display_name, ''), nullif(r.name, ''), 'Restaurant Operations Center') as restaurant_name,
             r.data_label, r.verification_status, r.commission_bps
      from restaurant_staff s
      join restaurants r on r.id = s.restaurant_id
      where (s.user_id = ${userId} or (length(${cleanPhone}) >= 10 and (s.user_id = ${cleanPhone} or s.user_id = ${'prt_' + cleanPhone})))
        and s.is_active = true
      union
      select r.id as restaurant_id, null as outlet_id, 'OWNER' as role,
             coalesce(nullif(r.display_name, ''), nullif(r.name, ''), 'Restaurant Operations Center') as restaurant_name,
             r.data_label, r.verification_status, r.commission_bps
      from restaurants r
      where r.owner_user_id = ${userId}
         or (length(${cleanPhone}) >= 10 and (
              r.owner_user_id = ${cleanPhone}
              or r.owner_user_id = ${'prt_' + cleanPhone}
              or r.phone = ${cleanPhone}
              or r.phone = ${'+91' + cleanPhone}
              or right(regexp_replace(coalesce(r.phone, ''), '\\D', '', 'g'), 10) = ${cleanPhone.slice(-10)}
            ))
      order by restaurant_id asc
    `;
  } catch {
    try {
      rows = await sql<{
        restaurant_id: string;
        outlet_id: string | null;
        role: string;
        restaurant_name: string;
        data_label: string;
        verification_status: string;
        commission_bps: number;
      }>`
        select r.id as restaurant_id, null as outlet_id, 'OWNER' as role,
               coalesce(nullif(r.display_name, ''), nullif(r.name, ''), 'Restaurant Operations Center') as restaurant_name,
               r.data_label, r.verification_status, r.commission_bps
        from restaurants r
        where r.owner_user_id = ${userId}
           or (length(${cleanPhone}) >= 10 and (
                r.owner_user_id = ${cleanPhone}
                or r.owner_user_id = ${'prt_' + cleanPhone}
                or r.phone = ${cleanPhone}
                or r.phone = ${'+91' + cleanPhone}
                or right(regexp_replace(coalesce(r.phone, ''), '\\D', '', 'g'), 10) = ${cleanPhone.slice(-10)}
              ))
      `;
    } catch {
      rows = [];
    }
  }

  const seen = new Set<string>();
  const results: StaffContext[] = [];
  for (const row of rows) {
    if (!isRestaurantRole(row.role)) continue;
    if (seen.has(row.restaurant_id)) continue;
    seen.add(row.restaurant_id);
    results.push({
      userId,
      restaurantId: row.restaurant_id,
      outletId: row.outlet_id,
      role: row.role as RestaurantRole,
      restaurantName: row.restaurant_name || "Restaurant Operations Center",
      dataLabel: (row.data_label as StaffContext["dataLabel"]) ?? "REAL",
      verificationStatus: row.verification_status,
      commissionBps: Number(row.commission_bps || 0),
    });
  }
  return results;
}

export async function requireRestaurant(
  sql: Sql,
  userId: string,
  restaurantId: string | undefined,
  permission: Permission,
): Promise<StaffContext> {
  const memberships = await loadMemberships(sql, userId);
  if (memberships.length === 0) {
    throw new IsolationError("No restaurant membership", 404);
  }
  const ctx = restaurantId
    ? memberships.find((m) => m.restaurantId === restaurantId)
    : memberships[0];
  if (!ctx) {
    throw new IsolationError("Restaurant not found for this user", 404);
  }
  assertCan(ctx.role, permission);
  return ctx;
}
