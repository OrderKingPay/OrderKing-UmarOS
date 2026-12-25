import crypto from "node:crypto";
import { getSql } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/verify.server";
import {
  ForbiddenError,
  resolvePermissions,
  type AccessContext,
} from "@/lib/orderking/rbac";
import { DEFAULT_ORG_ID, DEFAULT_SETTINGS, type PlatformSettings } from "@/lib/orderking/types";
import { seedIfNeeded } from "./seed.server";

function nid(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

export const FOUNDER_EMAILS = [
  'hmhabibullah9@gmail.com',
  'founder@orderking.app',
  'hasan@orderking.app',
  '9395065587@admin.orderkingpay.com',
  '9395065587@phone.orderkingpay.com',
  'orderking@ybl',
  '9395065587@ybl',
];

export async function getAdminRole(userId: string, email?: string | null): Promise<string | null> {
  const cleanEmail = (email || "").toLowerCase();
  const serviceUserId = process.env.ORDERKING_SERVICE_USER_ID?.trim();
  const isFounder =
    FOUNDER_EMAILS.includes(cleanEmail) ||
    cleanEmail.includes("9395065587") ||
    (Boolean(serviceUserId) && userId === serviceUserId) ||
    userId.includes("9395065587") ||
    (!process.env.DATABASE_URL && userId === "dev-user");
  if (isFounder) return "SUPER_ADMIN";

  try {
    const sql = await getSql();
    const rows = await sql<{ role_key: string; status: string }>`
      SELECT role_key, status FROM employees 
      WHERE user_id = ${userId} OR lower(email) = ${cleanEmail}
      LIMIT 1
    `;
    if (rows[0] && rows[0].status === "ACTIVE") {
      return rows[0].role_key.toUpperCase();
    }
  } catch (empErr) {
    console.warn("[AdminRBAC] employees lookup failed:", empErr);
  }

  try {
    const sql = await getSql();
    const userRows = await sql<{ role?: string }>`
      SELECT role FROM "user" WHERE id = ${userId} LIMIT 1
    `;
    if (userRows[0]?.role) {
      return String(userRows[0].role).toUpperCase();
    }
  } catch (userErr) {
    console.warn("[AdminRBAC] user role lookup failed:", userErr);
  }

  return null;
}

export async function isAuthorizedAdmin(
  userId: string,
  email?: string | null,
  allowedRoles: readonly string[] = ["SUPER_ADMIN", "FOUNDER", "ADMIN"],
): Promise<boolean> {
  const role = await getAdminRole(userId, email);
  return Boolean(role && allowedRoles.includes(role));
}

export type EmployeeRow = {
  id: string;
  org_id: string;
  user_id: string | null;
  email: string;
  name: string;
  role_key: string;
  custom_permissions_json: string | null;
  department: string;
  city_id: string | null;
  area_id: string | null;
  status: string;
  mfa_ready: number;
  access_expires_at: string | null;
  assumed_role_key: string | null;
  last_active_at: string | null;
  invited_by: string | null;
};

export type Workspace = {
  ctx: AccessContext;
  employee: EmployeeRow;
  email: string | null;
  displayName: string;
  dataMode: "SANDBOX" | "PRODUCTION";
  settings: PlatformSettings;
};

export async function appendAudit(input: {
  orgId: string;
  employeeId?: string | null;
  userId?: string | null;
  roleKey?: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  previous?: unknown;
  next?: unknown;
  reason?: string;
  ip?: string | null;
  userAgent?: string | null;
  // High-Performance Tier-1 Benchmark Geospatial Tracking Additions
  lat?: number | null;
  lng?: number | null;
  h3Index?: string | null;
  gpsAccuracy?: number | null;
}) {
  const sql = await getSql();
  await sql.query(
    `insert into audit_logs (
      id, org_id, employee_id, user_id, role_key, action, target_type, target_id,
      previous_json, new_json, reason, ip, user_agent, lat, lng, h3_index, gps_accuracy,
      entity, entity_id, actor_user_id, actor_role, metadata
    ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
    on conflict (id) do nothing`,
    [
      nid("aud"),
      input.orgId,
      input.employeeId ?? null,
      input.userId ?? null,
      input.roleKey ?? null,
      input.action,
      input.targetType ?? null,
      input.targetId ?? null,
      input.previous == null ? null : JSON.stringify(input.previous),
      input.next == null ? null : JSON.stringify(input.next),
      input.reason ?? null,
      input.ip ?? null,
      input.userAgent ?? null,
      input.lat ?? null,
      input.lng ?? null,
      input.h3Index ?? null,
      input.gpsAccuracy ?? null,
      input.targetType ?? "system",
      input.targetId ?? null,
      input.userId ?? null,
      input.roleKey ?? null,
      JSON.stringify({ previous: input.previous, next: input.next, reason: input.reason }),
    ],
  );
}

export async function loadSettings(orgId: string): Promise<PlatformSettings> {
  const sql = await getSql();
  const rows = await sql<{ settings_json: string }>`
    select settings_json from platform_settings where org_id = ${orgId}
  `;
  if (!rows[0]) return DEFAULT_SETTINGS;
  try {
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(rows[0].settings_json) as PlatformSettings) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function toCtx(row: EmployeeRow): AccessContext {
  const email = (row.email || "").toLowerCase();
  const userId = row.user_id || "";
  const serviceUserId = process.env.ORDERKING_SERVICE_USER_ID?.trim();
  const isFounder =
    FOUNDER_EMAILS.includes(email) ||
    email.includes("9395065587") ||
    (Boolean(serviceUserId) && userId === serviceUserId) ||
    userId.includes("9395065587") ||
    (!process.env.DATABASE_URL && userId === "dev-user");
  const forceRole = isFounder ? "SUPER_ADMIN" : row.role_key;
  const acting = row.assumed_role_key || forceRole;
  return {
    userId: row.user_id ?? "",
    employeeId: row.id,
    orgId: row.org_id,
    roleKey: forceRole,
    actingRoleKey: acting,
    permissions: Array.from(
      new Set([
        ...resolvePermissions(acting, row.custom_permissions_json),
        ...(forceRole === "SUPER_ADMIN" ? (["assume_role" as const] as const) : []),
      ])
    ),
    cityId: row.city_id,
    areaId: row.area_id,
    status: isFounder ? "ACTIVE" : row.status,
  };
}

export async function ensureWorkspace(
  userId: string,
  bearerToken?: string,
): Promise<Workspace> {
  const sql = await getSql();
  const session = await getSessionUser(bearerToken);
  const authUser = await sql<{ email: string | null; name: string | null }>`
    select email, name from "user" where id = ${userId} limit 1
  `;
  const email = (session?.email ?? authUser[0]?.email)?.toLowerCase() ?? null;
  const displayName = authUser[0]?.name || email?.split("@")[0] || "Operator";

  const serviceUserId = process.env.ORDERKING_SERVICE_USER_ID?.trim();
  const isFounder =
    (email && FOUNDER_EMAILS.includes(email)) ||
    (Boolean(serviceUserId) && userId === serviceUserId) ||
    userId.includes("9395065587") ||
    (!process.env.DATABASE_URL && userId === "dev-user");

  const byUser = await sql<EmployeeRow>`
    select * from employees where user_id = ${userId} limit 1
  `;
  let row = byUser[0];

  if (!row && email) {
    const invited = await sql<EmployeeRow>`
      select * from employees where lower(email) = ${email} limit 1
    `;
    if (invited[0] && (invited[0].status === "INVITED" || !invited[0].user_id)) {
      await sql`
        update employees
        set user_id = ${userId}, status = 'ACTIVE', role_key = ${isFounder ? "SUPER_ADMIN" : invited[0].role_key}, last_active_at = now()
        where id = ${invited[0].id}
      `;
      const claimed = await sql<EmployeeRow>`select * from employees where id = ${invited[0].id}`;
      row = claimed[0];
      await appendAudit({
        orgId: row!.org_id,
        employeeId: row!.id,
        userId,
        roleKey: row!.role_key,
        action: "employee.claimed_invite",
        targetType: "employee",
        targetId: row!.id,
      });
    }
  }

  if (row) {
    if (isFounder && (row.role_key !== "SUPER_ADMIN" || row.status !== "ACTIVE")) {
      await sql`
        update employees
        set status = 'ACTIVE', role_key = 'SUPER_ADMIN', last_active_at = now()
        where id = ${row.id}
      `;
      row.status = "ACTIVE";
      row.role_key = "SUPER_ADMIN";
    }
  } else if (isFounder) {
    const id = nid("emp");
    await sql.query(
      `insert into employees (
        id, org_id, user_id, email, name, role_key, department, status
      ) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        id,
        DEFAULT_ORG_ID,
        userId,
        email ?? `${userId}@admin.orderkingpay.com`,
        displayName,
        "SUPER_ADMIN",
        "Founders",
        "ACTIVE",
      ],
    );
    const created = await sql<EmployeeRow>`select * from employees where id = ${id}`;
    row = created[0];
    await appendAudit({
      orgId: DEFAULT_ORG_ID,
      employeeId: id,
      userId,
      roleKey: row!.role_key,
      action: "employee.bootstrap_super_admin",
      targetType: "employee",
      targetId: id,
    });
  } else {
    throw new ForbiddenError("Access denied: your account is not an invited HDmaster operator.");
  }

  if (!row) throw new ForbiddenError("Unable to resolve employee");

  if (row.status === "PENDING") {
    throw new ForbiddenError("Your account is pending approval by an administrator.");
  }

  if (row.access_expires_at && new Date(row.access_expires_at).getTime() < Date.now()) {
    throw new ForbiddenError("Access has expired");
  }

  await sql`update employees set last_active_at = now() where id = ${row.id}`;
  const recent = await sql<{ n: number }>`
    select count(*)::int as n from employee_logins
    where employee_id = ${row.id} and created_at > now() - interval '30 minutes'
  `;
  if ((recent[0]?.n ?? 0) === 0) {
    await sql.query(
      `insert into employee_logins (id, org_id, employee_id, user_id, event)
       values ($1,$2,$3,$4,'active')`,
      [nid("lg"), row.org_id, row.id, userId],
    );
  }

  const settings = await loadSettings(row.org_id);
  const meta = await sql<{ data_mode: string }>`
    select data_mode from workspace_meta where org_id = ${row.org_id}
  `;

  return {
    ctx: toCtx(row),
    employee: row,
    email,
    displayName: row.name,
    dataMode: (meta[0]?.data_mode as "SANDBOX" | "PRODUCTION") ?? "PRODUCTION",
    settings,
  };
}

export function scopedCity(ctx: AccessContext): string | null {
  return ctx.cityId;
}

export { nid };
