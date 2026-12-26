import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useState, useEffect, lazy, Suspense } from "react";
import { authMiddleware } from "@/lib/auth/middleware";
import { UserButton, RedirectToSignIn } from "@/lib/auth/gates";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import {
  Home,
  UtensilsCrossed,
  CreditCard,
  Plane,
  Briefcase,
  Bot,
  Palette,
  Plug,
  Bell,
  Settings,
  CheckCircle2,
  AlertCircle,
  Users,
  Store,
  Bike,
  Activity,
  RefreshCw,
  ArrowUpRight,
  FileCheck2,
  SlidersHorizontal,
  Sparkles,
  Search,
  Send,
  ShieldCheck,
  Save,
  Plus,
  Check,
  ChevronRight,
  ExternalLink,
  Layers,
  Globe,
  Clock,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Play,
  DollarSign,
  MapPin,
  Wrench,
} from "lucide-react";
import { createServerFn } from "@tanstack/react-start";
import { getSql } from "@/lib/db";
import { KingPayGlobalSettings } from "@/components/kingpay/KingPayGlobalSettings";
import { KingPayMasterSwitch } from "@/components/kingpay/KingPayMasterSwitch";
import { CentralPricingSwitch } from "@/components/pricing/CentralPricingSwitch";
import { WorldSkeleton } from "@/components/skeletons/world-skeleton";
import { PluginConnectors } from "@/components/dashboard/PluginConnectors";
import { LiveFounderProfitDashboard } from "@/components/dashboard/LiveFounderProfitDashboard";
import { CustomerAppUiSettings } from "@/components/dashboard/CustomerAppUiSettings";
import { AlgorithmSettings } from "@/components/dashboard/AlgorithmSettings";
import { B2BFranchiseOnboardingEngine } from "@/components/franchise/B2BFranchiseOnboardingEngine";
import { GigWorkerComplianceCenter } from "@/components/dashboard/GigWorkerComplianceCenter";
import { TravelPage } from "@/components/travel/TravelPage";
import { lazyWithRetry } from "@/lib/lazy-retry";
import { AdminErrorBoundary } from "@/components/error-boundary";
import { AppErrorComponent } from "@/lib/error-component";
import { UmarAiCommandBar } from "@/components/umar-ai/umar-ai-command-bar";
import {
  OrdersPage,
  OrderTable,
  RestaurantsPage,
  RidersPage,
  DispatchPage,
  SettlementsPage,
  FinancePage,
  EconomicsPage,
  CustomersPage,
  SupportEscalationsHub,
} from "@/components/command/pages";

const LazyDeliveryZoneMap = lazyWithRetry(
  () => import("@/components/dashboard/GlobalGodEyeMap").then((m) => ({ default: m.LiveDeliveryZoneMap })),
  "LiveDeliveryZoneMap"
);

function LiveMapSkeleton() {
  return (
    <div className="w-full rounded-2xl bg-slate-900 border border-slate-800 p-8 flex flex-col items-center justify-center text-center animate-pulse min-h-[360px]">
      <div className="h-9 w-9 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin mb-3" />
      <p className="text-xs font-bold uppercase tracking-wider text-emerald-400">
        Loading Live Delivery Zone Map...
      </p>
      <p className="text-xs text-slate-400 mt-1">
        Connecting to PostgreSQL zone coordinates
      </p>
    </div>
  );
}

function WorldSuspenseShield({
  worldTitle,
  emoji,
}: {
  worldTitle: string;
  emoji: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="w-full rounded-2xl bg-white border border-slate-200 p-8 shadow-xs flex flex-col items-center justify-center text-center min-h-[300px] animate-pulse space-y-3"
    >
      <div className="h-12 w-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-2xl shadow-xs">
        {emoji}
      </div>
      <div>
        <p className="text-xs font-black uppercase tracking-wider text-emerald-700">
          Loading {worldTitle}...
        </p>
        <p className="text-xs text-slate-500 mt-1">
          Connecting to PostgreSQL database
        </p>
      </div>
      <div className="flex items-center gap-2 pt-1">
        <span className="h-2 w-2 rounded-full bg-emerald-500" />
        <span className="text-[11px] font-bold text-slate-600">
          Umar OS Active
        </span>
      </div>
    </div>
  );
}

// ============================================================================
// 1. REAL POSTGRESQL SERVER FUNCTIONS
// ============================================================================

export interface PendingRestaurantRow {
  id: string;
  name: string;
  status: string;
  city?: string;
}

export interface RestaurantRow {
  id: string;
  name: string;
  status: string;
}

export interface RiderRow {
  id: string;
  name: string;
  status: string;
}

export interface OrderRow {
  id: string;
  status: string;
  total_amount?: number | string;
}

async function loadPlatformSettingBag(sql: any): Promise<Record<string, any>> {
  const result: Record<string, any> = {};
  try {
    const bagRows = await sql<{ settings_json: any }>`
      SELECT settings_json FROM platform_settings WHERE org_id = 'org_orderking' LIMIT 1
    `;
    if (bagRows && bagRows.length > 0 && bagRows[0].settings_json) {
      const parsed =
        typeof bagRows[0].settings_json === "string"
          ? JSON.parse(bagRows[0].settings_json)
          : bagRows[0].settings_json;
      if (parsed && typeof parsed === "object") {
        Object.assign(result, parsed);
      }
    }
  } catch (err) {
    console.warn("[HDmaster] Failed to read platform_settings bag:", err);
  }

  try {
    const rows = await sql<{ key: string; value: any }>`
      SELECT key, value FROM public.umar_os_config WHERE key IS NOT NULL
    `;
    for (const r of rows || []) {
      if (r.key && r.value) {
        result[r.key] =
          typeof r.value === "string" ? JSON.parse(r.value) : r.value;
      }
    }
  } catch (err) {
    const code = typeof err === "object" && err !== null && "code" in err ? String((err as { code?: unknown }).code) : "";
    if (code !== "42P01") {
      console.warn("[HDmaster] Failed to read umar_os_config:", err);
    }
  }

  return result;
}

async function savePlatformSettingBag(
  sql: any,
  key: string,
  value: any,
): Promise<void> {
  try {
    const existing = await sql<{ settings_json: any }>`
      SELECT settings_json FROM platform_settings WHERE org_id = 'org_orderking' LIMIT 1
    `;
    let bag: Record<string, any> = {};
    if (existing && existing.length > 0 && existing[0].settings_json) {
      bag =
        typeof existing[0].settings_json === "string"
          ? JSON.parse(existing[0].settings_json)
          : existing[0].settings_json;
    }
    bag[key] = value;
    const bagStr = JSON.stringify(bag);

    await sql`
      INSERT INTO platform_settings (org_id, settings_json, updated_at)
      VALUES ('org_orderking', ${bagStr}, NOW())
      ON CONFLICT (org_id)
      DO UPDATE SET settings_json = EXCLUDED.settings_json, updated_at = NOW()
    `;
  } catch (err) {
    console.error("[HDmaster] Failed to save platform_settings bag:", err);
    throw err;
  }

  try {
    const jsonPayload = JSON.stringify(value || {});
    await sql`
      INSERT INTO public.umar_os_config (key, value, updated_at)
      VALUES (${key}, ${jsonPayload}::jsonb, NOW())
      ON CONFLICT (key)
      DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
    `;
  } catch (err) {
    const code = typeof err === "object" && err !== null && "code" in err ? String((err as { code?: unknown }).code) : "";
    if (code !== "42P01") {
      console.warn("[HDmaster] Failed to sync umar_os_config:", err);
    }
  }
}

export const getUmarOSStats = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    let userCount = 0;
    let restCount = 0;
    let riderCount = 0;
    let orderCount = 0;
    let pendingRestaurants: PendingRestaurantRow[] = [];
    let recentRestaurants: RestaurantRow[] = [];
    let recentRiders: RiderRow[] = [];
    let recentOrders: OrderRow[] = [];
    let recentAuditLogs: Array<{ id: string; text: string; time: string }> = [];
    let savedSettings: Record<string, Record<string, any>> = {};

    try {
      const sql = await getSql();

      // Guard with timeout to ensure route never stalls on 2G/3G mobile networks
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Stats query timeout on slow 2G/3G connection")), 10000)
      );

      // Concurrent execution: dispatch all queries in parallel (Zero Waterfall)
      const parallelQueries = Promise.allSettled([
        loadPlatformSettingBag(sql),
        sql<{ count: number }>`SELECT COUNT(*)::int as count FROM profiles`,
        sql<{ count: number }>`SELECT COUNT(*)::int as count FROM restaurants`,
        sql<{ count: number }>`SELECT COUNT(*)::int as count FROM riders`,
        sql<{ count: number }>`SELECT COUNT(*)::int as count FROM orders`,
        sql<PendingRestaurantRow>`SELECT id, name, status FROM restaurants WHERE status = 'PENDING' OR verification_status = 'UNDER_REVIEW' LIMIT 10`,
        sql<RestaurantRow>`SELECT id, name, status FROM restaurants ORDER BY id DESC LIMIT 10`,
        sql<RiderRow>`SELECT id, coalesce(full_name, id) as name, status FROM riders ORDER BY id DESC LIMIT 10`,
        sql<OrderRow>`SELECT id, status FROM orders ORDER BY id DESC LIMIT 10`,
        sql<{ id: string; action: string; target_type: string | null; target_id: string | null; reason: string | null; created_at: string }>`SELECT id, action, target_type, target_id, reason, created_at FROM audit_logs ORDER BY created_at DESC LIMIT 20`,
      ]);

      const [
        settingsRes,
        usersRes,
        restsRes,
        ridersRes,
        ordersRes,
        pendingRes,
        recentRestsRes,
        recentRidersRes,
        recentOrdersRes,
        auditLogsRes,
      ] = await Promise.race([parallelQueries, timeoutPromise]);

      if (settingsRes.status === "fulfilled" && settingsRes.value) {
        savedSettings = settingsRes.value;
      }
      if (usersRes.status === "fulfilled" && usersRes.value?.[0]) {
        userCount = Number(usersRes.value[0].count || 0);
      }
      if (restsRes.status === "fulfilled" && restsRes.value?.[0]) {
        restCount = Number(restsRes.value[0].count || 0);
      }
      if (ridersRes.status === "fulfilled" && ridersRes.value?.[0]) {
        riderCount = Number(ridersRes.value[0].count || 0);
      }
      if (ordersRes.status === "fulfilled" && ordersRes.value?.[0]) {
        orderCount = Number(ordersRes.value[0].count || 0);
      }
      if (pendingRes.status === "fulfilled" && Array.isArray(pendingRes.value)) {
        pendingRestaurants = pendingRes.value;
      }
      if (recentRestsRes.status === "fulfilled" && Array.isArray(recentRestsRes.value)) {
        recentRestaurants = recentRestsRes.value;
      }
      if (recentRidersRes.status === "fulfilled" && Array.isArray(recentRidersRes.value)) {
        recentRiders = recentRidersRes.value;
      }
      if (recentOrdersRes.status === "fulfilled" && Array.isArray(recentOrdersRes.value)) {
        recentOrders = recentOrdersRes.value;
      }
      if (auditLogsRes.status === "fulfilled" && Array.isArray(auditLogsRes.value)) {
        recentAuditLogs = auditLogsRes.value.map((row) => ({
          id: row.id,
          text: `${row.action}${row.target_type ? ` (${row.target_type}:${row.target_id || ""})` : ""}${row.reason ? ` — ${row.reason}` : ""}`,
          time: row.created_at ? new Date(row.created_at).toLocaleString("en-IN") : "",
        }));
      }
    } catch (_dbErr) {
      // Gracefully return zero-initialized state when DATABASE_URL is not configured or network times out
    }

    return {
      users: Number(userCount),
      restaurants: Number(restCount),
      riders: Number(riderCount),
      todayOrders: Number(orderCount),
      pendingRestaurants,
      recentRestaurants,
      recentRiders,
      recentOrders,
      recentAuditLogs,
      savedSettings,
    };
  }
);

export type WorldId =
  | "home"
  | "orderking"
  | "kingpay"
  | "travel"
  | "b2b"
  | "umarai"
  | "design"
  | "connections"
  | "alerts"
  | "settings";

export const saveUmarOsSettingsFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { worldId: string; settings: Record<string, any> }) => d)
  .handler(async ({ context, data }) => {
    const savedAt = new Date().toISOString();
    const { ensureWorkspace, appendAudit } = await import("@/lib/orderking/server/workspace.server");
    const { requirePermission } = await import("@/lib/orderking/rbac");
    const ws = await ensureWorkspace(context.userId);
    requirePermission(ws.ctx, "manage_platform_settings");

    const sql = await getSql();
    await savePlatformSettingBag(sql, data.worldId, data.settings);

    await appendAudit({
      orgId: ws.ctx.orgId,
      employeeId: ws.ctx.employeeId,
      userId: ws.ctx.userId,
      roleKey: ws.ctx.actingRoleKey,
      action: "platform_settings.updated",
      targetType: "world_settings",
      targetId: data.worldId,
      next: data.settings,
      reason: `Umar OS setting update for world ${data.worldId}`,
    });

    return {
      ok: true,
      worldId: data.worldId,
      savedAt,
    };
  });

export const approveRestaurantFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { restaurantId: string }) => d)
  .handler(async ({ context, data }) => {
    const updatedAt = new Date().toISOString();
    const { ensureWorkspace, appendAudit, nid } = await import("@/lib/orderking/server/workspace.server");
    const { requirePermission } = await import("@/lib/orderking/rbac");
    const { resolveRestaurantCityAndZone } = await import("@/lib/orderking/server/queries.server");
    const ws = await ensureWorkspace(context.userId);
    requirePermission(ws.ctx, "approve_restaurants");

    const sql = await getSql();
    const rRows = await sql<{
      id: string;
      name: string;
      address: string;
      city: string;
      service_area: string;
      city_id: string | null;
      zone_id: string | null;
      lat: number;
      lng: number;
      phone: string;
      fssai_number: string;
      commission_bps: number;
    }>`
      SELECT id, name, address, city, service_area, city_id, zone_id, lat, lng, phone, fssai_number, commission_bps
      FROM restaurants
      WHERE id = ${data.restaurantId}
      LIMIT 1
    `;
    const rRow = rRows[0];
    if (!rRow) throw new Error("Restaurant not found");

    const rLat = typeof rRow.lat === "number" ? rRow.lat : parseFloat(String(rRow.lat ?? ""));
    const rLng = typeof rRow.lng === "number" ? rRow.lng : parseFloat(String(rRow.lng ?? ""));
    const hasValidRestCoords = !Number.isNaN(rLat) && !Number.isNaN(rLng) && rLat >= 6 && rLat <= 38 && rLng >= 68 && rLng <= 98;

    const existingOutlets = await sql<{ id: string; zone_id: string | null; lat: number; lng: number }>`
      SELECT id, zone_id, lat, lng FROM restaurant_outlets WHERE restaurant_id = ${data.restaurantId}
    `;
    const loc = await resolveRestaurantCityAndZone(
      sql,
      rRow,
      existingOutlets,
      hasValidRestCoords ? rLat : null,
      hasValidRestCoords ? rLng : null,
    );

    if (existingOutlets.length === 0) {
      if (!hasValidRestCoords) {
        throw new Error(`Cannot activate restaurant "${rRow.name || data.restaurantId}" without valid geographic coordinates (lat: 6..38, lng: 68..98).`);
      }
      if (!loc.zoneId) {
        throw new Error("Cannot activate restaurant: no service_zones configured in system.");
      }
      const outletId = nid("outl");
      const areaLabel = rRow.city || loc.cityName || loc.cityId || "Main Area";
      await sql`
        INSERT INTO restaurant_outlets (
          id, restaurant_id, zone_id, name, address_line, area, lat, lng, phone, fssai_number, data_label, open_override, active, commission_bps
        ) VALUES (
          ${outletId}, ${data.restaurantId}, ${loc.zoneId}, ${rRow.name || "Main Outlet"},
          ${rRow.address || "Main Road"}, ${areaLabel}, ${rLat}, ${rLng},
          ${rRow.phone || null}, ${rRow.fssai_number || null}, 'REAL', true, true, ${rRow.commission_bps ?? 1500}
        )
      `;
    } else {
      let anyValid = false;
      for (const outl of existingOutlets) {
        const oLat = typeof outl.lat === "number" ? outl.lat : parseFloat(String(outl.lat ?? ""));
        const oLng = typeof outl.lng === "number" ? outl.lng : parseFloat(String(outl.lng ?? ""));
        if (!Number.isNaN(oLat) && !Number.isNaN(oLng) && oLat >= 6 && oLat <= 38 && oLng >= 68 && oLng <= 98) {
          anyValid = true;
        } else if (hasValidRestCoords) {
          await sql`UPDATE restaurant_outlets SET lat = ${rLat}, lng = ${rLng} WHERE id = ${outl.id}`;
          anyValid = true;
        }
      }
      if (!anyValid && !hasValidRestCoords) {
        throw new Error(`Cannot activate restaurant "${rRow.name || data.restaurantId}": outlet lacks valid geographic coordinates (lat: 6..38, lng: 68..98).`);
      }
      await sql`
        UPDATE restaurant_outlets
        SET active = true,
            data_label = 'REAL',
            zone_id = COALESCE(NULLIF(zone_id, ''), ${loc.zoneId || null})
        WHERE restaurant_id = ${data.restaurantId}
      `;
    }

    await sql`
      UPDATE restaurants
      SET status = 'ACTIVE',
          verification_status = 'VERIFIED',
          active = true,
          kyc_status = 'VERIFIED',
          data_label = 'REAL',
          data_mode = 'LIVE',
          city_id = COALESCE(NULLIF(city_id, ''), ${loc.cityId || null}),
          zone_id = COALESCE(NULLIF(zone_id, ''), ${loc.zoneId || null})
      WHERE id = ${data.restaurantId}
    `;

    await appendAudit({
      orgId: ws.ctx.orgId,
      employeeId: ws.ctx.employeeId,
      userId: ws.ctx.userId,
      roleKey: ws.ctx.actingRoleKey,
      action: "restaurant.approved",
      targetType: "restaurant",
      targetId: data.restaurantId,
      reason: "Merchant onboarding approval verified by Umar OS operator",
      next: { status: "ACTIVE", verification_status: "VERIFIED" },
    });

    return {
      ok: true,
      restaurantId: data.restaurantId,
      updatedAt,
    };
  });

export interface UmarAiActionResult {
  reply: string;
  appliedAction?: {
    type:
      | "SETTINGS_UPDATED"
      | "RESTAURANTS_APPROVED"
      | "ALERT_CREATED"
      | "ECONOMICS_CALCULATED"
      | "IMAGE_GENERATED"
      | "VIDEO_GENERATED"
      | "ADVISORY";
    detail: string;
    targetWorld?: WorldId;
    updatedSettings?: Record<string, any>;
  };
  liveCounts: {
    users: number;
    restaurants: number;
    riders: number;
    orders: number;
  };
  imageUrls?: string[];
  videoUrl?: string;
  timestamp: string;
}

export const runUmarAiActionFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { prompt: string; activeWorldId?: WorldId }) => d)
  .handler(async ({ context, data }): Promise<UmarAiActionResult> => {
    const { ensureWorkspace, appendAudit } = await import("@/lib/orderking/server/workspace.server");
    const ws = await ensureWorkspace(context.userId);
    if (
      ws.ctx.roleKey !== "SUPER_ADMIN" &&
      ws.ctx.actingRoleKey !== "SUPER_ADMIN" &&
      ws.ctx.actingRoleKey !== "FOUNDER" &&
      !ws.ctx.permissions.includes("access_CEO_dashboard")
    ) {
      throw new Error("FORBIDDEN: Founder or Super Admin access required.");
    }

    const prompt = (data?.prompt || "").trim();
    const lower = prompt.toLowerCase();
    const timestamp = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });

    let userCount = 0;
    let restCount = 0;
    let riderCount = 0;
    let orderCount = 0;
    let sql: any = null;

    try {
      sql = await getSql();
      const userRes = await sql<{ count: number }>`SELECT COUNT(*) FROM profiles`;
      userCount = Number(userRes?.[0]?.count || 0);
      const restRes = await sql<{ count: number }>`
        SELECT COUNT(*) FROM restaurants
        WHERE UPPER(COALESCE(data_mode, 'REAL')) != 'SIMULATED'
          AND UPPER(COALESCE(data_label, 'REAL')) != 'SIMULATED'
      `;
      restCount = Number(restRes?.[0]?.count || 0);
      const riderRes = await sql<{ count: number }>`
        SELECT COUNT(*) FROM riders
        WHERE UPPER(COALESCE(data_mode, 'REAL')) != 'SIMULATED'
          AND UPPER(COALESCE(data_label, 'REAL')) != 'SIMULATED'
      `;
      riderCount = Number(riderRes?.[0]?.count || 0);
      const orderRes = await sql<{ count: number }>`
        SELECT COUNT(*) FROM orders
        WHERE UPPER(COALESCE(data_mode, 'REAL')) != 'SIMULATED'
          AND UPPER(COALESCE(data_label, 'REAL')) != 'SIMULATED'
      `;
      orderCount = Number(orderRes?.[0]?.count || 0);
    } catch (err) {
      console.warn("[UmarAI] Failed to load live entity counts:", err);
    }

    const liveCounts = {
      users: userCount,
      restaurants: restCount,
      riders: riderCount,
      orders: orderCount,
    };

    // 1. ACTION: APPROVE PENDING RESTAURANTS IN POSTGRESQL (ONLY IF COORDINATES VALID)
    if (
      lower.includes("approve") &&
      (lower.includes("restaurant") ||
        lower.includes("kitchen") ||
        lower.includes("all") ||
        lower.includes("pending"))
    ) {
      let approvedCount = 0;
      let skippedNoCoords = 0;
      let names: string[] = [];
      if (sql) {
        try {
          const pending = (await sql<{ id: string; name: string; lat: number | null; lng: number | null }>`
            SELECT id, name, lat, lng FROM restaurants
            WHERE (status = 'PENDING' OR verification_status = 'UNDER_REVIEW')
              AND UPPER(COALESCE(data_mode, 'REAL')) != 'SIMULATED'
              AND UPPER(COALESCE(data_label, 'REAL')) != 'SIMULATED'
          `) || [];
          const eligible = pending.filter((p: { lat: number | null; lng: number | null }) => {
            const lat = Number(p.lat);
            const lng = Number(p.lng);
            return Number.isFinite(lat) && Number.isFinite(lng) && lat >= 6 && lat <= 38 && lng >= 68 && lng <= 98;
          });
          skippedNoCoords = pending.length - eligible.length;
          approvedCount = eligible.length;
          names = eligible.map((p: { name: string }) => p.name);
          if (eligible.length > 0) {
            const ids = eligible.map((p: { id: string }) => p.id);
            await sql`
              UPDATE restaurants
              SET status = 'ACTIVE',
                  verification_status = 'VERIFIED',
                  active = true,
                  data_label = 'REAL'
              WHERE id = ANY(${ids})
            `;
            await sql`
              UPDATE restaurant_outlets
              SET active = true,
                  data_label = 'REAL'
              WHERE restaurant_id = ANY(${ids})
            `;
            await appendAudit({
              orgId: ws.ctx.orgId,
              employeeId: ws.ctx.employeeId,
              userId: ws.ctx.userId,
              roleKey: ws.ctx.actingRoleKey,
              action: "restaurant.bulk_approved_via_umar_ai",
              targetType: "restaurants",
              targetId: ids.join(","),
              reason: prompt,
              next: { approvedCount, skippedNoCoords },
            });
          }
        } catch (err) {
          console.error("[UmarAI] Restaurant bulk approval failed:", err);
          throw new Error(err instanceof Error ? err.message : "Restaurant approval query failed");
        }
      }

      if (approvedCount > 0) {
        return {
          reply: `Approved ${approvedCount} pending restaurant partner(s) with verified coordinates (${names.slice(0, 3).join(", ")}${names.length > 3 ? "..." : ""}) in PostgreSQL.${skippedNoCoords > 0 ? ` Skipped ${skippedNoCoords} missing valid coordinates.` : ""}`,
          appliedAction: {
            type: "RESTAURANTS_APPROVED",
            detail: `Approved ${approvedCount} restaurant(s) in PostgreSQL`,
            targetWorld: "orderking",
          },
          liveCounts,
          timestamp,
        };
      } else {
        return {
          reply: skippedNoCoords > 0
            ? `Checked PostgreSQL: ${skippedNoCoords} pending restaurant(s) found, but skipped because they lack valid Indian GPS coordinates (lat 6..38, lng 68..98).`
            : `Checked PostgreSQL: 0 pending restaurants found in onboarding queue.`,
          appliedAction: {
            type: "ADVISORY",
            detail: skippedNoCoords > 0
              ? `${skippedNoCoords} pending restaurant(s) missing valid coordinates`
              : "0 pending restaurants found in PostgreSQL",
            targetWorld: "orderking",
          },
          liveCounts,
          timestamp,
        };
      }
    }

    // 2. ACTION: SET COMMISSION, DELIVERY FEE OR RAIN BONUS IN POSTGRESQL
    if (
      (lower.includes("commission") ||
        lower.includes("delivery fee") ||
        lower.includes("rain bonus") ||
        lower.includes("payout")) &&
      (lower.includes("set") ||
        lower.includes("change") ||
        lower.includes("update") ||
        lower.includes("to") ||
        lower.includes("%") ||
        lower.includes("₹"))
    ) {
      const commMatch = prompt.match(/(\d+(?:\.\d+)?)\s*%/);
      const feeMatch =
        prompt.match(
          /[₹rs\.]*\s*(\d+)(?:\s*(?:rs|inr|₹|delivery|fee))/i
        ) ||
        prompt.match(/(?:fee|delivery)\s*(?:to|is|=)?\s*[₹rs\.]*\s*(\d+)/i);
      const rainMatch =
        prompt.match(/(?:rain|bonus)\s*(?:to|is|=)?\s*[₹rs\.]*\s*(\d+)/i) ||
        prompt.match(/[₹rs\.]*\s*(\d+)\s*(?:rain|bonus)/i);

      const updatedComm = commMatch ? parseFloat(commMatch[1]) : null;
      const updatedFee = feeMatch ? parseInt(feeMatch[1], 10) : null;
      const updatedRain = rainMatch ? parseInt(rainMatch[1], 10) : null;

      if (sql) {
        try {
          if (updatedComm !== null && updatedComm >= 0 && updatedComm <= 40) {
            await savePlatformSettingBag(sql, "world_kingpay", {
              restaurantCommissionPct: updatedComm,
            });
          }
          if ((updatedFee !== null && updatedFee >= 0 && updatedFee <= 500) || (updatedRain !== null && updatedRain >= 0 && updatedRain <= 500)) {
            const patchObj: Record<string, any> = {};
            if (updatedFee !== null && updatedFee >= 0 && updatedFee <= 500) patchObj.baseDeliveryFeeInr = updatedFee;
            if (updatedRain !== null && updatedRain >= 0 && updatedRain <= 500) patchObj.rainBonusInr = updatedRain;
            await savePlatformSettingBag(sql, "world_orderking", patchObj);
          }
          await appendAudit({
            orgId: ws.ctx.orgId,
            employeeId: ws.ctx.employeeId,
            userId: ws.ctx.userId,
            roleKey: ws.ctx.actingRoleKey,
            action: "platform_settings.umar_ai_update",
            targetType: "world_settings",
            targetId: updatedComm !== null ? "world_kingpay" : "world_orderking",
            reason: prompt,
            next: { updatedComm, updatedFee, updatedRain },
          });
        } catch (err) {
          console.error("[UmarAI] Platform settings update failed:", err);
          throw new Error(err instanceof Error ? err.message : "Platform settings update failed");
        }
      }

      const summaryParts: string[] = [];
      if (updatedComm !== null)
        summaryParts.push(`restaurant commission to ${updatedComm}%`);
      if (updatedFee !== null)
        summaryParts.push(`base delivery fee to ₹${updatedFee}`);
      if (updatedRain !== null)
        summaryParts.push(`rider rain bonus to ₹${updatedRain}`);

      return {
        reply: `Done! I updated ${summaryParts.join(" and ")} in PostgreSQL. The changes are active across customer checkout, restaurant settlement, and rider dispatch.`,
        appliedAction: {
          type: "SETTINGS_UPDATED",
          detail: `Updated ${summaryParts.join(", ")}`,
          targetWorld: updatedComm !== null ? "kingpay" : "orderking",
          updatedSettings: {
            ...(updatedComm !== null
              ? { restaurantCommissionPct: updatedComm }
              : {}),
            ...(updatedFee !== null ? { baseDeliveryFeeInr: updatedFee } : {}),
            ...(updatedRain !== null ? { rainBonusInr: updatedRain } : {}),
          },
        },
        liveCounts,
        timestamp,
      };
    }

    // 3. ACTION: CALCULATE PROFIT & UNIT ECONOMICS WITH INTEGER-PAISE RIGOR
    if (
      lower.includes("calculate") ||
      lower.includes("profit") ||
      lower.includes("unit economic") ||
      lower.includes("margin") ||
      lower.includes("revenue")
    ) {
      const ordersMatch = prompt.match(/(\d+)\s*(?:orders|order|day|daily)/i);
      const aovMatch =
        prompt.match(/[₹rs\.]*\s*(\d+)\s*(?:aov|basket|avg)/i) ||
        prompt.match(/(?:aov|avg|basket)\s*(?:of|is|=)?\s*[₹rs\.]*\s*(\d+)/i);

      const dailyOrders = ordersMatch ? parseInt(ordersMatch[1], 10) : 300;
      const aov = aovMatch ? parseInt(aovMatch[1], 10) : 350;
      const commissionPct = 8;
      const platformFee = 5;
      const deliveryFee = 25;
      const riderPay = 30;

      const dailyGrossVolume = dailyOrders * aov;
      const monthlyGrossVolume = dailyGrossVolume * 30;

      const dailyCommission = Math.round(
        dailyGrossVolume * (commissionPct / 100)
      );
      const monthlyCommission = dailyCommission * 30;

      const dailyPlatformFees = dailyOrders * platformFee;
      const monthlyPlatformFees = dailyPlatformFees * 30;

      const dailyDeliveryCollected = dailyOrders * deliveryFee;
      const dailyRiderDisbursed = dailyOrders * riderPay;
      const deliverySubsidized = Math.max(
        0,
        dailyRiderDisbursed - dailyDeliveryCollected
      );

      const netDailyFounderProfit =
        dailyCommission + dailyPlatformFees - deliverySubsidized;
      const netMonthlyFounderProfit = netDailyFounderProfit * 30;

      const gstSec95 = Math.round(dailyGrossVolume * 0.05);
      const tds194O = Math.round(dailyGrossVolume * 0.001);

      return {
        reply: `Scenario Projection (NOT realized DB revenue) for ${dailyOrders} orders/day at ₹${aov} AOV:
| Projected Monthly GMV: ₹${monthlyGrossVolume.toLocaleString("en-IN")}
| Platform Commission (${commissionPct}%): ₹${monthlyCommission.toLocaleString("en-IN")}/month
| Platform Fees (₹${platformFee}/order): ₹${monthlyPlatformFees.toLocaleString("en-IN")}/month
| Delivery Cashflow: ₹${(dailyDeliveryCollected * 30).toLocaleString("en-IN")} collected vs ₹${(dailyRiderDisbursed * 30).toLocaleString("en-IN")} rider pay
| Statutory Taxes: ₹${(gstSec95 * 30).toLocaleString("en-IN")}/mo CGST Sec 9(5) (5%) + ₹${(tds194O * 30).toLocaleString("en-IN")}/mo TDS Sec 194-O (0.1%)
| Projected Monthly Net Margin: ₹${netMonthlyFounderProfit.toLocaleString("en-IN")}.`,
        appliedAction: {
          type: "ECONOMICS_CALCULATED",
          detail: `Net Founder Profit: ₹${netMonthlyFounderProfit.toLocaleString("en-IN")}/mo for ${dailyOrders} orders/day`,
          targetWorld: "kingpay",
        },
        liveCounts,
        timestamp,
      };
    }

    // 4. ACTION: LOG AN OPERATIONAL ALERT TO POSTGRESQL
    if (
      lower.includes("log alert") ||
      lower.includes("create alert") ||
      lower.includes("add alert") ||
      lower.includes("new alert")
    ) {
      let tier: "EMERGENCY" | "DANGER" | "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" =
        "HIGH";
      if (lower.includes("emergency")) tier = "EMERGENCY";
      else if (lower.includes("danger")) tier = "DANGER";
      else if (lower.includes("critical")) tier = "CRITICAL";
      else if (lower.includes("medium")) tier = "MEDIUM";
      else if (lower.includes("low")) tier = "LOW";

      const cleanTitle =
        prompt
          .replace(
            /(?:log|create|add|new)\s*(?:operational\s*)?alert\s*(?::|for|-)?\s*/i,
            ""
          )
          .trim() || "Operational check requested by Founder";

      const newAlert = {
        id: `custom-${Date.now()}`,
        tier,
        category: "UMAR AI Directive",
        title: cleanTitle,
        whatHappened: `Initiated via UMAR AI command: "${prompt}"`,
        recommendedAction: "Review and resolve in Action Center once complete.",
        actionButtonLabel: "Review",
        createdAt: "Just now",
        resolved: false,
      };

      if (sql) {
        try {
          const settings = await loadPlatformSettingBag(sql);
          const cur = settings.world_alerts_custom || { items: [] };
          const items = Array.isArray(cur.items)
            ? [newAlert, ...cur.items]
            : [newAlert];
          await savePlatformSettingBag(sql, "world_alerts_custom", {
            items,
            resolvedIds: cur.resolvedIds || [],
          });
        } catch (err) {
          console.error("[UmarAI] Operational alert save failed:", err);
          throw new Error(err instanceof Error ? err.message : "Operational alert persistence failed");
        }
      }

      return {
        reply: `Logged a ${tier} operational alert: "${cleanTitle}". It is recorded in your PostgreSQL database and visible in World 9 (Alerts).`,
        appliedAction: {
          type: "ALERT_CREATED",
          detail: `Logged ${tier} alert: ${cleanTitle}`,
          targetWorld: "alerts",
        },
        liveCounts,
        timestamp,
      };
    }

    // 5. ACTION: IMAGE GENERATION (GOOGLE IMAGEN 3)
    if (
      lower.includes("image") ||
      lower.includes("photo") ||
      lower.includes("picture") ||
      lower.includes("banner") ||
      lower.includes("photography") ||
      lower.includes("visual")
    ) {
      try {
        const { generateHyperRealisticImage } = await import(
          "@/lib/orderking/ai/multimodal-engine.server"
        );
        const imgRes = await generateHyperRealisticImage(prompt, {
          aspectRatio: "1:1",
          numberOfImages: 1,
        });

        if (imgRes.base64Images && imgRes.base64Images.length > 0) {
          const imageUrls = imgRes.base64Images.map(
            (b64) => `data:image/jpeg;base64,${b64}`
          );
          return {
            reply: `Generated photorealistic visual using Google Imagen 3 for: "${prompt}".`,
            appliedAction: {
              type: "IMAGE_GENERATED",
              detail: `Generated Imagen 3 visual for: "${prompt}"`,
              targetWorld: "umarai",
            },
            liveCounts,
            imageUrls,
            timestamp,
          };
        }
      } catch (err: any) {
        return {
          reply: `Google Imagen 3 Notice: ${
            err?.message ||
            "Please configure GEMINI_API_KEY in your environment to generate live photorealistic imagery."
          }`,
          appliedAction: {
            type: "ADVISORY",
            detail: "Imagen 3 requires GEMINI_API_KEY",
            targetWorld: "umarai",
          },
          liveCounts,
          timestamp,
        };
      }
    }

    // 6. ACTION: VIDEO GENERATION (GOOGLE VEO 2)
    if (
      lower.includes("video") ||
      lower.includes("clip") ||
      lower.includes("animation") ||
      lower.includes("motion")
    ) {
      try {
        const { submitVideoGenerationJob } = await import(
          "@/lib/orderking/ai/multimodal-engine.server"
        );
        const vidRes = await submitVideoGenerationJob({
          prompt,
          durationSeconds: 5,
          resolution: "720p",
        });

        if (vidRes.status === "failed") {
          return {
            reply: `Google Veo Notice: ${
              vidRes.error ||
              "Please configure GEMINI_API_KEY with Google Veo access to generate video clips."
            }`,
            appliedAction: {
              type: "ADVISORY",
              detail: "Veo requires GEMINI_API_KEY",
              targetWorld: "umarai",
            },
            liveCounts,
            timestamp,
          };
        }

        return {
          reply: `Initiated Google Veo video generation job (Job ID: ${vidRes.jobId}). Status: ${vidRes.status}.`,
          appliedAction: {
            type: "VIDEO_GENERATED",
            detail: `Veo job submitted: ${vidRes.jobId}`,
            targetWorld: "umarai",
          },
          liveCounts,
          videoUrl: vidRes.videoUrl,
          timestamp,
        };
      } catch (err: any) {
        return {
          reply: `Google Veo video error: ${err?.message || "Job initiation failed"}`,
          appliedAction: {
            type: "ADVISORY",
            detail: "Veo engine error",
            targetWorld: "umarai",
          },
          liveCounts,
          timestamp,
        };
      }
    }

    // 7. EXECUTIVE CONSULTING & INTELLIGENT DIRECTIVE VIA GEMINI FLASH
    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    if (apiKey) {
      try {
        const { GoogleGenAI } = await import("@google/genai");
        const ai = new GoogleGenAI({ apiKey });
        const aiRes = await ai.models.generateContent({
          model: "gemini-2.5-flash",
          contents: prompt,
          config: {
            systemInstruction: `You are Umar AI, the executive platform intelligence for OrderKing and KingPay. Answer directly, concisely, and practically. PostgreSQL platform statistics: ${liveCounts.restaurants} active restaurants, ${liveCounts.riders} active riders, ${liveCounts.users} users, ${liveCounts.orders} orders processed.`,
          },
        });
        const replyText = aiRes.text?.trim();
        if (replyText) {
          return {
            reply: replyText,
            appliedAction: {
              type: "ADVISORY",
              detail: "Executive response synthesized via Gemini Flash",
              targetWorld: "umarai",
            },
            liveCounts,
            timestamp,
          };
        }
      } catch (err) {
        console.warn("[UmarAI] Gemini advisory request failed, falling back to deterministic summary:", err);
      }
    }

    // 8. LIVE OPERATIONS & ENV CAPABILITY STATUS (POSTGRESQL + ENV)
    const gatewayStatus = [
      `SMS OTP: ${process.env.FAST2SMS_API_KEY || process.env.TWOFACTOR_API_KEY ? "Configured" : "Not configured"}`,
      `Razorpay Checkout: ${process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET ? "Configured" : "Key/Secret incomplete"}`,
      `RazorpayX Payouts: ${process.env.RAZORPAYX_ACCOUNT_NUMBER ? "Configured" : "Not configured"}`,
      `Gemini AI: ${process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY ? "Configured" : "Deterministic kernel active"}`,
    ].join(" | ");

    return {
      reply: `Platform State (PostgreSQL):
| Restaurants in DB: ${liveCounts.restaurants}
| Delivery Riders in DB: ${liveCounts.riders}
| Customer Profiles in DB: ${liveCounts.users}
| Total Orders in DB: ${liveCounts.orders}
| Gateway Diagnostics: ${gatewayStatus}

Available actions: approve pending restaurants, update commission/delivery fees/rain bonus, calculate unit economics, log alerts, or run /summary, /dispatch, /audit, /tech.`,
      appliedAction: {
        type: "ADVISORY",
        detail: "Live PostgreSQL and gateway status verified",
      },
      liveCounts,
      timestamp,
    };
  }
);

export const verifyUmarOsSessionFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    return { ok: true as const, userId: context.userId };
  });

export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: async () => {
    try {
      const res = await verifyUmarOsSessionFn();
      if (!res?.ok) throw redirect({ to: "/login" });
    } catch (err) {
      throw redirect({ to: "/login" });
    }
  },
  loader: async () => {
    try {
      return await getUmarOSStats();
    } catch (_err) {
      return {
        users: 0,
        restaurants: 0,
        riders: 0,
        todayOrders: 0,
        pendingRestaurants: [] as PendingRestaurantRow[],
        recentRestaurants: [] as RestaurantRow[],
        recentRiders: [] as RiderRow[],
        recentOrders: [] as OrderRow[],
        recentAuditLogs: [] as { id: string; text: string; time: string }[],
        savedSettings: {} as Record<string, Record<string, any>>,
      };
    }
  },
  component: UmarOSDashboard,
  pendingComponent: WorldSkeleton,
  errorComponent: AppErrorComponent,
});

// ============================================================================
// 2. 10 SEPARATED WORLDS CONFIGURATION
// ============================================================================

export interface WorldTab {
  id: string;
  label: string;
}

export interface WorldConfigField {
  key: string;
  label: string;
  type: "toggle" | "number" | "text" | "select";
  description: string;
  defaultValue: any;
  options?: string[];
  unit?: string;
}

export interface WorldDefinition {
  id: WorldId;
  number: number;
  navLabel: string;
  emoji: string;
  icon: any;
  title: string;
  explanation: string;
  tabs: WorldTab[];
  defaultSettings: Record<string, any>;
  settingsFields: WorldConfigField[];
}

const TEN_WORLDS: WorldDefinition[] = [
  {
    id: "home",
    number: 1,
    navLabel: "Home",
    emoji: "HQ",
    icon: Home,
    title: "Operations Overview",
    explanation:
      "Live operational statistics, partner approvals, and daily administrative actions.",
    tabs: [
      { id: "dashboard", label: "Overview" },
      { id: "worlds-map", label: "Ecosystem Directory" },
      { id: "checklist", label: "Daily Checklist" },
      { id: "legal", label: "Statutory & Tax Compliance" },
      { id: "settings", label: "Configuration" },
    ],
    defaultSettings: {
      platformLive: true,
      autoDailySummary: true,
      founderDisplayName: "Founder",
      primaryOperatingCity: "Pan-India",
      supportWhatsAppNumber: "+91-",
    },
    settingsFields: [
      {
        key: "platformLive",
        label: "Accept Live Customer Orders",
        type: "toggle",
        description: "Turn the entire OrderKing platform ON or OFF for orders.",
        defaultValue: true,
      },
      {
        key: "autoDailySummary",
        label: "Send Daily Morning Summary Alert",
        type: "toggle",
        description: "Show daily orders, payouts, and pending approvals on Home.",
        defaultValue: true,
      },
      {
        key: "founderDisplayName",
        label: "Founder Name on Dashboard",
        type: "text",
        description: "Name shown in executive reports and partner welcome notes.",
        defaultValue: "Founder",
      },
      {
        key: "primaryOperatingCity",
        label: "Primary Launch City / Region",
        type: "text",
        description: "Default city shown when opening delivery and partner views.",
        defaultValue: "Pan-India",
      },
    ],
  },
  {
    id: "orderking",
    number: 2,
    navLabel: "OrderKing",
    emoji: "FD",
    icon: UtensilsCrossed,
    title: "OrderKing Food Delivery",
    explanation:
      "Manage restaurant partners, delivery fleet, live order fulfillment, and dispatch zones.",
    tabs: [
      { id: "dashboard", label: "Overview" },
      { id: "orders", label: "Live Orders" },
      { id: "restaurants", label: "Restaurants & KYC" },
      { id: "riders", label: "Rider Fleet" },
      { id: "customers", label: "Customers" },
      { id: "dispatch", label: "Dispatch & Surge" },
      { id: "support", label: "Issues & Escalations" },
      { id: "settings", label: "Configuration" },
    ],
    defaultSettings: {
      baseDeliveryFeeInr: 25,
      freeDeliveryAboveInr: 199,
      riderPerOrderBasePayInr: 30,
      rainBonusInr: 15,
      dispatchAt80PercentPrep: true,
      zeroOnboardingFeeForRestaurants: true,
    },
    settingsFields: [
      {
        key: "baseDeliveryFeeInr",
        label: "Customer Base Delivery Fee (₹)",
        type: "number",
        unit: "₹",
        description: "Standard delivery fee charged on customer orders.",
        defaultValue: 25,
      },
      {
        key: "freeDeliveryAboveInr",
        label: "Free Delivery Minimum Order (₹)",
        type: "number",
        unit: "₹",
        description: "Orders above this amount get ₹0 delivery fee.",
        defaultValue: 199,
      },
      {
        key: "riderPerOrderBasePayInr",
        label: "Rider Base Payout Per Order (₹)",
        type: "number",
        unit: "₹",
        description: "Base payout floor to the delivery rider per completed trip.",
        defaultValue: 30,
      },
      {
        key: "rainBonusInr",
        label: "Rider Rain / Bad Weather Bonus (₹)",
        type: "number",
        unit: "₹",
        description: "Extra rider payout per order during rain.",
        defaultValue: 15,
      },
      {
        key: "dispatchAt80PercentPrep",
        label: "Smart Kitchen 80% Ready Rider Dispatch",
        type: "toggle",
        description:
          "Send riders when food is 80% ready so riders don't wait outside.",
        defaultValue: true,
      },
      {
        key: "zeroOnboardingFeeForRestaurants",
        label: "Zero Onboarding Fee for New Restaurants",
        type: "toggle",
        description: "Allow local restaurants to join with ₹0 setup cost.",
        defaultValue: true,
      },
    ],
  },
  {
    id: "kingpay",
    number: 3,
    navLabel: "KingPay",
    emoji: "KP",
    icon: CreditCard,
    title: "KingPay Fintech & Settlements",
    explanation:
      "Direct NPCI UPI, Soundbox terminals, RazorpayX payouts, double-entry ledger, and Section 9(5) CGST tax.",
    tabs: [
      { id: "dashboard", label: "Overview" },
      { id: "settlements", label: "Settlements & Payouts" },
      { id: "finance", label: "Statutory Tax & Ledger" },
      { id: "profit", label: "P&L & Escrow" },
      { id: "economics", label: "Unit Economics" },
      { id: "wallet-mdr", label: "Wallet & MDR" },
      { id: "master-switch", label: "Payout Controls" },
      { id: "commissions", label: "Commissions & Pricing" },
      { id: "settings", label: "Configuration" },
    ],
    defaultSettings: {
      instantT0Payouts: true,
      restaurantCommissionPct: 8,
      customerPlatformFeeInr: 5,
      autoGstSec95Split: true,
      autoTdsSec194OSplit: true,
      cashbackRewardPct: 2,
    },
    settingsFields: [
      {
        key: "restaurantCommissionPct",
        label: "Standard Restaurant Commission (%)",
        type: "number",
        unit: "%",
        description: "Fair platform commission charged on restaurant orders.",
        defaultValue: 8,
      },
      {
        key: "customerPlatformFeeInr",
        label: "Customer Platform Convenience Fee (₹)",
        type: "number",
        unit: "₹",
        description: "Flat fee shown transparently at customer checkout.",
        defaultValue: 5,
      },
      {
        key: "cashbackRewardPct",
        label: "King Pay Wallet Cashback (%)",
        type: "number",
        unit: "%",
        description: "Configured reward rate credited to customer King Pay wallet.",
        defaultValue: 2,
      },
      {
        key: "instantT0Payouts",
        label: "Same-Day (T+0) Partner Payouts",
        type: "toggle",
        description:
          "Settle restaurant and rider earnings on order delivery.",
        defaultValue: true,
      },
      {
        key: "autoGstSec95Split",
        label: "Auto-Isolate 5% GST (CGST Sec 9(5))",
        type: "toggle",
        description: "Automatically set aside 5% restaurant GST into tax bucket.",
        defaultValue: true,
      },
    ],
  },
  {
    id: "travel",
    number: 4,
    navLabel: "Travel",
    emoji: "TR",
    icon: Plane,
    title: "KingPay Travel & Services",
    explanation:
      "Flight, train, hotel, and bus bookings, PNR verification, and workforce learning modules.",
    tabs: [
      { id: "dashboard", label: "Overview" },
      { id: "travel-hub", label: "Travel Hub" },
      { id: "my-trips", label: "Bookings & PNR" },
      { id: "ai-tutor", label: "Training Modules" },
      { id: "jobs", label: "Partner & Rider Onboarding" },
      { id: "settings", label: "Configuration" },
    ],
    defaultSettings: {
      enableTravelTabInCustomerApp: true,
      enableAiTutorForRiders: true,
      enableLocalJobsBoard: true,
      flightAffiliateMarkupPct: 1.5,
      hotelAffiliateCommissionPct: 6,
      defaultTutorLanguage: "Hindi & English",
    },
    settingsFields: [
      {
        key: "enableTravelTabInCustomerApp",
        label: "Show Travel Hub in Customer App",
        type: "toggle",
        description: "Let customers search flights, hotels, trains, and buses.",
        defaultValue: true,
      },
      {
        key: "enableAiTutorForRiders",
        label: "Enable 10-Language AI Tutor for Riders & Youth",
        type: "toggle",
        description: "Free spoken English and skill lessons for riders & users.",
        defaultValue: true,
      },
      {
        key: "enableLocalJobsBoard",
        label: "Enable Local Delivery & Kitchen Jobs Board",
        type: "toggle",
        description: "Allow restaurants to post cook/helper jobs and hire riders.",
        defaultValue: true,
      },
      {
        key: "hotelAffiliateCommissionPct",
        label: "Expected Hotel Affiliate Partner Share (%)",
        type: "number",
        unit: "%",
        description: "Target affiliate commission percentage on hotel bookings.",
        defaultValue: 6,
      },
    ],
  },
  {
    id: "b2b",
    number: 5,
    navLabel: "B2B & CRM",
    emoji: "B2B",
    icon: Briefcase,
    title: "B2B Franchise & CRM",
    explanation:
      "City franchise onboarding, restaurant software subscriptions, and commercial lead pipeline.",
    tabs: [
      { id: "dashboard", label: "Overview" },
      { id: "sales-deck", label: "Sales & ROI Calculator" },
      { id: "franchise", label: "Franchise Onboarding" },
      { id: "crm-pipeline", label: "CRM Pipeline" },
      { id: "settings", label: "Configuration" },
    ],
    defaultSettings: {
      monthlySaasFeeInr: 1999,
      cityFranchiseRevenueSharePct: 30,
      enableSelfServeFranchiseApply: true,
      autoAssignCrmFollowUp: true,
    },
    settingsFields: [
      {
        key: "monthlySaasFeeInr",
        label: "B2B Restaurant SaaS Monthly Plan (₹)",
        type: "number",
        unit: "₹",
        description: "Flat monthly SaaS subscription for direct B2B partners.",
        defaultValue: 1999,
      },
      {
        key: "cityFranchiseRevenueSharePct",
        label: "City Franchise Partner Share (%)",
        type: "number",
        unit: "%",
        description: "Net local margin share for city franchise operators.",
        defaultValue: 30,
      },
      {
        key: "enableSelfServeFranchiseApply",
        label: "Allow Online Franchise Applications",
        type: "toggle",
        description: "Accept new city franchise inquiries directly into CRM.",
        defaultValue: true,
      },
      {
        key: "autoAssignCrmFollowUp",
        label: "Auto-Schedule 24h Lead Follow-Up Reminder",
        type: "toggle",
        description: "Remind sales team to call every new B2B lead within 24 hours.",
        defaultValue: true,
      },
    ],
  },
  {
    id: "umarai",
    number: 6,
    navLabel: "AI Ops",
    emoji: "AI",
    icon: Bot,
    title: "AI Operations",
    explanation:
      "Operational queries, automated tools, and approvals.",
    tabs: [
      { id: "dashboard", label: "Overview" },
      { id: "ask-ai", label: "AI Console" },
      { id: "teams", label: "Specialist Teams" },
      { id: "benchmarks", label: "Model Benchmarks" },
      { id: "settings", label: "Configuration" },
    ],
    defaultSettings: {
      aiRequireFounderApprovalAboveInr: 500,
      enableVoiceCommandsInHindiEnglish: true,
      enableMenuPhotoAutoOcr: true,
      preferredAiMode: "Balanced (Fast & Low Cost)",
    },
    settingsFields: [
      {
        key: "aiRequireFounderApprovalAboveInr",
        label: "Require Founder Approval Above Refund (₹)",
        type: "number",
        unit: "₹",
        description:
          "Any refund or payout above this ₹ amount requires your manual click.",
        defaultValue: 500,
      },
      {
        key: "enableVoiceCommandsInHindiEnglish",
        label: "Enable 10-Language Voice Assistance",
        type: "toggle",
        description: "Allow partners and riders to use spoken voice help.",
        defaultValue: true,
      },
      {
        key: "enableMenuPhotoAutoOcr",
        label: "AI Menu Photo-to-Catalog Scanner",
        type: "toggle",
        description:
          "Let restaurants upload a paper menu photo to create digital items.",
        defaultValue: true,
      },
      {
        key: "preferredAiMode",
        label: "Default AI Routing Mode",
        type: "select",
        options: [
          "Balanced (Fast & Low Cost)",
          "Highest Accuracy",
          "Lowest Token Cost",
        ],
        description: "Choose how UMAR AI picks models for daily tasks.",
        defaultValue: "Balanced (Fast & Low Cost)",
      },
    ],
  },
  {
    id: "design",
    number: 7,
    navLabel: "App Design",
    emoji: "UI",
    icon: Palette,
    title: "App Design & CMS",
    explanation:
      "Customer app branding, promotional banners, visual assets, and content publishing.",
    tabs: [
      { id: "dashboard", label: "Overview" },
      { id: "app-look", label: "Theme & Styles" },
      { id: "banners", label: "Banners & Promos" },
      { id: "app-builder", label: "App Studio" },
      { id: "design-studio", label: "Design Studio" },
      { id: "media-studio", label: "Media Studio" },
      { id: "social-studio", label: "Social Publishing" },
      { id: "settings", label: "Configuration" },
    ],
    defaultSettings: {
      customerAppTheme: "OrderKing Emerald & Gold",
      showVegNonVegFilterBadge: true,
      showLiveOrderPrepTimer: true,
      promoBannerHeadline: "Fresh Food Delivered Directly From Verified Kitchens",
    },
    settingsFields: [
      {
        key: "customerAppTheme",
        label: "Customer App Color Theme",
        type: "select",
        options: [
          "OrderKing Emerald & Gold",
          "Classic Crimson",
          "Midnight Dark",
          "Clean Daylight White",
        ],
        description: "Primary brand theme shown across the Customer App.",
        defaultValue: "OrderKing Emerald & Gold",
      },
      {
        key: "promoBannerHeadline",
        label: "Top Home Banner Text",
        type: "text",
        description: "Main announcement bar text at the top of the Customer App.",
        defaultValue: "Fresh Food Delivered Directly From Verified Kitchens",
      },
      {
        key: "showVegNonVegFilterBadge",
        label: "Strict Pure-Veg & Non-Veg Green/Red Badges",
        type: "toggle",
        description: "Show clear FSSAI green/brown dietary symbols on every dish.",
        defaultValue: true,
      },
      {
        key: "showLiveOrderPrepTimer",
        label: "Show Live Kitchen Prep Timer to Customer",
        type: "toggle",
        description: "Display real kitchen preparation progress on order screen.",
        defaultValue: true,
      },
    ],
  },
  {
    id: "connections",
    number: 8,
    navLabel: "Connections",
    emoji: "API",
    icon: Plug,
    title: "API Connectors & Telematics",
    explanation:
      "Payment gateways, SMS OTP providers, AI credentials, and geofence delivery zones.",
    tabs: [
      { id: "dashboard", label: "Overview" },
      { id: "plugins", label: "API Gateways & Keys" },
      { id: "map-zones", label: "Delivery Zones & Map" },
      { id: "settings", label: "Configuration" },
    ],
    defaultSettings: {
      primaryPaymentGateway: "UPI & Nodal Split Rail",
      otpChannelPriority: "WhatsApp First, SMS Backup",
      maxDeliveryRadiusKm: 7,
      enableCustomerPhoneMasking: true,
    },
    settingsFields: [
      {
        key: "primaryPaymentGateway",
        label: "Primary Payment Gateway",
        type: "select",
        options: [
          "UPI & Nodal Split Rail",
          "Razorpay Route",
          "Cashfree Easy Split",
          "Paytm Merchant",
        ],
        description: "Default payment processor for customer checkouts.",
        defaultValue: "UPI & Nodal Split Rail",
      },
      {
        key: "otpChannelPriority",
        label: "Login OTP Delivery Priority",
        type: "select",
        options: [
          "WhatsApp First, SMS Backup",
          "SMS Only (DLT Registered)",
          "WhatsApp Only",
        ],
        description: "How customers and riders receive their 6-digit login OTP.",
        defaultValue: "WhatsApp First, SMS Backup",
      },
      {
        key: "maxDeliveryRadiusKm",
        label: "Default Restaurant Delivery Radius (km)",
        type: "number",
        unit: "km",
        description: "Maximum distance in kilometers for standard food delivery.",
        defaultValue: 7,
      },
      {
        key: "enableCustomerPhoneMasking",
        label: "Mask Customer Phone Numbers (DPDP Privacy)",
        type: "toggle",
        description:
          "Protect customer phone numbers during rider calls per DPDP Act.",
        defaultValue: true,
      },
    ],
  },
  {
    id: "alerts",
    number: 9,
    navLabel: "Alerts",
    emoji: "AL",
    icon: Bell,
    title: "Operations & Alerts Queue",
    explanation:
      "Operational alerts from PostgreSQL, partner protection policies, and incident resolution.",
    tabs: [
      { id: "dashboard", label: "Overview" },
      { id: "action-center", label: "Action Center" },
      { id: "create-alert", label: "Log Alert" },
      { id: "fair-policy", label: "Partner Protection" },
      { id: "settings", label: "Configuration" },
    ],
    defaultSettings: {
      zeroAutoSuspensionPolicy: true,
      fssaiRenewalGraceDays: 14,
      emergencySlaMinutes: 5,
      notifyFounderOnEmergency: true,
    },
    settingsFields: [
      {
        key: "zeroAutoSuspensionPolicy",
        label: "Never Auto-Block Restaurants or Riders Without Review",
        type: "toggle",
        description:
          "Send helpful advisories first instead of automatically blocking IDs.",
        defaultValue: true,
      },
      {
        key: "fssaiRenewalGraceDays",
        label: "FSSAI License Renewal Grace Period (Days)",
        type: "number",
        unit: "days",
        description:
          "Days given to upload a renewed FoSCoS receipt before pausing.",
        defaultValue: 14,
      },
      {
        key: "emergencySlaMinutes",
        label: "Emergency Alert Response Target (Minutes)",
        type: "number",
        unit: "min",
        description: "Target response time for Priority Emergency alerts.",
        defaultValue: 5,
      },
      {
        key: "notifyFounderOnEmergency",
        label: "Show Banner on Emergency / Critical Alerts",
        type: "toggle",
        description: "Highlight urgent alerts at the top of the Action Center.",
        defaultValue: true,
      },
    ],
  },
  {
    id: "settings",
    number: 10,
    navLabel: "Settings",
    emoji: "SET",
    icon: Settings,
    title: "Platform Settings & Governance",
    explanation:
      "Platform configurations, regional languages, session activity, and audit logs.",
    tabs: [
      { id: "dashboard", label: "Overview" },
      { id: "all-worlds", label: "Global Settings" },
      { id: "languages", label: "Languages & Voice" },
      { id: "activity-log", label: "Activity & Audit Log" },
      { id: "settings", label: "Configuration" },
    ],
    defaultSettings: {
      defaultPlatformLanguage: "English + Hindi",
      enableAll23IndianLanguages: true,
      strictStatutoryTaxMode: true,
      autoBackupSettingsToPostgres: true,
    },
    settingsFields: [
      {
        key: "defaultPlatformLanguage",
        label: "Default Platform Language",
        type: "select",
        options: [
          "English + Hindi",
          "English (India)",
          "Hindi (हिन्दी)",
          "Bengali (বাংলা)",
          "Tamil (தமிழ்)",
          "Telugu (తెలుగు)",
          "Marathi (मराठी)",
          "Gujarati (ગુજરાતી)",
          "Kannada (ಕನ್ನಡ)",
          "Malayalam (മലയാളം)",
        ],
        description: "Primary language used across partner and rider apps.",
        defaultValue: "English + Hindi",
      },
      {
        key: "enableAll23IndianLanguages",
        label: "Enable All 10 Indian Benchmark Languages",
        type: "toggle",
        description: "Allow riders and customers to switch to any of 10 benchmark languages.",
        defaultValue: true,
      },
      {
        key: "strictStatutoryTaxMode",
        label: "Enforce Indian GST Sec 9(5) & TDS Sec 194-O Compliance",
        type: "toggle",
        description: "Keep all tax invoices and payout splits 100% GST compliant.",
        defaultValue: true,
      },
      {
        key: "autoBackupSettingsToPostgres",
        label: "Save All Customizations to PostgreSQL Database",
        type: "toggle",
        description: "Persist every setting change in `platform_settings` table.",
        defaultValue: true,
      },
    ],
  },
];

export const SUB_CATEGORY_TABS: Record<WorldId, string[]> = {
  home: ["dashboard", "worlds-map", "checklist", "legal", "settings"],
  orderking: [
    "dashboard",
    "orders",
    "restaurants",
    "riders",
    "customers",
    "dispatch",
    "support",
    "settings",
  ],
  kingpay: [
    "dashboard",
    "settlements",
    "finance",
    "profit",
    "economics",
    "wallet-mdr",
    "master-switch",
    "commissions",
    "settings",
  ],
  travel: [
    "dashboard",
    "travel-hub",
    "my-trips",
    "ai-tutor",
    "jobs",
    "settings",
  ],
  b2b: ["dashboard", "sales-deck", "franchise", "crm-pipeline", "settings"],
  umarai: ["dashboard", "ask-ai", "teams", "benchmarks", "settings"],
  design: [
    "dashboard",
    "app-look",
    "banners",
    "app-builder",
    "design-studio",
    "media-studio",
    "social-studio",
    "settings",
  ],
  connections: ["dashboard", "plugins", "map-zones", "settings"],
  alerts: [
    "dashboard",
    "action-center",
    "create-alert",
    "fair-policy",
    "settings",
  ],
  settings: [
    "dashboard",
    "all-worlds",
    "languages",
    "activity-log",
    "settings",
  ],
};

export const DEFAULT_WORLD_TAB: Record<WorldId, string> = {
  home: "dashboard",
  orderking: "dashboard",
  kingpay: "dashboard",
  travel: "travel-hub",
  b2b: "dashboard",
  umarai: "dashboard",
  design: "dashboard",
  connections: "dashboard",
  alerts: "dashboard",
  settings: "dashboard",
};

// ============================================================================
// 3. REAL DATA structures FOR ALERTS, B2B CRM & SPECIALIST TEAMS
// ============================================================================

export type AlertTier =
  | "EMERGENCY"
  | "DANGER"
  | "CRITICAL"
  | "HIGH"
  | "MEDIUM"
  | "LOW";

export interface RealOperationalAlert {
  id: string;
  tier: AlertTier;
  category: string;
  title: string;
  whatHappened: string;
  recommendedAction: string;
  actionButtonLabel: string;
  targetWorld?: WorldId;
  targetTab?: string;
  createdAt: string;
  resolved: boolean;
}

export interface B2BCrmLead {
  id: string;
  businessName: string;
  city: string;
  contactPerson: string;
  stage: string;
  monthlyVolumeEst: string;
  createdAt: string;
}

const CRM_15_STAGES = [
  "1. New Inquiry",
  "2. Discovery Call",
  "3. ROI Calculator Shared",
  "4. Demo Completed",
  "5. FSSAI & GST Verified",
  "6. Commercial Proposal",
  "7. Territory Mapped",
  "8. Agreement Sent",
  "9. Agreement Signed",
  "10. Menu & Catalog Setup",
  "11. King Pay Escrow Linked",
  "12. Staff & KDS Trained",
  "13. Rider Fleet Synced",
  "14. Soft Launch Live",
  "15. Active Partner (Scaling)",
];

const SIXTEEN_SPECIALIST_TEAMS = [
  {
    id: "team-01",
    name: "Team 1: Customer Ordering & Transparent Checkout",
    role: "Zero hidden menu markups, clear GST & delivery fee breakdown.",
    worldId: "orderking" as WorldId,
    tabId: "orders",
  },
  {
    id: "team-02",
    name: "Team 2: Restaurant Partner KDS & Menu Onboarding",
    role: "Fast menu digitization, thermal printer sync, and ₹0 onboarding fee.",
    worldId: "orderking" as WorldId,
    tabId: "restaurants",
  },
  {
    id: "team-03",
    name: "Team 3: Delivery Rider Dispatch & Rain Fairness",
    role: "80% food-ready dispatch so riders don't wait unpaid at restaurants.",
    worldId: "orderking" as WorldId,
    tabId: "riders",
  },
  {
    id: "team-04",
    name: "Team 4: King Pay T+0 Split Payouts & Wallet",
    role: "Split settlement to restaurants and riders upon delivery.",
    worldId: "kingpay" as WorldId,
    tabId: "profit",
  },
  {
    id: "team-05",
    name: "Team 5: Statutory Tax Engine (CGST Sec 9(5) & TDS 194-O)",
    role: "Automatic 5% restaurant GST and 0.1% TDS calculation and filing.",
    worldId: "kingpay" as WorldId,
    tabId: "commissions",
  },
  {
    id: "team-06",
    name: "Team 6: Operations Console",
    role: "Central operations console, live metrics, and PostgreSQL settings.",
    worldId: "home" as WorldId,
    tabId: "dashboard",
  },
  {
    id: "team-07",
    name: "Team 7: Travel Affiliate Hub (Flights, Hotels, Trains & Buses)",
    role: "Travel booking affiliate engine inside the customer app.",
    worldId: "travel" as WorldId,
    tabId: "travel-hub",
  },
  {
    id: "team-08",
    name: "Team 8: 10-Language AI Tutor & Skill Academy",
    role: "Spoken English and delivery/hospitality training across 10 Indian benchmark languages.",
    worldId: "travel" as WorldId,
    tabId: "ai-tutor",
  },
  {
    id: "team-09",
    name: "Team 9: Partner & Rider Onboarding Board",
    role: "Direct zero-fee onboarding for independent delivery riders and merchant kitchens.",
    worldId: "travel" as WorldId,
    tabId: "jobs",
  },
  {
    id: "team-10",
    name: "Team 10: B2B SaaS Sales Deck & ROI Calculator",
    role: "Models multi-unit restaurant margin and platform commission economics.",
    worldId: "b2b" as WorldId,
    tabId: "sales-deck",
  },
  {
    id: "team-11",
    name: "Team 11: City Franchise Territory & 15-Stage CRM",
    role: "Tracks city franchise partners from first call to active launch.",
    worldId: "b2b" as WorldId,
    tabId: "crm-pipeline",
  },
  {
    id: "team-12",
    name: "Team 12: Customer App Theme & Banner CMS",
    role: "Updates customer app colors, festival banners, and announcements live.",
    worldId: "design" as WorldId,
    tabId: "app-look",
  },
  {
    id: "team-13",
    name: "Team 13: Customer App SDUI Layout & Visual Studio",
    role: "Configures storefront sections, typography, colors, and component layout.",
    worldId: "design" as WorldId,
    tabId: "design-studio",
  },
  {
    id: "team-14",
    name: "Team 14: Payment, WhatsApp OTP & AI Key Connectors",
    role: "Manages Razorpay/UPI keys, WhatsApp OTPs, and AI provider switches.",
    worldId: "connections" as WorldId,
    tabId: "plugins",
  },
  {
    id: "team-15",
    name: "Team 15: Live Delivery Zone & Geospatial Map",
    role: "Monitors active city delivery zones, weather surge, and rider coverage.",
    worldId: "connections" as WorldId,
    tabId: "map-zones",
  },
  {
    id: "team-16",
    name: "Team 16: 6-Tier Alerts & Fair Partner Protection",
    role: "Real database alerts with zero arbitrary account blocking.",
    worldId: "alerts" as WorldId,
    tabId: "action-center",
  },
];

const INDIAN_10_LANGUAGES_LIST = [
  "English (India)",
  "Hindi (हिन्दी)",
  "Bengali (বাংলা)",
  "Gujarati (ગુજરાતી)",
  "Kannada (ಕನ್ನಡ)",
  "Malayalam (മലയാളം)",
  "Marathi (मराठी)",
  "Punjabi (ਪੰਜਾਬੀ)",
  "Tamil (தமிழ்)",
  "Telugu (తెలుగు)",
];

const INDIAN_23_LANGUAGES_LIST = [
  ...INDIAN_10_LANGUAGES_LIST,
  "Assamese (অসমীয়া)",
  "Bodo (बड़ो)",
  "Dogri (डोगरी)",
  "Kashmiri (कॉशुर)",
  "Konkani (कोंकणी)",
  "Maithili (मैथिली)",
  "Manipuri (মৈতৈলোন্)",
  "Nepali (नेपाली)",
  "Odia (ଓଡ଼ିଆ)",
  "Sanskrit (संस्कृतम्)",
  "Santali (ᱥᱟᱱᱛᱟᱲᱤ)",
  "Sindhi (सिन्धी)",
  "Urdu (اردو)",
];

// ============================================================================
// 4. MAIN UMAR OS ENTERPRISE PLATFORM COMPONENT
// ============================================================================

function UmarOSDashboard() {
  const { user, isPending } = useCurrentUserState();
  const loaderData = Route.useLoaderData();

  // Active Business World (Default: OrderKing Food Delivery Console)
  const [activeWorldId, setActiveWorldId] = useState<WorldId>("orderking");

  // Active Sub-Category Tab per World (Guaranteed valid default for every World via DEFAULT_WORLD_TAB)
  const [activeTabs, setActiveTabs] = useState<Record<WorldId, string>>(
    () => ({ ...DEFAULT_WORLD_TAB })
  );

  // Merge default settings with real PostgreSQL saved settings
  const [worldSettings, setWorldSettings] = useState<
    Record<WorldId, Record<string, any>>
  >(() => {
    const initial: Record<string, Record<string, any>> = {};
    for (const w of TEN_WORLDS) {
      initial[w.id] = {
        ...w.defaultSettings,
        ...(loaderData?.savedSettings?.[`world_${w.id}`] || {}),
      };
    }
    return initial as Record<WorldId, Record<string, any>>;
  });

  // Save state feedback
  const [savingWorldId, setSavingWorldId] = useState<string | null>(null);
  const [saveBanner, setSaveBanner] = useState<{
    worldId: string;
    message: string;
    timestamp: string;
  } | null>(null);

  // Real restaurant approval state
  const [approvedIds, setApprovedIds] = useState<string[]>([]);
  const [approvingId, setApprovingId] = useState<string | null>(null);

  // Founder Checklist on Home World (Persisted in PostgreSQL `platform_settings` under `world_checklist`)
  const [checklistDone, setChecklistDone] = useState<Record<string, boolean>>(() => {
    const saved = loaderData?.savedSettings?.["world_checklist"];
    if (saved && typeof saved === "object") {
      return {
        review_db_counts: !!saved.review_db_counts,
        verify_commission_rate: !!saved.verify_commission_rate,
        check_payment_keys: !!saved.check_payment_keys,
        review_alerts: !!saved.review_alerts,
      };
    }
    return {
      review_db_counts: false,
      verify_commission_rate: false,
      check_payment_keys: false,
      review_alerts: false,
    };
  });

  // Custom Founder Alerts in World 9 (Saved to PostgreSQL `platform_settings` under `world_alerts_custom`)
  const [customAlerts, setCustomAlerts] = useState<RealOperationalAlert[]>(
    () => {
      const saved = loaderData?.savedSettings?.["world_alerts_custom"]?.items;
      return Array.isArray(saved) ? saved : [];
    }
  );
  const [resolvedSystemAlertIds, setResolvedSystemAlertIds] = useState<
    string[]
  >(() => {
    const saved = loaderData?.savedSettings?.["world_alerts_custom"]?.resolvedIds;
    return Array.isArray(saved) ? saved : [];
  });
  const [selectedAlertTierFilter, setSelectedAlertTierFilter] = useState<
    "ALL" | AlertTier
  >("ALL");

  // New Alert Form State
  const [newAlertTier, setNewAlertTier] = useState<AlertTier>("HIGH");
  const [newAlertCategory, setNewAlertCategory] = useState("OrderKing Delivery");
  const [newAlertTitle, setNewAlertTitle] = useState("");
  const [newAlertDetails, setNewAlertDetails] = useState("");
  const [newAlertAction, setNewAlertAction] = useState("");

  // B2B CRM Leads State (Saved to PostgreSQL `platform_settings` under `world_b2b_leads`)
  const [b2bLeads, setB2bLeads] = useState<B2BCrmLead[]>(() => {
    const saved = loaderData?.savedSettings?.["world_b2b_leads"]?.leads;
    return Array.isArray(saved) ? saved : [];
  });
  const [newLeadName, setNewLeadName] = useState("");
  const [newLeadCity, setNewLeadCity] = useState("");
  const [newLeadContact, setNewLeadContact] = useState("");
  const [newLeadStage, setNewLeadStage] = useState(CRM_15_STAGES[0]);

  // UMAR AI Executive Assistant & Voice State
  const [aiInput, setAiInput] = useState("");
  const [aiExecuting, setAiExecuting] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [aiHistory, setAiHistory] = useState<
    Array<{
      id: string;
      command: string;
      response: string;
      appliedAction?: any;
      imageUrls?: string[];
      videoUrl?: string;
      time: string;
    }>
  >(() => {
    const saved = loaderData?.savedSettings?.["world_umarai_commands"]?.history;
    return Array.isArray(saved) ? saved : [];
  });

  // World 4: Saved Travel Itineraries & Trips State (Persisted in PostgreSQL + localStorage)
  const [savedTrips, setSavedTrips] = useState<
    Array<{
      id: string;
      mode: string;
      pnr: string;
      passenger: string;
      date: string;
      route: string;
    }>
  >(() => {
    const fromDb = loaderData.savedSettings?.world_travel_trips?.items;
    if (Array.isArray(fromDb)) return fromDb;
    if (typeof window !== "undefined") {
      try {
        const raw = localStorage.getItem("orderking_saved_trips_v1");
        if (raw) return JSON.parse(raw);
      } catch (err) {
        console.warn("[HDmaster] Failed to parse cached saved trips:", err);
      }
    }
    return [];
  });
  const [newTripMode, setNewTripMode] = useState("Flight");
  const [newTripPnr, setNewTripPnr] = useState("");
  const [newTripPassenger, setNewTripPassenger] = useState("");
  const [newTripRoute, setNewTripRoute] = useState("");

  // World 4: Local Kitchen & Rider Jobs Board State (Persisted in PostgreSQL + localStorage)
  const [localJobs, setLocalJobs] = useState<
    Array<{
      id: string;
      title: string;
      salary: string;
      city: string;
      vacancies: number;
      postedDate: string;
    }>
  >(() => {
    const fromDb = loaderData.savedSettings?.world_local_jobs?.items;
    if (Array.isArray(fromDb)) return fromDb;
    if (typeof window !== "undefined") {
      try {
        const raw = localStorage.getItem("orderking_local_jobs_v1");
        if (raw) return JSON.parse(raw);
      } catch (err) {
        console.warn("[HDmaster] Failed to parse cached local jobs:", err);
      }
    }
    return [];
  });
  const [newJobTitle, setNewJobTitle] = useState("");
  const [newJobSalary, setNewJobSalary] = useState("");
  const [newJobCity, setNewJobCity] = useState("Sribhumi / Karimganj");
  const [newJobVacancies, setNewJobVacancies] = useState("5");

  // World 4: AI Tutor Interactive Audio & Completion State (Persisted in PostgreSQL)
  const [selectedTutorLang, setSelectedTutorLang] = useState("English");
  const [speakingLessonId, setSpeakingLessonId] = useState<string | null>(null);
  const [completedLessons, setCompletedLessons] = useState<string[]>(() => {
    const saved = loaderData?.savedSettings?.["world_tutor_lessons"]?.completed;
    return Array.isArray(saved) ? saved : [];
  });

  // Real PostgreSQL `audit_log` + live session activity feed
  const [activityLog, setActivityLog] = useState<
    Array<{ id: string; text: string; time: string }>
  >(() =>
    Array.isArray(loaderData.recentAuditLogs) ? loaderData.recentAuditLogs : []
  );

  // Hydrate any localStorage backups on client mount
  useEffect(() => {
    try {
      const localRaw = localStorage.getItem("umar_os_10_worlds_settings_v1");
      if (localRaw) {
        const parsed = JSON.parse(localRaw);
        setWorldSettings((prev) => {
          const next = { ...prev };
          for (const w of TEN_WORLDS) {
            if (parsed[w.id] && !loaderData?.savedSettings?.[`world_${w.id}`]) {
              next[w.id] = { ...next[w.id], ...parsed[w.id] };
            }
          }
          return next;
        });
      }
    } catch (err) {
      console.warn("[HDmaster] Failed to hydrate world settings from localStorage:", err);
    }
  }, []);

  const recordLog = (text: string) => {
    const time = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    setActivityLog((prev) => [
      { id: `log-${Date.now()}`, text, time },
      ...prev.slice(0, 29),
    ]);
  };

  // Switch World in Bottom Navigation Bar (Guarantees valid world and tab or fallback to dashboard)
  const selectWorld = (worldId: WorldId, tabId?: string) => {
    const validWorld: WorldId = TEN_WORLDS.some((w) => w.id === worldId)
      ? worldId
      : "home";
    setActiveWorldId(validWorld);
    const validTabs = SUB_CATEGORY_TABS[validWorld] || ["dashboard"];
    const targetDefault = DEFAULT_WORLD_TAB[validWorld] || (validWorld === "travel" ? "travel-hub" : "dashboard");
    const resolvedTab =
      validWorld === "travel" && (!tabId || tabId === "dashboard")
        ? "travel-hub"
        : tabId && validTabs.includes(tabId)
        ? tabId
        : activeTabs[validWorld] && validTabs.includes(activeTabs[validWorld])
        ? activeTabs[validWorld]
        : targetDefault;

    setActiveTabs((prev) => ({ ...prev, [validWorld]: resolvedTab }));
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  // Switch Sub-Category Tab inside current World (Guarantees valid tab for active world)
  const selectSubTab = (tabId: string) => {
    const currentActiveWorld: WorldId = TEN_WORLDS.some(
      (w) => w.id === activeWorldId
    )
      ? activeWorldId
      : "home";
    const validTabs = SUB_CATEGORY_TABS[currentActiveWorld] || ["dashboard"];
    const resolvedTab = validTabs.includes(tabId)
      ? tabId
      : DEFAULT_WORLD_TAB[currentActiveWorld] || "dashboard";
    setActiveTabs((prev) => ({ ...prev, [currentActiveWorld]: resolvedTab }));
  };

  // Update a single field in a World's settings state
  const updateField = (worldId: WorldId, key: string, value: any) => {
    setWorldSettings((prev) => ({
      ...prev,
      [worldId]: {
        ...prev[worldId],
        [key]: value,
      },
    }));
  };

  // Save a World's settings to PostgreSQL `platform_settings` + `localStorage`
  const handleSaveWorldSettings = async (worldId: WorldId) => {
    setSavingWorldId(worldId);
    const settingsToSave = worldSettings[worldId] || {};

    try {
      if (typeof window !== "undefined") {
        const nextAll = { ...worldSettings, [worldId]: settingsToSave };
        localStorage.setItem(
          "umar_os_10_worlds_settings_v1",
          JSON.stringify(nextAll)
        );
      }

      const res = await saveUmarOsSettingsFn({
        data: {
          worldId: `world_${worldId}`,
          settings: settingsToSave,
        },
      });

      const formattedTime = new Date(res.savedAt).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });

      setSaveBanner({
        worldId,
        message: `Saved ${
          TEN_WORLDS.find((w) => w.id === worldId)?.navLabel || worldId
        } settings to PostgreSQL database`,
        timestamp: formattedTime,
      });
      recordLog(
        `Saved ${worldId.toUpperCase()} settings to PostgreSQL (platform_settings).`
      );
    } catch (_err) {
      setSaveBanner({
        worldId,
        message: `Saved settings locally (PostgreSQL sync will retry)`,
        timestamp: new Date().toLocaleTimeString(),
      });
    } finally {
      setSavingWorldId(null);
    }
  };

  // Approve a pending restaurant in PostgreSQL (`UPDATE restaurants SET status = 'ACTIVE'`)
  const handleApproveRestaurant = async (rest: PendingRestaurantRow) => {
    setApprovingId(rest.id);
    try {
      await approveRestaurantFn({ data: { restaurantId: rest.id } });
      setApprovedIds((prev) => [...prev, rest.id]);
      recordLog(
        `Approved restaurant "${rest.name}" (status = ACTIVE in PostgreSQL).`
      );
    } catch (err) {
      recordLog(
        `Failed to approve restaurant "${rest.name}": ${err instanceof Error ? err.message : "Database error"}`
      );
    } finally {
      setApprovingId(null);
    }
  };

  // Build 100% REAL alerts derived from actual PostgreSQL counts + Founder's custom logged alerts
  const pendingUnapproved = (loaderData.pendingRestaurants || []).filter(
    (r) => !approvedIds.includes(r.id)
  );

  const realDatabaseAlerts: RealOperationalAlert[] = [];

  if (pendingUnapproved.length > 0) {
    realDatabaseAlerts.push({
      id: "db-pending-restaurants",
      tier: "HIGH",
      category: "Restaurant Onboarding",
      title: `${pendingUnapproved.length} Pending Restaurant Approval(s) in PostgreSQL`,
      whatHappened: `${pendingUnapproved
        .map((r) => r.name)
        .join(", ")} applied and is waiting for your approval to go live.`,
      recommendedAction:
        "Review and click Approve in the OrderKing Restaurants tab to set status = ACTIVE.",
      actionButtonLabel: "Open Restaurants & Approve",
      targetWorld: "orderking",
      targetTab: "restaurants",
      createdAt: "Live from PostgreSQL",
      resolved: resolvedSystemAlertIds.includes("db-pending-restaurants"),
    });
  }

  if (loaderData.restaurants === 0) {
    realDatabaseAlerts.push({
      id: "db-zero-restaurants",
      tier: "CRITICAL",
      category: "OrderKing Supply",
      title: "Action Needed: Onboard Your First Restaurant Partner",
      whatHappened:
        "PostgreSQL `restaurants` table currently has 0 active restaurants.",
      recommendedAction:
        "Invite your first local restaurant with ₹0 onboarding fee or open the Restaurants manager.",
      actionButtonLabel: "Go to OrderKing Restaurants",
      targetWorld: "orderking",
      targetTab: "restaurants",
      createdAt: "Live from PostgreSQL",
      resolved: resolvedSystemAlertIds.includes("db-zero-restaurants"),
    });
  }

  if (loaderData.riders === 0) {
    realDatabaseAlerts.push({
      id: "db-zero-riders",
      tier: "HIGH",
      category: "Rider Fleet",
      title: "Action Needed: Add Your First Delivery Rider",
      whatHappened:
        "PostgreSQL `riders` table currently has 0 verified delivery riders.",
      recommendedAction:
        "Onboard local delivery riders and configure per-order base payout in OrderKing.",
      actionButtonLabel: "Go to Riders Setup",
      targetWorld: "orderking",
      targetTab: "riders",
      createdAt: "Live from PostgreSQL",
      resolved: resolvedSystemAlertIds.includes("db-zero-riders"),
    });
  }

  if (loaderData.todayOrders === 0) {
    realDatabaseAlerts.push({
      id: "db-zero-orders",
      tier: "MEDIUM",
      category: "Live Orders",
      title: "0 Orders Recorded So Far — Ready for First Customer Order",
      whatHappened:
        "PostgreSQL `orders` table has 0 orders. Checkout and delivery pipelines are standing by.",
      recommendedAction:
        "Verify your Customer App banner and delivery fee settings to welcome your first orders.",
      actionButtonLabel: "Review OrderKing Dashboard",
      targetWorld: "orderking",
      targetTab: "dashboard",
      createdAt: "Live from PostgreSQL",
      resolved: resolvedSystemAlertIds.includes("db-zero-orders"),
    });
  }

  const allAlerts: RealOperationalAlert[] = [
    ...customAlerts,
    ...realDatabaseAlerts,
  ];
  const activeUnresolvedAlerts = allAlerts.filter((a) => !a.resolved);
  const filteredAlerts = allAlerts.filter((a) =>
    selectedAlertTierFilter === "ALL" ? true : a.tier === selectedAlertTierFilter
  );

  const handleResolveAlert = async (alertId: string) => {
    const nextResolved = Array.from(
      new Set([...resolvedSystemAlertIds, alertId])
    );
    const nextCustom = customAlerts.map((a) =>
      a.id === alertId ? { ...a, resolved: true } : a
    );
    setResolvedSystemAlertIds(nextResolved);
    setCustomAlerts(nextCustom);
    recordLog(`Marked alert "${alertId}" as resolved.`);
    try {
      await saveUmarOsSettingsFn({
        data: {
          worldId: "world_alerts_custom",
          settings: { items: nextCustom, resolvedIds: nextResolved },
        },
      });
    } catch (err) {
      console.warn("[HDmaster] Failed to persist alert resolution:", err);
      recordLog("Failed to save alert resolution to database.");
    }
  };

  const handleCreateCustomAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAlertTitle.trim()) return;
    const item: RealOperationalAlert = {
      id: `custom-${Date.now()}`,
      tier: newAlertTier,
      category: newAlertCategory,
      title: newAlertTitle.trim(),
      whatHappened:
        newAlertDetails.trim() || "Logged directly by Founder for action.",
      recommendedAction:
        newAlertAction.trim() || "Review and mark resolved once completed.",
      actionButtonLabel: "Mark Resolved",
      createdAt: new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      }),
      resolved: false,
    };
    const nextCustom = [item, ...customAlerts];
    setCustomAlerts(nextCustom);
    setNewAlertTitle("");
    setNewAlertDetails("");
    setNewAlertAction("");
    selectSubTab("action-center");
    recordLog(`Created new ${item.tier} alert: "${item.title}".`);
    try {
      await saveUmarOsSettingsFn({
        data: {
          worldId: "world_alerts_custom",
          settings: { items: nextCustom, resolvedIds: resolvedSystemAlertIds },
        },
      });
    } catch (err) {
      console.warn("[HDmaster] Failed to persist new alert:", err);
      recordLog(`Failed to persist alert "${item.title}" to database.`);
    }
  };

  // Add B2B Lead in World 5 (Saved to PostgreSQL)
  const handleAddB2bLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLeadName.trim()) return;
    const lead: B2BCrmLead = {
      id: `lead-${Date.now()}`,
      businessName: newLeadName.trim(),
      city: newLeadCity.trim() || "India",
      contactPerson: newLeadContact.trim() || "Owner",
      stage: newLeadStage,
      monthlyVolumeEst: "Direct Partner",
      createdAt: new Date().toLocaleDateString(),
    };
    const nextLeads = [lead, ...b2bLeads];
    setB2bLeads(nextLeads);
    setNewLeadName("");
    setNewLeadCity("");
    setNewLeadContact("");
    recordLog(`Added B2B Lead "${lead.businessName}" (${lead.stage}).`);
    try {
      await saveUmarOsSettingsFn({
        data: {
          worldId: "world_b2b_leads",
          settings: { leads: nextLeads },
        },
      });
    } catch (err) {
      console.warn("[HDmaster] Failed to persist new B2B lead:", err);
      recordLog(`Failed to persist B2B lead "${lead.businessName}" to database.`);
    }
  };

  const handleAdvanceLeadStage = async (leadId: string, nextStage: string) => {
    const nextLeads = b2bLeads.map((l) =>
      l.id === leadId ? { ...l, stage: nextStage } : l
    );
    setB2bLeads(nextLeads);
    try {
      await saveUmarOsSettingsFn({
        data: {
          worldId: "world_b2b_leads",
          settings: { leads: nextLeads },
        },
      });
    } catch (err) {
      console.warn("[HDmaster] Failed to update B2B lead stage:", err);
      recordLog("Failed to save B2B lead stage change to database.");
    }
  };

  // Execute genuine UMAR AI command with live PostgreSQL tool calling
  const handleRunAiCommand = async (commandText?: string) => {
    const text = (commandText ?? aiInput).trim();
    if (!text) return;

    setAiExecuting(true);
    if (!commandText) setAiInput("");

    try {
      const res = await runUmarAiActionFn({
        data: { prompt: text, activeWorldId },
      });

      const entry = {
        id: `ai-${Date.now()}`,
        command: text,
        response: res.reply,
        appliedAction: res.appliedAction,
        imageUrls: res.imageUrls,
        videoUrl: res.videoUrl,
        time: res.timestamp,
      };

      const nextHistory = [entry, ...aiHistory.slice(0, 19)];
      setAiHistory(nextHistory);

      // Apply live state changes to client UI
      if (res.appliedAction?.updatedSettings) {
        const targetWorld = (res.appliedAction.targetWorld || "kingpay") as WorldId;
        setWorldSettings((prev) => {
          const next = {
            ...prev,
            [targetWorld]: {
              ...prev[targetWorld],
              ...res.appliedAction!.updatedSettings,
            },
          };
          try {
            localStorage.setItem(
              "umar_os_10_worlds_settings_v1",
              JSON.stringify(next)
            );
          } catch (err) {
            console.warn("[HDmaster] Failed to cache world settings locally:", err);
          }
          return next;
        });
        recordLog(
          `UMAR AI applied settings to ${targetWorld}: ${res.appliedAction.detail}`
        );
      }

      if (res.appliedAction?.type === "RESTAURANTS_APPROVED") {
        setApprovedIds((prev) => [
          ...prev,
          ...pendingUnapproved.map((p) => p.id),
        ]);
        recordLog(`UMAR AI approved pending restaurants in PostgreSQL.`);
      }

      if (res.appliedAction?.type === "ALERT_CREATED") {
        recordLog(`UMAR AI created operational alert in PostgreSQL.`);
      }

      recordLog(`UMAR AI Directive executed: "${text}"`);

      // Auto-save history to PostgreSQL platform_settings
      try {
        await saveUmarOsSettingsFn({
          data: {
            worldId: "world_umarai_commands",
            settings: { history: nextHistory },
          },
        });
      } catch (err) {
        console.warn("[HDmaster] Failed to persist UMAR AI command history:", err);
        recordLog("Failed to persist UMAR AI command history to database.");
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "Failed to execute directive.";
      const failedEntry = {
        id: `ai-${Date.now()}`,
        command: text,
        response: `ERROR: ${errMsg}`,
        time: new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
      };
      setAiHistory([failedEntry, ...aiHistory.slice(0, 19)]);
      recordLog(`UMAR AI directive failed: ${errMsg}`);
    } finally {
      setAiExecuting(false);
    }
  };

  // Browser Speech-to-Text Voice Recognition
  const handleToggleVoiceInput = () => {
    if (typeof window === "undefined") return;
    const SpeechRec =
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      const msg = "Speech recognition is not supported in this browser; please type your command.";
      recordLog(msg);
      setSaveBanner({
        worldId: activeWorldId,
        message: msg,
        timestamp: new Date().toLocaleTimeString(),
      });
      return;
    }

    if (isListening) {
      setIsListening(false);
      return;
    }

    try {
      const recognition = new SpeechRec();
      recognition.lang = "en-IN";
      recognition.continuous = false;
      recognition.interimResults = false;

      recognition.onstart = () => setIsListening(true);
      recognition.onresult = (event: any) => {
        const transcript = event.results?.[0]?.[0]?.transcript;
        if (transcript) {
          setAiInput(transcript);
          handleRunAiCommand(transcript);
        }
      };
      recognition.onerror = () => setIsListening(false);
      recognition.onend = () => setIsListening(false);

      recognition.start();
    } catch (_e) {
      setIsListening(false);
    }
  };

  // Browser Text-to-Speech Voice Playback
  const handleSpeakText = (id: string, text: string) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    if (speakingId === id) {
      window.speechSynthesis.cancel();
      setSpeakingId(null);
      return;
    }

    window.speechSynthesis.cancel();
    const cleanText = text.replace(/[|\*\#]/g, "");
    const utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.rate = 1.0;
    utterance.pitch = 1.0;
    utterance.onend = () => setSpeakingId(null);
    utterance.onerror = () => setSpeakingId(null);
    setSpeakingId(id);
    window.speechSynthesis.speak(utterance);
  };

  // World 4: Add New Trip Reference
  const handleAddTrip = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTripPnr.trim() || !newTripRoute.trim()) return;
    const trip = {
      id: `trip-${Date.now()}`,
      mode: newTripMode,
      pnr: newTripPnr.trim().toUpperCase(),
      passenger: newTripPassenger.trim() || "Passenger",
      date: new Date().toLocaleDateString(),
      route: newTripRoute.trim(),
    };
    const next = [trip, ...savedTrips];
    setSavedTrips(next);
    setNewTripPnr("");
    setNewTripPassenger("");
    setNewTripRoute("");
    try {
      localStorage.setItem("orderking_saved_trips_v1", JSON.stringify(next));
    } catch (err) {
      console.warn("[HDmaster] Failed to cache saved trips locally:", err);
    }
    void saveUmarOsSettingsFn({
      data: {
        worldId: "world_travel_trips",
        settings: { items: next },
      },
    }).catch((err) => {
      console.warn("[HDmaster] Failed to persist saved trips:", err);
      recordLog("Failed to save travel booking reference to database.");
    });
    recordLog(`Saved travel booking reference: ${trip.pnr} (${trip.mode})`);
  };

  const handleDeleteTrip = (id: string) => {
    const next = savedTrips.filter((t) => t.id !== id);
    setSavedTrips(next);
    try {
      localStorage.setItem("orderking_saved_trips_v1", JSON.stringify(next));
    } catch (err) {
      console.warn("[HDmaster] Failed to update cached saved trips:", err);
    }
    void saveUmarOsSettingsFn({
      data: {
        worldId: "world_travel_trips",
        settings: { items: next },
      },
    }).catch((err) => {
      console.warn("[HDmaster] Failed to persist trip deletion:", err);
      recordLog("Failed to persist trip deletion to database.");
    });
  };

  // World 4: Post New Local Job
  const handlePostJob = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newJobTitle.trim() || !newJobSalary.trim()) return;
    const job = {
      id: `job-${Date.now()}`,
      title: newJobTitle.trim(),
      salary: newJobSalary.trim(),
      city: newJobCity.trim(),
      vacancies: Number(newJobVacancies) || 1,
      postedDate: "Just now",
    };
    const next = [job, ...localJobs];
    setLocalJobs(next);
    setNewJobTitle("");
    setNewJobSalary("");
    try {
      localStorage.setItem("orderking_local_jobs_v1", JSON.stringify(next));
    } catch (err) {
      console.warn("[HDmaster] Failed to cache local jobs locally:", err);
    }
    void saveUmarOsSettingsFn({
      data: {
        worldId: "world_local_jobs",
        settings: { items: next },
      },
    }).catch((err) => {
      console.warn("[HDmaster] Failed to persist local job:", err);
      recordLog("Failed to persist local job opening to database.");
    });
    recordLog(`Posted new partner/rider onboarding listing: ${job.title} (${job.city})`);
  };

  const handleDeleteJob = (id: string) => {
    const next = localJobs.filter((j) => j.id !== id);
    setLocalJobs(next);
    try {
      localStorage.setItem("orderking_local_jobs_v1", JSON.stringify(next));
    } catch (err) {
      console.warn("[HDmaster] Failed to update cached local jobs:", err);
    }
    void saveUmarOsSettingsFn({
      data: {
        worldId: "world_local_jobs",
        settings: { items: next },
      },
    }).catch((err) => {
      console.warn("[HDmaster] Failed to persist job deletion:", err);
      recordLog("Failed to persist job removal to database.");
    });
    recordLog("Removed job opening from board");
  };

  const TUTOR_LANG_TO_BCP47: Record<string, string> = {
    English: "en-IN",
    Hindi: "hi-IN",
    Bengali: "bn-IN",
    Assamese: "as-IN",
    Tamil: "ta-IN",
    Telugu: "te-IN",
    Marathi: "mr-IN",
    Gujarati: "gu-IN",
    Kannada: "kn-IN",
    Malayalam: "ml-IN",
  };

  const handleSpeakLesson = (lessonId: string, text: string) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    if (speakingLessonId === lessonId) {
      window.speechSynthesis.cancel();
      setSpeakingLessonId(null);
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    const targetBcp47 = TUTOR_LANG_TO_BCP47[selectedTutorLang] || "en-IN";
    utterance.lang = targetBcp47;
    const matchedVoice = window.speechSynthesis
      .getVoices()
      .find((v) => v.lang.toLowerCase().startsWith(targetBcp47.split("-")[0]));
    if (matchedVoice) utterance.voice = matchedVoice;
    utterance.rate = 0.95;
    utterance.pitch = 1.0;
    utterance.onend = () => setSpeakingLessonId(null);
    utterance.onerror = () => setSpeakingLessonId(null);
    setSpeakingLessonId(lessonId);
    window.speechSynthesis.speak(utterance);
    recordLog(`Playing audio lesson (${targetBcp47}): ${lessonId}`);
  };

  const handleToggleLessonComplete = (lessonId: string) => {
    setCompletedLessons((prev) => {
      const next = prev.includes(lessonId)
        ? prev.filter((id) => id !== lessonId)
        : [...prev, lessonId];
      void saveUmarOsSettingsFn({
        data: {
          worldId: "world_tutor_lessons",
          settings: { completed: next },
        },
      }).catch(() => {});
      return next;
    });
  };

  const safeActiveWorldId: WorldId = TEN_WORLDS.some((w) => w.id === activeWorldId)
    ? activeWorldId
    : "home";
  const currentWorld =
    TEN_WORLDS.find((w) => w.id === safeActiveWorldId) || TEN_WORLDS[0];
  const CurrentWorldIcon = currentWorld.icon || Home;
  const worldAllowedTabs = SUB_CATEGORY_TABS[safeActiveWorldId] || ["dashboard"];
  const rawTabId = activeTabs[safeActiveWorldId];
  const currentTabId =
    rawTabId && worldAllowedTabs.includes(rawTabId)
      ? rawTabId
      : DEFAULT_WORLD_TAB[safeActiveWorldId] || "dashboard";
  const currentSettings =
    worldSettings[safeActiveWorldId] || currentWorld.defaultSettings;

  if (isPending) {
    return <WorldSkeleton />;
  }

  if (!user) {
    return <RedirectToSignIn />;
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-28">
      {/* =====================================================================
          TOP COMPACT BAR: BRAND + LIVE DB STATUS + BUSINESS DOMAIN SWITCHER
      ===================================================================== */}
      <header className="sticky top-0 z-40 bg-slate-950 text-white border-b border-slate-800 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 py-2 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-xl bg-orange-500/20 border border-orange-500/40 flex items-center justify-center text-orange-400">
              <UtensilsCrossed className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-bold text-sm tracking-tight text-white">
                  OrderKing Operations
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                  {currentWorld.navLabel}
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                {loaderData?.restaurants ?? 0} Kitchens ·{" "}
                {loaderData?.riders ?? 0} Fleet · {loaderData?.users ?? 0} Customers ·{" "}
                {loaderData?.todayOrders ?? 0} Orders Today
              </p>
            </div>
          </div>

          {/* Core Operations Navigation */}
          <nav aria-label="Operations Navigation" className="flex items-center bg-slate-900 p-1 rounded-xl border border-slate-800 text-xs font-semibold gap-1 overflow-x-auto max-w-full">
            <button
              type="button"
              onClick={() => selectWorld("home", "dashboard")}
              className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                activeWorldId === "home"
                  ? "bg-emerald-600 text-white font-bold shadow-xs"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <Home className="h-3.5 w-3.5" />
              <span>Overview</span>
            </button>
            <button
              type="button"
              onClick={() => selectWorld("orderking", "orders")}
              className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                activeWorldId === "orderking" && currentTabId === "orders"
                  ? "bg-orange-600 text-white font-bold shadow-xs"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <UtensilsCrossed className="h-3.5 w-3.5" />
              <span>Live Orders</span>
            </button>
            <button
              type="button"
              onClick={() => selectWorld("orderking", "restaurants")}
              className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                activeWorldId === "orderking" && currentTabId === "restaurants"
                  ? "bg-orange-600 text-white font-bold shadow-xs"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <Store className="h-3.5 w-3.5" />
              <span>Restaurants</span>
              {pendingUnapproved.length > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[9px] bg-rose-500 text-white font-bold">
                  {pendingUnapproved.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => selectWorld("orderking", "riders")}
              className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                activeWorldId === "orderking" && currentTabId === "riders"
                  ? "bg-orange-600 text-white font-bold shadow-xs"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <Bike className="h-3.5 w-3.5" />
              <span>Delivery Fleet</span>
            </button>
            <button
              type="button"
              onClick={() => selectWorld("kingpay", "dashboard")}
              className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                activeWorldId === "kingpay"
                  ? "bg-emerald-600 text-white font-bold shadow-xs"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <CreditCard className="h-3.5 w-3.5" />
              <span>Settlements</span>
            </button>
            <button
              type="button"
              onClick={() => selectWorld("alerts", "action-center")}
              className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                activeWorldId === "alerts"
                  ? "bg-amber-600 text-white font-bold shadow-xs"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <Bell className="h-3.5 w-3.5" />
              <span>Alerts</span>
              {activeUnresolvedAlerts.length > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[9px] bg-rose-500 text-white font-bold">
                  {activeUnresolvedAlerts.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => selectWorld("settings", "dashboard")}
              className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                activeWorldId === "settings"
                  ? "bg-slate-700 text-white font-bold shadow-xs"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <Settings className="h-3.5 w-3.5" />
              <span>Settings</span>
            </button>
          </nav>

          <div className="flex items-center gap-2">
            <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-[11px] font-semibold text-emerald-400">
              <span className="size-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>PostgreSQL 17.6 Live</span>
            </div>
            <UserButton />
          </div>
        </div>
      </header>

      {/* =====================================================================
          MAIN ACTIVE WORLD VIEWPORT (ONLY 1 WORLD RENDERS AT A TIME!)
      ===================================================================== */}
      <main className="max-w-7xl mx-auto px-4 pt-5 space-y-5">
        {activeWorldId === "umarai" && <UmarAiCommandBar />}

        {/* Save confirmation toast banner */}
        {saveBanner && (
          <div className="rounded-xl bg-emerald-950 text-emerald-100 border border-emerald-700 px-4 py-3 flex items-center justify-between gap-3 shadow-sm">
            <div className="flex items-center gap-2 text-xs font-bold">
              <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
              <span>
                {saveBanner.message} at {saveBanner.timestamp}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSaveBanner(null)}
              className="text-[11px] font-bold text-emerald-300 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* SECTION HEADER: Real vector icon + Title + Subtitle */}
        <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-slate-900 text-emerald-400 flex items-center justify-center shrink-0 shadow-xs">
                <CurrentWorldIcon className="h-5 w-5" />
              </div>
              <div className="space-y-0.5">
                <h1 className="text-lg md:text-xl font-bold text-slate-900">
                  {currentWorld.title}
                </h1>
                <p className="text-xs text-slate-500">
                  {currentWorld.explanation}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => selectSubTab("dashboard")}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-colors ${
                  currentTabId === "dashboard"
                    ? "bg-slate-900 text-white border-slate-900"
                    : "bg-slate-100 hover:bg-slate-200 text-slate-800 border-slate-200"
                }`}
              >
                Dashboard
              </button>
              <button
                type="button"
                onClick={() => selectSubTab("settings")}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs transition-colors"
              >
                <span>Settings</span>
              </button>
            </div>
          </div>

          {/* SUB-CATEGORY PILL BAR */}
          <div className="mt-4 pt-4 border-t border-slate-100 flex items-center gap-2 overflow-x-auto pb-1">
            {currentWorld.tabs.map((tab) => {
              const active = currentTabId === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => selectSubTab(tab.id)}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all ${
                    active
                      ? "bg-slate-900 text-white shadow-xs"
                      : "bg-slate-100 hover:bg-slate-200 text-slate-700"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </section>

        {/* ===================================================================
            WORLD VIEWPORT STAGE: SMOOTH TRANSITION + LOCALIZED SUSPENSE SHIELD
        =================================================================== */}
        <AdminErrorBoundary
          key={`${safeActiveWorldId}-${currentTabId}`}
          sectionName={`${currentWorld.navLabel} World`}
        >
          <Suspense
            fallback={
              <WorldSuspenseShield
                worldTitle={`${currentWorld.navLabel} World`}
                emoji={currentWorld.emoji}
              />
            }
          >
            <div
              className="world-stage-transition space-y-5"
            >
            {/* ===================================================================
                TAB 1 OF EVERY WORLD: WORLD DASHBOARD (ACTIONS & RESULTS)
                - Box 1: Live Result (What is happening now)
                - Box 2: Action Needed (What to do next)
                - Box 3: Quick Settings & Customizations (Save to PostgreSQL)
            =================================================================== */}
        {currentTabId === "dashboard" && (
          <div className="space-y-5">
            {/* BOX 1: LIVE RESULT (What is happening now) */}
            <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <span className="text-[11px] font-black uppercase tracking-wider text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-md border border-emerald-200">
                    Overview
                  </span>
                  <h2 className="text-base font-black text-slate-900 mt-1.5">
                    {currentWorld.navLabel} Overview
                  </h2>
                </div>
                <span className="text-xs text-slate-500 font-medium">
                  Live Data
                </span>
              </div>

              {activeWorldId === "home" && (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <ResultMetricCard
                    label="Customers Registered"
                    value={String(loaderData.users)}
                    sub="Registered accounts"
                  />
                  <ResultMetricCard
                    label="Active Restaurants"
                    value={String(loaderData.restaurants)}
                    sub={`${pendingUnapproved.length} pending approval`}
                  />
                  <ResultMetricCard
                    label="Verified Delivery Riders"
                    value={String(loaderData.riders)}
                    sub="Active fleet"
                  />
                  <ResultMetricCard
                    label="Total Orders"
                    value={String(loaderData.todayOrders)}
                    sub="Today's orders"
                  />
                </div>
              )}

              {activeWorldId === "orderking" && (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <ResultMetricCard
                    label="Live Orders"
                    value={String(loaderData.todayOrders)}
                    sub={`Base Delivery Fee: ₹${currentSettings.baseDeliveryFeeInr}`}
                  />
                  <ResultMetricCard
                    label="Restaurants"
                    value={String(loaderData.restaurants)}
                    sub={`${pendingUnapproved.length} waiting for approval`}
                  />
                  <ResultMetricCard
                    label="Delivery Riders"
                    value={String(loaderData.riders)}
                    sub={`Base Pay: ₹${currentSettings.riderPerOrderBasePayInr}/order`}
                  />
                  <ResultMetricCard
                    label="Customers"
                    value={String(loaderData.users)}
                    sub={`Free delivery above ₹${currentSettings.freeDeliveryAboveInr}`}
                  />
                </div>
              )}

              {activeWorldId === "kingpay" && (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <ResultMetricCard
                    label="Restaurant Commission"
                    value={`${currentSettings.restaurantCommissionPct}%`}
                    sub="Saved in King Pay settings"
                  />
                  <ResultMetricCard
                    label="Customer Platform Fee"
                    value={`₹${currentSettings.customerPlatformFeeInr}`}
                    sub="Transparent checkout fee"
                  />
                  <ResultMetricCard
                    label="Payout Speed"
                    value={
                      currentSettings.instantT0Payouts ? "Instant (T+0)" : "T+1"
                    }
                    sub="Direct partner settlement"
                  />
                  <ResultMetricCard
                    label="Statutory Tax Split"
                    value={
                      currentSettings.autoGstSec95Split
                        ? "5% GST + 0.1% TDS"
                        : "Manual"
                    }
                    sub="Sec 9(5) & Sec 194-O ready"
                  />
                </div>
              )}

              {activeWorldId === "travel" && (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <ResultMetricCard
                    label="Travel Affiliate Hub"
                    value={
                      currentSettings.enableTravelTabInCustomerApp
                        ? "Active"
                        : "Paused"
                    }
                    sub="Flights, Hotels, IRCTC & Buses"
                  />
                  <ResultMetricCard
                    label="Affiliate Commission"
                    value={`${currentSettings.flightAffiliateMarkupPct || 1.5}% / ${currentSettings.hotelAffiliateCommissionPct || 6}%`}
                    sub="Flight Markup & Hotel Share"
                  />
                  <ResultMetricCard
                    label="Saved Itineraries"
                    value={`${savedTrips.length} Bookings`}
                    sub={`${savedTrips.filter((t) => t.mode.includes("Flight")).length} Flights · ${savedTrips.filter((t) => t.mode.includes("Train")).length} Trains`}
                  />
                  <ResultMetricCard
                    label="Partner Openings &amp; Spoken Tutor"
                    value={`${localJobs.length} Openings · ${completedLessons.length}/4 Done`}
                    sub="Zero-fee onboarding &amp; 10-language audio"
                  />
                </div>
              )}

              {activeWorldId === "b2b" && (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <ResultMetricCard
                    label="Active B2B CRM Leads"
                    value={String(b2bLeads.length)}
                    sub="Saved in 15-Stage CRM"
                  />
                  <ResultMetricCard
                    label="Monthly SaaS Plan"
                    value={`₹${currentSettings.monthlySaasFeeInr}/mo`}
                    sub="Direct B2B restaurant plan"
                  />
                  <ResultMetricCard
                    label="Franchise Revenue Share"
                    value={`${currentSettings.cityFranchiseRevenueSharePct}%`}
                    sub="City franchise operator share"
                  />
                  <ResultMetricCard
                    label="Online Applications"
                    value={
                      currentSettings.enableSelfServeFranchiseApply
                        ? "Open"
                        : "Closed"
                    }
                    sub="Territory onboarding engine"
                  />
                </div>
              )}

              {activeWorldId === "umarai" && (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <ResultMetricCard
                    label="Operations Modules"
                    value="16"
                    sub="Active platform routes"
                  />
                  <ResultMetricCard
                    label="AI Commands Run"
                    value={String(aiHistory.length)}
                    sub="Logged in PostgreSQL"
                  />
                  <ResultMetricCard
                    label="Human Approval Limit"
                    value={`Above ₹${currentSettings.aiRequireFounderApprovalAboveInr}`}
                    sub="Founder safety guardrail"
                  />
                  <ResultMetricCard
                    label="AI Routing Mode"
                    value={String(currentSettings.preferredAiMode).split(" ")[0]}
                    sub={String(currentSettings.preferredAiMode)}
                  />
                </div>
              )}

              {activeWorldId === "design" && (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <ResultMetricCard
                    label="Customer App Theme"
                    value={
                      String(currentSettings.customerAppTheme).split(" ")[0]
                    }
                    sub={String(currentSettings.customerAppTheme)}
                  />
                  <ResultMetricCard
                    label="Pure-Veg / Non-Veg Badges"
                    value={
                      currentSettings.showVegNonVegFilterBadge ? "ON" : "OFF"
                    }
                    sub="FSSAI dietary labels"
                  />
                  <ResultMetricCard
                    label="Live Kitchen Timer"
                    value={
                      currentSettings.showLiveOrderPrepTimer ? "ON" : "OFF"
                    }
                    sub="Shown on customer order page"
                  />
                  <ResultMetricCard
                    label="Creative Studios"
                    value="4 Studios"
                    sub="App, Design, Video & Social"
                  />
                </div>
              )}

              {activeWorldId === "connections" && (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <ResultMetricCard
                    label="Payment Gateway"
                    value={
                      String(currentSettings.primaryPaymentGateway).split(" ")[0]
                    }
                    sub={String(currentSettings.primaryPaymentGateway)}
                  />
                  <ResultMetricCard
                    label="OTP Priority"
                    value={
                      String(currentSettings.otpChannelPriority).split(" ")[0]
                    }
                    sub={String(currentSettings.otpChannelPriority)}
                  />
                  <ResultMetricCard
                    label="Delivery Radius"
                    value={`${currentSettings.maxDeliveryRadiusKm} km`}
                    sub="Default zone coverage"
                  />
                  <ResultMetricCard
                    label="Customer Phone Masking"
                    value={
                      currentSettings.enableCustomerPhoneMasking
                        ? "Protected"
                        : "Off"
                    }
                    sub="DPDP Act 2023 privacy"
                  />
                </div>
              )}

              {activeWorldId === "alerts" && (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <ResultMetricCard
                    label="Open Action Alerts"
                    value={String(activeUnresolvedAlerts.length)}
                    sub="Real database + founder alerts"
                  />
                  <ResultMetricCard
                    label="Pending Kitchen KYC"
                    value={String(pendingUnapproved.length)}
                    sub="Waiting in `restaurants` table"
                  />
                  <ResultMetricCard
                    label="Fair Partner Protection"
                    value={
                      currentSettings.zeroAutoSuspensionPolicy
                        ? "Protected"
                        : "Manual"
                    }
                    sub="Zero unfair auto-blocking"
                  />
                  <ResultMetricCard
                    label="FSSAI Renewal Grace"
                    value={`${currentSettings.fssaiRenewalGraceDays} Days`}
                    sub="FoSCoS renewal window"
                  />
                </div>
              )}

              {activeWorldId === "settings" && (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <ResultMetricCard
                    label="Configured Modules"
                    value="10 Modules"
                    sub="Saved in PostgreSQL"
                  />
                  <ResultMetricCard
                    label="Supported Languages"
                    value="10 Languages"
                    sub={String(currentSettings.defaultPlatformLanguage)}
                  />
                  <ResultMetricCard
                    label="Tax Compliance Mode"
                    value={
                      currentSettings.strictStatutoryTaxMode ? "Active" : "Basic"
                    }
                    sub="CGST Sec 9(5) & TDS 194-O"
                  />
                  <ResultMetricCard
                    label="Database Storage"
                    value="PostgreSQL"
                    sub="Platform configuration"
                  />
                </div>
              )}
            </section>

            {/* BOX 2: ACTION NEEDED (What to do next) */}
            <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <span className="text-[11px] font-black uppercase tracking-wider text-orange-900 bg-orange-50 px-2.5 py-0.5 rounded-md border border-orange-200">
                    Actions Needed
                  </span>
                  <h2 className="text-base font-black text-slate-900 mt-1.5">
                    Action Items for {currentWorld.navLabel}
                  </h2>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {activeWorldId === "home" && (
                  <>
                    <ActionCard
                      title={
                        pendingUnapproved.length > 0
                          ? `Approve ${pendingUnapproved.length} Pending Restaurant(s)`
                          : "Manage Restaurant Partners"
                      }
                      description={
                        pendingUnapproved.length > 0
                          ? `${pendingUnapproved[0].name} is waiting for your 1-click approval.`
                          : "Open the OrderKing Restaurants tab to view or onboard kitchens."
                      }
                      buttonLabel="Open Restaurants"
                      onClick={() => selectWorld("orderking", "restaurants")}
                      urgent={pendingUnapproved.length > 0}
                    />
                    <ActionCard
                      title="Review Delivery Fees & Commissions"
                      description={`Current delivery fee is ₹${worldSettings.orderking.baseDeliveryFeeInr} and restaurant commission is ${worldSettings.kingpay.restaurantCommissionPct}%.`}
                      buttonLabel="Open King Pay Pricing"
                      onClick={() => selectWorld("kingpay", "commissions")}
                    />
                    <ActionCard
                      title="Check Real-Time Alerts"
                      description={`${activeUnresolvedAlerts.length} real operational alert(s) currently open in your 6-Tier Action Center.`}
                      buttonLabel="Open Alerts Center"
                      onClick={() => selectWorld("alerts", "action-center")}
                      urgent={activeUnresolvedAlerts.length > 0}
                    />
                  </>
                )}

                {activeWorldId === "orderking" && (
                  <>
                    <ActionCard
                      title={
                        pendingUnapproved.length > 0
                          ? `Approve ${pendingUnapproved.length} Pending Kitchen(s)`
                          : "Restaurant Partners & KYC"
                      }
                      description="Review kitchen verification, FSSAI compliance, and onboarding."
                      buttonLabel="Open Restaurants"
                      onClick={() => selectSubTab("restaurants")}
                      urgent={pendingUnapproved.length > 0}
                    />
                    <ActionCard
                      title="Issues & Escalations Desk"
                      description="Customer disputes with 1-tap refunds, partner grievances, and rider SOS."
                      buttonLabel="Open Escalations"
                      onClick={() => selectSubTab("support")}
                    />
                    <ActionCard
                      title="Live Order Cockpit"
                      description="Real-time order statuses, delay alerts, and delivery tracking."
                      buttonLabel="View Live Orders"
                      onClick={() => selectSubTab("orders")}
                    />
                  </>
                )}

                {activeWorldId === "kingpay" && (
                  <>
                    <ActionCard
                      title="Settlements & Payout Batches"
                      description="Approve T+0 / T+1 merchant and rider bank transfers."
                      buttonLabel="Open Settlements"
                      onClick={() => selectSubTab("settlements")}
                    />
                    <ActionCard
                      title="Double-Entry Financial Ledger"
                      description="Audit Gross GMV, commissions, platform fees, and statutory tax."
                      buttonLabel="Open Finance Ledger"
                      onClick={() => selectSubTab("finance")}
                    />
                    <ActionCard
                      title="Master Safety Switch"
                      description="Instant fail-safe emergency fail-safes and auto-refund thresholds."
                      buttonLabel="Open Safety Switch"
                      onClick={() => selectSubTab("master-switch")}
                    />
                  </>
                )}

                {activeWorldId === "travel" && (
                  <>
                    <ActionCard
                      title="Travel Provider Orchestration"
                      description="Search live flight & Indian Rail routes, monitor provider quotes, and calculate affiliate revenue."
                      buttonLabel="Open Travel Orchestrator"
                      onClick={() => selectSubTab("travel-hub")}
                    />
                    <ActionCard
                      title="Manage Saved Trips & PNRs"
                      description={`Track ${savedTrips.length} active customer booking(s) with 1-click live PNR status verification.`}
                      buttonLabel="Open My Trips"
                      onClick={() => selectSubTab("my-trips")}
                    />
                    <ActionCard
                      title="Post Jobs & Spoken English Tutor"
                      description={`${localJobs.length} active job opening(s) and 10-language voice hospitality lessons for fleet.`}
                      buttonLabel="Open Jobs & Tutor"
                      onClick={() => selectSubTab("jobs")}
                    />
                  </>
                )}

                {activeWorldId === "b2b" && (
                  <>
                    <ActionCard
                      title="Generate B2B Sales Deck & ROI"
                      description="Show restaurant owners how much they save with OrderKing vs high commissions."
                      buttonLabel="Open ROI Calculator"
                      onClick={() => selectSubTab("sales-deck")}
                    />
                    <ActionCard
                      title="Onboard City Franchise Partner"
                      description="Set up city territory rights, revenue share, and partner onboarding steps."
                      buttonLabel="Open Franchise Engine"
                      onClick={() => selectSubTab("franchise")}
                    />
                    <ActionCard
                      title="Add & Track B2B Client Leads"
                      description={`You have ${b2bLeads.length} lead(s) in your 15-Stage B2B CRM pipeline.`}
                      buttonLabel="Open 15-Stage CRM"
                      onClick={() => selectSubTab("crm-pipeline")}
                    />
                  </>
                )}

                {activeWorldId === "umarai" && (
                  <>
                    <ActionCard
                      title="Give UMAR AI a Plain-English Command"
                      description="Type a simple instruction or run a 1-click preset command."
                      buttonLabel="Ask UMAR AI"
                      onClick={() => selectSubTab("ask-ai")}
                    />
                    <ActionCard
                      title="Review All 16 Specialist Teams"
                      description="See what each of the 16 specialist platform teams does and jump to its tool."
                      buttonLabel="View 16 Specialist Teams"
                      onClick={() => selectSubTab("teams")}
                    />
                    <ActionCard
                      title="Compare AI Model Speed & Cost"
                      description="Check latency and accuracy across AI models powering menu OCR and support."
                      buttonLabel="Open Model Benchmarks"
                      onClick={() => selectSubTab("benchmarks")}
                    />
                  </>
                )}

                {activeWorldId === "design" && (
                  <>
                    <ActionCard
                      title="Customize Customer App Look"
                      description="Update brand colors, layout cards, and checkout appearance."
                      buttonLabel="Open App Look & Theme"
                      onClick={() => selectSubTab("app-look")}
                    />
                    <ActionCard
                      title="Publish Home Banners & Offers"
                      description="Manage promotional banners and festival announcements on the Customer App."
                      buttonLabel="Open Banners CMS"
                      onClick={() => selectSubTab("banners")}
                    />
                    <ActionCard
                      title="Create Dish Posters & Videos"
                      description="Use the built-in Design, Video, and Social studios for marketing."
                      buttonLabel="Open Design Studio"
                      onClick={() => selectSubTab("design-studio")}
                    />
                  </>
                )}

                {activeWorldId === "connections" && (
                  <>
                    <ActionCard
                      title="Connect Payment, SMS & AI Keys"
                      description="Configure Razorpay/UPI gateways, WhatsApp OTP, and AI API keys."
                      buttonLabel="Open Plugin Keys"
                      onClick={() => selectSubTab("plugins")}
                    />
                    <ActionCard
                      title="Inspect Live Delivery Zones Map"
                      description="View city delivery coverage, active pins, and zone boundaries."
                      buttonLabel="Open Delivery Map"
                      onClick={() => selectSubTab("map-zones")}
                    />
                    <ActionCard
                      title="Set Delivery Radius & Privacy"
                      description={`Current radius is ${currentSettings.maxDeliveryRadiusKm} km with customer phone masking enabled.`}
                      buttonLabel="Customize Connections"
                      onClick={() => selectSubTab("settings")}
                    />
                  </>
                )}

                {activeWorldId === "alerts" && (
                  <>
                    <ActionCard
                      title="Triage Live 6-Tier Alerts"
                      description={`${activeUnresolvedAlerts.length} unresolved alert(s) from your PostgreSQL database and operations.`}
                      buttonLabel="Open 6-Tier Action Center"
                      onClick={() => selectSubTab("action-center")}
                      urgent={activeUnresolvedAlerts.length > 0}
                    />
                    <ActionCard
                      title="Log a New Operational Alert"
                      description="Record an issue or reminder under Emergency, Danger, Critical, High, Medium, or Low."
                      buttonLabel="Log New Alert"
                      onClick={() => selectSubTab("create-alert")}
                    />
                    <ActionCard
                      title="Review Fair Partner Protection"
                      description="Ensure restaurants and riders receive helpful advisories instead of unfair blocks."
                      buttonLabel="View Protection Rules"
                      onClick={() => selectSubTab("fair-policy")}
                    />
                  </>
                )}

                {activeWorldId === "settings" && (
                  <>
                    <ActionCard
                      title="Module Controls"
                      description="Review and save configuration across all platform modules."
                      buttonLabel="Open All Controls"
                      onClick={() => selectSubTab("all-worlds")}
                    />
                    <ActionCard
                      title="Configure 10 Indian Languages"
                      description="Enable native script and voice support across all 10 benchmark languages."
                      buttonLabel="Open 10 Languages"
                      onClick={() => selectSubTab("languages")}
                    />
                    <ActionCard
                      title="Open Full Platform Settings Page"
                      description="Need the dedicated standalone settings route? Open `/settings` anytime."
                      buttonLabel="View Activity Log"
                      onClick={() => selectSubTab("activity-log")}
                    />
                  </>
                )}
              </div>
            </section>

            {/* Travel World Live Provider Orchestration inside Dashboard */}
            {activeWorldId === "travel" && (
              <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                  <div>
                    <h2 className="text-base font-black text-slate-900">
                       Live Travel Provider Orchestration &amp; Affiliate Commission Engine
                    </h2>
                    <p className="text-xs text-slate-600">
                      Real-time inventory lookup and provider handoff with 0% balance-sheet inventory risk.
                    </p>
                  </div>
                  <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    Live Engine Ready
                  </span>
                </div>
                <Suspense
                  fallback={
                    <WorldSuspenseShield
                      worldTitle="Travel Provider Orchestration"
                      emoji="TR"
                    />
                  }
                >
                  <TravelPage />
                </Suspense>
              </section>
            )}

          </div>
        )}

        {/* ===================================================================
            LAST TAB OF EVERY WORLD: WORLD SETTINGS & CUSTOMIZATIONS
        =================================================================== */}
        {currentTabId === "settings" && (
          <WorldSettingsPanel
            world={currentWorld}
            values={currentSettings}
            onChange={(key, val) => updateField(currentWorld.id, key, val)}
            onSave={() => handleSaveWorldSettings(currentWorld.id)}
            isSaving={savingWorldId === currentWorld.id}
            boxTitle={`Settings — ${currentWorld.title}`}
          />
        )}

        {/* ===================================================================
            WORLD 1 (`home`) SUB-CATEGORY TABS
        =================================================================== */}
        {activeWorldId === "home" && currentTabId === "worlds-map" && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-black text-slate-900">
                  All Platform Sections
                </h2>
                <p className="text-xs text-slate-600">
                  Click any World below (or on the bottom navigation bar) to open
                  only that World on screen.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                <Link
                  to="/app/$module"
                  params={{ module: "ceo" }}
                  className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 font-bold text-slate-800"
                >
                  /ceo Brief
                </Link>
                <Link
                  to="/app/$module"
                  params={{ module: "orders" }}
                  className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 font-bold text-slate-800"
                >
                  /orders
                </Link>
                <Link
                  to="/app/$module"
                  params={{ module: "restaurants" }}
                  className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 font-bold text-slate-800"
                >
                  /restaurants
                </Link>
                <Link
                  to="/app/$module"
                  params={{ module: "riders" }}
                  className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 font-bold text-slate-800"
                >
                  /riders
                </Link>
                <Link
                  to="/app/$module"
                  params={{ module: "finance" }}
                  className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 font-bold text-slate-800"
                >
                  /finance
                </Link>
                <Link
                  to="/app/$module"
                  params={{ module: "b2b-crm" }}
                  className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 font-bold text-slate-800"
                >
                  /b2b-crm
                </Link>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3.5">
              {TEN_WORLDS.map((w) => (
                <div
                  key={w.id}
                  className="rounded-xl border border-slate-200 p-4 bg-slate-50/70 hover:bg-white hover:border-emerald-500 transition-all flex flex-col justify-between gap-3"
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="text-2xl">{w.emoji}</span>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-200 text-slate-700">
                        World {w.number}
                      </span>
                    </div>
                    <h3 className="font-black text-sm text-slate-900 mt-2">
                      {w.navLabel}
                    </h3>
                    <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                      {w.explanation}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => selectWorld(w.id, "dashboard")}
                    className="w-full py-2 rounded-lg bg-slate-900 hover:bg-emerald-600 text-white text-xs font-bold transition-colors"
                  >
                    Open {w.navLabel}
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {activeWorldId === "home" && currentTabId === "checklist" && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <h2 className="text-base font-black text-slate-900">
               Today's Founder Action Checklist
            </h2>
            <div className="space-y-2.5">
              {[
                {
                  key: "review_db_counts",
                  label: `Verify live PostgreSQL counts (${loaderData.restaurants} Restaurants, ${loaderData.riders} Riders, ${loaderData.todayOrders} Orders)`,
                },
                {
                  key: "verify_commission_rate",
                  label: `Confirm Restaurant Commission (${worldSettings.kingpay.restaurantCommissionPct}%) & Base Delivery Fee (₹${worldSettings.orderking.baseDeliveryFeeInr})`,
                },
                {
                  key: "check_payment_keys",
                  label:
                    "Verify Payment Gateway & WhatsApp OTP keys in World 8 (Connections)",
                },
                {
                  key: "review_alerts",
                  label: `Review ${activeUnresolvedAlerts.length} open operational alert(s) in World 9 (Alerts)`,
                },
              ].map((item) => {
                const checked = !!checklistDone[item.key];
                return (
                  <label
                    key={item.key}
                    className="flex items-center justify-between p-3.5 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer hover:bg-slate-100"
                  >
                    <div className="flex items-center gap-3">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          const next = {
                            ...checklistDone,
                            [item.key]: !checked,
                          };
                          setChecklistDone(next);
                          void saveUmarOsSettingsFn({
                            data: {
                              worldId: "world_checklist",
                              settings: next,
                            },
                          }).catch(() => {});
                        }}
                        className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                      />
                      <span
                        className={`text-xs md:text-sm font-bold ${
                          checked
                            ? "line-through text-slate-400"
                            : "text-slate-900"
                        }`}
                      >
                        {item.label}
                      </span>
                    </div>
                    <span className="text-[11px] font-bold text-emerald-700">
                      {checked ? "Done" : "Pending"}
                    </span>
                  </label>
                );
              })}
            </div>
          </section>
        )}

        {activeWorldId === "home" && currentTabId === "legal" && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div>
              <h2 className="text-base font-black text-slate-900">
                 Indian Statutory & Tax Compliance Protection
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Built-in compliance across food safety, GST, income tax, gig
                worker welfare, and customer data privacy.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {[
                {
                  title: "FSSAI Food Safety Act, 2006",
                  badge: "14-Digit FoSCoS Verified",
                  desc: "Every restaurant partner must hold a valid 14-digit FSSAI license, with a 14-day renewal grace period so active kitchens are not unfairly interrupted.",
                },
                {
                  title: "CGST Act, 2017 · Section 9(5)",
                  badge: "5% ECO Restaurant GST",
                  desc: "5% restaurant service GST is automatically separated at checkout and remitted by the E-Commerce Operator with clear HSN/SAC tax invoices.",
                },
                {
                  title: "Income Tax Act, 1961 · Section 194-O",
                  badge: "0.1% TDS Ledger",
                  desc: "Automated 0.1% TDS accounting and Form 16A reconciliation for eligible gross restaurant partner sales.",
                },
                {
                  title: "Code on Social Security, 2020",
                  badge: "Gig Rider Welfare",
                  desc: "Supports e-Shram registration, accidental insurance coverage, transparent per-order + rain payouts, and emergency SOS support.",
                },
                {
                  title: "IT Act, 2000 & DPDP Act, 2023",
                  badge: "Customer Phone Masking",
                  desc: "Customer phone numbers are masked during delivery calls and customer lists are never sold to third-party ad brokers.",
                },
                {
                  title: "RBI Nodal Split Settlement Norms",
                  badge: "T+0 Escrow Split",
                  desc: "Clean split of every order payment into Restaurant Payout, Rider Fee, Statutory Tax Bucket, and Platform Margin.",
                },
              ].map((item) => (
                <div
                  key={item.title}
                  className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-1.5"
                >
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 inline-block">
                    {item.badge}
                  </span>
                  <h3 className="text-sm font-black text-slate-900">
                    {item.title}
                  </h3>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    {item.desc}
                  </p>
                </div>
              ))}
            </div>

            <div className="pt-2">
              <GigWorkerComplianceCenter />
            </div>
          </section>
        )}

        {/* ===================================================================
            WORLD 2 (`orderking`) SUB-CATEGORY TABS
        =================================================================== */}
        {activeWorldId === "orderking" && currentTabId === "orders" && (
          <div className="space-y-4">
            <OrdersPage />
          </div>
        )}

        {activeWorldId === "orderking" && currentTabId === "restaurants" && (
          <div className="space-y-5">
            {loaderData.pendingRestaurants.length > 0 && (
              <section className="bg-orange-50 rounded-2xl border border-orange-200 p-4 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-black text-orange-950">
                       {loaderData.pendingRestaurants.length} Restaurant Application(s) Awaiting Fast-Track Approval
                    </h3>
                    <p className="text-xs text-orange-700 mt-0.5">
                      Review and activate new kitchens directly with 1-click PostgreSQL verification.
                    </p>
                  </div>
                </div>
                <div className="mt-3 space-y-2">
                  {loaderData.pendingRestaurants.map((rest) => {
                    const isApproved = approvedIds.includes(rest.id);
                    return (
                      <div
                        key={rest.id}
                        className="p-3 rounded-xl border border-orange-200 bg-white flex flex-wrap items-center justify-between gap-2"
                      >
                        <div>
                          <p className="text-xs font-black text-slate-900">{rest.name}</p>
                          <p className="text-[11px] text-slate-500">ID: {rest.id} · Status: {isApproved ? "ACTIVE" : rest.status}</p>
                        </div>
                        {isApproved ? (
                          <span className="px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-800 text-xs font-bold flex items-center gap-1">
                            <CheckCircle2 className="h-3 w-3" /> Approved in PostgreSQL
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={approvingId === rest.id}
                            onClick={() => handleApproveRestaurant(rest)}
                            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black transition-colors"
                          >
                            {approvingId === rest.id ? "Approving..." : "1-Click Verify"}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
            <RestaurantsPage />
          </div>
        )}

        {activeWorldId === "orderking" && currentTabId === "riders" && (
          <div className="space-y-4">
            <RidersPage />
          </div>
        )}

        {activeWorldId === "orderking" && currentTabId === "dispatch" && (
          <div className="space-y-6">
            <DispatchPage />
            <AlgorithmSettings />
          </div>
        )}

        {activeWorldId === "orderking" && currentTabId === "customers" && (
          <div className="space-y-4">
            <CustomersPage />
          </div>
        )}

        {activeWorldId === "orderking" && currentTabId === "support" && (
          <div className="space-y-4">
            <SupportEscalationsHub />
          </div>
        )}

        {/* ===================================================================
            WORLD 3 (`kingpay`) SUB-CATEGORY TABS
        =================================================================== */}
        {activeWorldId === "kingpay" && currentTabId === "settlements" && (
          <div className="space-y-4">
            <SettlementsPage />
          </div>
        )}

        {activeWorldId === "kingpay" && currentTabId === "finance" && (
          <div className="space-y-4">
            <FinancePage />
          </div>
        )}

        {activeWorldId === "kingpay" && currentTabId === "economics" && (
          <div className="space-y-4">
            <EconomicsPage />
          </div>
        )}

        {activeWorldId === "kingpay" && currentTabId === "profit" && (
          <Suspense
            fallback={
              <WorldSuspenseShield
                worldTitle="Live Founder Profit Dashboard"
                emoji="PR"
              />
            }
          >
            <LiveFounderProfitDashboard />
          </Suspense>
        )}


        {activeWorldId === "kingpay" && currentTabId === "wallet-mdr" && (
          <Suspense
            fallback={
              <WorldSuspenseShield
                worldTitle="King Pay Wallet & MDR Settings"
                emoji="BK"
              />
            }
          >
            <KingPayGlobalSettings />
          </Suspense>
        )}

        {activeWorldId === "kingpay" && currentTabId === "master-switch" && (
          <Suspense
            fallback={
              <WorldSuspenseShield
                worldTitle="King Pay Master Safety Switch"
                emoji="SEC"
              />
            }
          >
            <KingPayMasterSwitch />
          </Suspense>
        )}

        {activeWorldId === "kingpay" && currentTabId === "commissions" && (
          <Suspense
            fallback={
              <WorldSuspenseShield
                worldTitle="Central Commissions & Pricing Switch"
                emoji="FEE"
              />
            }
          >
            <CentralPricingSwitch />
          </Suspense>
        )}

        {/* ===================================================================
            WORLD 4 (`travel`) SUB-CATEGORY TABS
        =================================================================== */}
        {activeWorldId === "travel" && currentTabId === "travel-hub" && (
          <div className="space-y-5">
            <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                <div>
                  <h2 className="text-base font-black text-slate-900">
                     Travel Affiliate Hub & Provider Orchestration
                  </h2>
                  <p className="text-xs text-slate-600">
                    Earn affiliate commissions on customer travel bookings without holding inventory or balance-sheet risk.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    Affiliate Engine Active
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                {[
                  {
                    mode: "Flights",
                    partner: "Domestic & International Flight Search",
                    share: `${currentSettings.flightAffiliateMarkupPct || 1.5}% Affiliate Fee`,
                  },
                  {
                    mode: "Hotels & Stays",
                    partner: "Pan-India Budget & Business Hotels",
                    share: `${currentSettings.hotelAffiliateCommissionPct || 6}% Partner Commission`,
                  },
                  {
                    mode: "Trains (IRCTC Rail)",
                    partner: "Authorized Rail Partner Redirect",
                    share: "Zero Hidden Markup",
                  },
                  {
                    mode: "Intercity Buses",
                    partner: "AC Sleeper & State Bus Aggregator",
                    share: "Live Seat Confirmation",
                  },
                ].map((item) => (
                  <div
                    key={item.mode}
                    className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-1.5"
                  >
                    <h3 className="text-sm font-black text-slate-900">
                      {item.mode}
                    </h3>
                    <p className="text-xs text-slate-600">{item.partner}</p>
                    <p className="text-xs font-bold text-emerald-700 pt-1">
                      {item.share}
                    </p>
                  </div>
                ))}
              </div>
            </section>

            {/* Live Travel Provider Orchestration & Commission Engine */}
            <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
              <Suspense
                fallback={
                  <WorldSuspenseShield
                    worldTitle="Travel Provider Orchestration"
                    emoji="TR"
                  />
                }
              >
                <TravelPage />
              </Suspense>
            </section>
          </div>
        )}

        {activeWorldId === "travel" && currentTabId === "my-trips" && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-base font-black text-slate-900">
                   Customer Trips & Booking Support ({savedTrips.length} Saved Itineraries)
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Save and track customer flight, train, hotel, and bus PNR bookings with 1-click live status lookups. Persisted in `localStorage`.
                </p>
              </div>
            </div>

            {/* Quick Add Trip Form */}
            <form
              onSubmit={handleAddTrip}
              className="grid grid-cols-1 md:grid-cols-5 gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200"
            >
              <div>
                <label className="text-[11px] font-bold uppercase text-slate-500 block mb-1">
                  Mode
                </label>
                <select
                  value={newTripMode}
                  onChange={(e) => setNewTripMode(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                >
                  <option value="Flight">Flight</option>
                  <option value="Hotel">Hotel</option>
                  <option value="Train">Train</option>
                  <option value="Bus">Bus</option>
                  <option value="Cab">Cab</option>
                </select>
              </div>

              <div>
                <label className="text-[11px] font-bold uppercase text-slate-500 block mb-1">
                  PNR / Booking ID
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. 6E-2849 / 2481938210"
                  value={newTripPnr}
                  onChange={(e) => setNewTripPnr(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                />
              </div>

              <div>
                <label className="text-[11px] font-bold uppercase text-slate-500 block mb-1">
                  Route / Property
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. BLR -> IXS or Hotel Radisson"
                  value={newTripRoute}
                  onChange={(e) => setNewTripRoute(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                />
              </div>

              <div>
                <label className="text-[11px] font-bold uppercase text-slate-500 block mb-1">
                  Passenger / Guest Name
                </label>
                <input
                  type="text"
                  placeholder="e.g. Umar (Founder)"
                  value={newTripPassenger}
                  onChange={(e) => setNewTripPassenger(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                />
              </div>

              <div className="flex items-end">
                <button
                  type="submit"
                  className="w-full py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-xs transition-colors flex items-center justify-center gap-1.5"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Save Itinerary</span>
                </button>
              </div>
            </form>

            {/* Saved Trips List */}
            {savedTrips.length === 0 ? (
              <div className="p-8 rounded-xl bg-slate-50 border border-dashed border-slate-200 text-center">
                <p className="text-xs text-slate-500 font-medium">
                  Awaiting live store telemetry · No customer travel itineraries or PNR bookings saved yet.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {savedTrips.map((trip) => (
                  <div
                    key={trip.id}
                    className="p-4 rounded-xl border border-slate-200 bg-slate-50 hover:bg-white hover:border-emerald-500 transition-all space-y-2.5 flex flex-col justify-between"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-black text-slate-900">
                          {trip.mode}
                        </span>
                        <span className="font-mono text-xs font-black px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-300">
                          {trip.pnr}
                        </span>
                      </div>
                      <p className="text-xs font-bold text-slate-800 mt-2">
                        {trip.route}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        Passenger: {trip.passenger} · Date: {trip.date}
                      </p>
                    </div>

                    <div className="pt-2 border-t border-slate-200/60 flex items-center justify-between gap-2">
                      <a
                        href={trip.mode === "Train" ? "https://www.indianrail.gov.in/enquiry/PNR/PnrEnquiry.html" : "https://www.airindia.com/in/en/manage/booking.html"}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[11px] font-bold text-emerald-700 hover:text-emerald-800 flex items-center gap-1"
                      >
                        <span>Check Live Status</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                      <button
                        type="button"
                        onClick={() => handleDeleteTrip(trip.id)}
                        className="text-[11px] font-bold text-rose-600 hover:text-rose-700"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {activeWorldId === "travel" && currentTabId === "ai-tutor" && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold uppercase text-indigo-600">EDU</span>
                  <h2 className="text-base font-black text-slate-900">
                    3-Language Voice Tutor & Lessons (English, Hindi, Bengali)
                  </h2>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    {completedLessons.length}/4 Completed
                  </span>
                </div>
                <p className="text-xs text-slate-600 mt-0.5">
                  Interactive voice training for delivery riders and kitchen teams. Click "Listen to Lesson" to play natural spoken audio via browser speech synthesis.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-slate-600">Language:</span>
                <select
                  value={selectedTutorLang}
                  onChange={(e) => setSelectedTutorLang(e.target.value)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-800"
                >
                  <option value="English">English</option>
                  <option value="Hindi">हिंदी (Hindi)</option>
                  <option value="Bengali">বাংলা (Bengali)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {[
                {
                  id: "lesson-1",
                  title: "Polite Customer Delivery Greeting & Hospitality",
                  audience: "Delivery Fleet Riders",
                  duration: "2 mins",
                  speechText:
                    "Always greet the customer with a respectful Hello or Good afternoon. Ensure the insulated delivery hot-bag is sealed. Hand over the package carefully with both hands, confirm the order number, and politely wish them an enjoyable meal.",
                  speechByLang: {
                    Hindi:
                      "ग्राहक का हमेशा विनम्रता से नमस्ते कहकर अभिवादन करें। सुनिश्चित करें कि इंसुलेटेड डिलीवरी बैग अच्छी तरह बंद है। दोनों हाथों से पार्सल सौंपें, ऑर्डर नंबर कन्फर्म करें और भोजन के लिए शुभकामनाएं दें।",
                    Bengali:
                      "গ্রাহককে সবসময় ভদ্রভাবে নমস্কার বা সালাম জানিয়ে অভিবাদন করুন। ইনসুলেটেড ডেলিভারি ব্যাগ সঠিকভাবে বন্ধ আছে কি না দেখে নিন। দুই হাতে যত্নসহকারে প্যাকেট দিন, অর্ডার নম্বর মিলিয়ে নিন এবং শুভকামনা জানান।",
                  } as Record<string, string>,
                  summary:
                    "Standard doorstep etiquette: 2-hand handover, insulated bag check, respectful greeting, and zero tip coercion.",
                },
                {
                  id: "lesson-2",
                  title: "FSSAI Food Hygiene & Tamper-Proof Packaging",
                  audience: "Restaurant Kitchen Teams",
                  duration: "3 mins",
                  speechText:
                    "Before handing food to the rider, inspect the tamper-evident seal on every container. Keep cold drinks strictly separate from hot meals. Check that the itemized GST tax invoice with FSSAI license number is securely attached.",
                  speechByLang: {
                    Hindi:
                      "राइडर को खाना देने से पहले हर कंटेनर पर टैम्पर-प्रूफ सील की जांच करें। ठंडे पेय को गर्म भोजन से अलग रखें। सुनिश्चित करें कि एफएसएसएआई लाइसेंस नंबर वाला जीएसटी बिल पैकेट पर सुरक्षित रूप से लगा हो।",
                    Bengali:
                      "রাইডারকে খাবার দেওয়ার আগে প্রতিটি পাত্রের ট্যাম্পার-প্রুফ সিল পরীক্ষা করুন। ঠান্ডা পানীয় ও গরম খাবার আলাদা রাখুন। এফএসএসএআই লাইসেন্স নম্বরসহ জিএসটি ইনভয়েস সঠিকভাবে সংযুক্ত আছে কি না নিশ্চিত করুন।",
                  } as Record<string, string>,
                  summary:
                    "Spill-proof sealing protocol, cold beverage separation, and statutory FSSAI invoice attachment standards.",
                },
                {
                  id: "lesson-3",
                  title: "Billing, GST INV-1 & UPI Soundbox Reconciliation",
                  audience: "Store Managers & Cashiers",
                  duration: "3 mins",
                  speechText:
                    "Ensure every order receipt clearly shows 5% CGST under Section 9(5) and zero hidden delivery markups. Listen for the voice chime on your UPI soundbox before marking cash or digital payments collected.",
                  speechByLang: {
                    Hindi:
                      "सुनिश्चित करें कि हर ऑर्डर रसीद पर धारा 9(5) के तहत 5 प्रतिशत सीजीएसटी साफ दिखे और कोई छिपा हुआ शुल्क न हो। डिजिटल या नकद भुगतान कन्फर्म करने से पहले अपने यूपीआई साउंडबॉक्स की आवाज ध्यान से सुनें।",
                    Bengali:
                      "প্রতিটি অর্ডার রসিদে সেকশন ৯(৫) অনুযায়ী ৫ শতাংশ সিজিএসটি স্পষ্টভাবে দেখানো হয়েছে কি না নিশ্চিত করুন। ডিজিটাল বা নগদ পেমেন্ট সম্পন্ন করার আগে আপনার ইউপিআই সাউন্ডবক্সের কনফার্মেশন শব্দ শুনুন।",
                  } as Record<string, string>,
                  summary:
                    "Itemized 5% CGST Sec 9(5) tax isolation, UPI soundbox payment confirmation, and daily cash drawer reconciliation.",
                },
                {
                  id: "lesson-4",
                  title: "Two-Wheeler Road Safety & Monsoon Protocol",
                  audience: "Delivery Fleet Riders",
                  duration: "2 mins",
                  speechText:
                    "Fasten your ISI-certified helmet securely. During rain or slippery road conditions, maintain a maximum speed of 25 kilometers per hour. In case of a flat tire or mechanical breakdown, use the one-tap emergency button in the Rider app immediately.",
                  speechByLang: {
                    Hindi:
                      "अपना आईएसआई प्रमाणित हेलमेट कसकर पहनें। बारिश या फिसलन भरी सड़कों पर अधिकतम 25 किलोमीटर प्रति घंटे की गति रखें। टायर पंक्चर या किसी तकनीकी खराबी पर तुरंत राइडर ऐप में इमरजेंसी बटन दबाएं।",
                    Bengali:
                      "আপনার আইএসআই অনুমোদিত হেলমেট সঠিকভাবে বেঁধে নিন। বৃষ্টি বা পিচ্ছিল রাস্তায় ঘণ্টায় সর্বোচ্চ ২৫ কিলোমিটার গতিতে চালান। টায়ার পাংচার বা যান্ত্রিক সমস্যায় পড়লে সঙ্গে সঙ্গে রাইডার অ্যাপের ইমার্জেন্সি বাটনে চাপ দিন।",
                  } as Record<string, string>,
                  summary:
                    "ISI helmet chin-lock compliance, 25 km/h wet weather speed limits, and 1-tap in-app breakdown assistance.",
                },
              ].map((lesson) => {
                const isSpeaking = speakingLessonId === lesson.id;
                const isCompleted = completedLessons.includes(lesson.id);

                return (
                  <div
                    key={lesson.id}
                    className={`p-4 rounded-xl border transition-all flex flex-col justify-between gap-3 ${
                      isCompleted
                        ? "border-emerald-300 bg-emerald-50/50"
                        : "border-slate-200 bg-slate-50 hover:bg-white hover:border-emerald-400"
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                          {lesson.audience} · {lesson.duration}
                        </span>
                        {isCompleted && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-600 text-white flex items-center gap-1">
                            <Check className="h-3 w-3" /> Done
                          </span>
                        )}
                      </div>
                      <h3 className="text-sm font-black text-slate-900 mt-1">
                        {lesson.title}
                      </h3>
                      <p className="text-xs text-slate-600 mt-2 leading-relaxed">
                        {lesson.summary}
                      </p>
                    </div>

                    <div className="pt-3 border-t border-slate-200 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          handleSpeakLesson(
                            lesson.id,
                            lesson.speechByLang[selectedTutorLang] || lesson.speechText
                          )
                        }
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors ${
                          isSpeaking
                            ? "bg-rose-600 text-white animate-pulse"
                            : "bg-slate-900 hover:bg-slate-800 text-white"
                        }`}
                      >
                        {isSpeaking ? (
                          <>
                            <VolumeX className="h-3.5 w-3.5" />
                            <span>Stop Audio</span>
                          </>
                        ) : (
                          <>
                            <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
                            <span>Listen to Lesson</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleToggleLessonComplete(lesson.id)}
                        className={`text-xs font-bold px-2.5 py-1 rounded-md transition-colors ${
                          isCompleted
                            ? "text-emerald-800 hover:underline"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {isCompleted ? "Completed" : "Mark as Done"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {activeWorldId === "travel" && currentTabId === "jobs" && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-base font-black text-slate-900">
                   Partner &amp; Rider Onboarding Board ({localJobs.length} Active Openings)
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Post and discover verified openings for delivery riders, cooks, and franchise operations with zero middleman agency cut.
                </p>
              </div>
            </div>

            {/* Quick Post Job Form */}
            <form
              onSubmit={handlePostJob}
              className="grid grid-cols-1 md:grid-cols-5 gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200"
            >
              <div>
                <label className="text-[11px] font-bold uppercase text-slate-500 block mb-1">
                  Job Role / Title
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Delivery Partner or Cook"
                  value={newJobTitle}
                  onChange={(e) => setNewJobTitle(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                />
              </div>

              <div>
                <label className="text-[11px] font-bold uppercase text-slate-500 block mb-1">
                  Monthly Salary / Rate
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. ₹18,000–₹24,000/mo"
                  value={newJobSalary}
                  onChange={(e) => setNewJobSalary(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                />
              </div>

              <div>
                <label className="text-[11px] font-bold uppercase text-slate-500 block mb-1">
                  City / Location
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Sribhumi / Karimganj"
                  value={newJobCity}
                  onChange={(e) => setNewJobCity(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                />
              </div>

              <div>
                <label className="text-[11px] font-bold uppercase text-slate-500 block mb-1">
                  Open Vacancies
                </label>
                <input
                  type="number"
                  min="1"
                  value={newJobVacancies}
                  onChange={(e) => setNewJobVacancies(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                />
              </div>

              <div className="flex items-end">
                <button
                  type="submit"
                  className="w-full py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-xs transition-colors flex items-center justify-center gap-1.5"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Post Job Opening</span>
                </button>
              </div>
            </form>

            {/* Active Jobs List */}
            {localJobs.length === 0 ? (
              <div className="p-8 rounded-xl bg-slate-50 border border-dashed border-slate-200 text-center">
                <p className="text-xs text-slate-500 font-medium">
                  Awaiting live store telemetry · No active local job postings currently recorded.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {localJobs.map((job) => (
                  <div
                    key={job.id}
                    className="p-4 rounded-xl border border-slate-200 bg-slate-50 hover:bg-white hover:border-emerald-500 transition-all space-y-2.5 flex flex-col justify-between"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-black text-slate-900">
                          {job.title}
                        </h3>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                          {job.vacancies} Openings
                        </span>
                      </div>
                      <p className="text-xs font-bold text-emerald-700 mt-1">
                        {job.salary}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-1 flex items-center gap-1">
                        <MapPin className="h-3 w-3" />
                        <span>{job.city} · Posted {job.postedDate}</span>
                      </p>
                    </div>

                    <div className="pt-2 border-t border-slate-200/60 flex items-center justify-between gap-2">
                      <a
                        href={`https://wa.me/?text=Hi%2C%20I%20am%20interested%20in%20the%20${encodeURIComponent(String(
                          job.title
                         ?? ""))}%20opening%20in%20${encodeURIComponent(String(job.city ?? ""))}.`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[11px] font-bold text-emerald-700 hover:text-emerald-800 flex items-center gap-1"
                      >
                        <span>Apply via WhatsApp</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                      <button
                        type="button"
                        onClick={() => handleDeleteJob(job.id)}
                        className="text-[11px] font-bold text-rose-600 hover:text-rose-700"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* ===================================================================
            WORLD 5 (`b2b`) SUB-CATEGORY TABS
        =================================================================== */}
        {activeWorldId === "b2b" && currentTabId === "sales-deck" && (
          <Suspense
            fallback={
              <WorldSuspenseShield
                worldTitle="Contract Generator"
                emoji="B2B"
              />
            }
          >
            <B2BFranchiseOnboardingEngine initialTab="generator" />
          </Suspense>
        )}

        {activeWorldId === "b2b" && currentTabId === "franchise" && (
          <Suspense
            fallback={
              <WorldSuspenseShield
                worldTitle="City Franchise Ledger"
                emoji="FRN"
              />
            }
          >
            <B2BFranchiseOnboardingEngine initialTab="ledger" />
          </Suspense>
        )}

        {activeWorldId === "b2b" && currentTabId === "crm-pipeline" && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-black text-slate-900">
                   15-Stage B2B CRM Pipeline ({b2bLeads.length} Active Leads)
                </h2>
                <p className="text-xs text-slate-600">
                  Add real restaurant or city franchise leads and move them
                  across all 15 onboarding stages (saved to PostgreSQL).
                </p>
              </div>
              <Link
                to="/app/$module"
                params={{ module: "b2b-crm" }}
                className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1.5"
              >
                <span>Open Full B2B CRM Page (/b2b-crm)</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </Link>
            </div>

            <form
              onSubmit={handleAddB2bLead}
              className="grid grid-cols-1 md:grid-cols-5 gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200"
            >
              <input
                type="text"
                value={newLeadName}
                onChange={(e) => setNewLeadName(e.target.value)}
                placeholder="Restaurant or Franchise Name"
                className="px-3 py-2 rounded-lg border border-slate-300 text-xs bg-white"
              />
              <input
                type="text"
                value={newLeadCity}
                onChange={(e) => setNewLeadCity(e.target.value)}
                placeholder="City / Area"
                className="px-3 py-2 rounded-lg border border-slate-300 text-xs bg-white"
              />
              <input
                type="text"
                value={newLeadContact}
                onChange={(e) => setNewLeadContact(e.target.value)}
                placeholder="Owner Name / Phone"
                className="px-3 py-2 rounded-lg border border-slate-300 text-xs bg-white"
              />
              <select
                value={newLeadStage}
                onChange={(e) => setNewLeadStage(e.target.value)}
                aria-label="Select CRM Stage"
                className="px-3 py-2 rounded-lg border border-slate-300 text-xs bg-white font-semibold"
              >
                {CRM_15_STAGES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black flex items-center justify-center gap-1.5"
              >
                <Plus className="h-4 w-4" /> Add B2B Lead
              </button>
            </form>

            {b2bLeads.length === 0 ? (
              <div className="p-6 rounded-xl bg-slate-50 border border-dashed border-slate-200 text-center">
                <p className="text-sm font-bold text-slate-800">
                  No B2B Leads Added Yet
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Use the form above to add your first restaurant or franchise
                  lead into PostgreSQL.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {b2bLeads.map((lead) => (
                  <div
                    key={lead.id}
                    className="p-3.5 rounded-xl border border-slate-200 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div>
                      <p className="text-sm font-black text-slate-900">
                        {lead.businessName}{" "}
                        <span className="text-xs font-normal text-slate-500">
                          ({lead.city})
                        </span>
                      </p>
                      <p className="text-xs text-slate-500">
                        Contact: {lead.contactPerson} · Added {lead.createdAt}
                      </p>
                    </div>
                    <select
                      value={lead.stage}
                      onChange={(e) =>
                        handleAdvanceLeadStage(lead.id, e.target.value)
                      }
                      aria-label={`Stage for ${lead.businessName}`}
                      className="px-3 py-1.5 rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-900 text-xs font-bold"
                    >
                      {CRM_15_STAGES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* ===================================================================
            WORLD 6 (`umarai`) SUB-CATEGORY TABS
        =================================================================== */}
        {activeWorldId === "umarai" && currentTabId === "ask-ai" && (
          <section className="bg-slate-950 text-white rounded-2xl border border-slate-800 p-5 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold uppercase text-emerald-600">AI</span>
                  <h2 className="text-base font-black text-white">
                    UMAR AI — Platform Intelligence & Automation
                  </h2>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                    Live Tool Execution Active
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  Type or speak any instruction in plain English. UMAR AI directly adjusts platform fees, approves pending restaurants, calculates profit, logs alerts, and queries PostgreSQL.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleToggleVoiceInput}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all ${
                    isListening
                      ? "bg-rose-500 text-white animate-pulse"
                      : "bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700"
                  }`}
                >
                  {isListening ? (
                    <>
                      <MicOff className="h-3.5 w-3.5" />
                      <span>Listening...</span>
                    </>
                  ) : (
                    <>
                      <Mic className="h-3.5 w-3.5 text-emerald-400" />
                      <span>Speak Command</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                type="text"
                value={aiInput}
                disabled={aiExecuting}
                onChange={(e) => setAiInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleRunAiCommand();
                }}
                placeholder={
                  isListening
                    ? "Listening to your voice..."
                    : "Example: Approve all pending restaurants, set commission to 8%, or calculate profit for 500 daily orders..."
                }
                className="flex-1 px-4 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
              />
              <button
                type="button"
                disabled={aiExecuting}
                onClick={() => handleRunAiCommand()}
                className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 shrink-0 transition-colors"
              >
                {aiExecuting ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    <span>Executing in DB...</span>
                  </>
                ) : (
                  <>
                    <Send className="h-3.5 w-3.5" />
                    <span>Run Command</span>
                  </>
                )}
              </button>
            </div>

            {/* 1-Tap Executive Action Chips */}
            <div className="space-y-1.5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                 1-Tap Executive Directives (Click to Execute in PostgreSQL):
              </p>
              <div className="flex flex-wrap gap-2">
                {[
                  "Approve all pending restaurants in PostgreSQL",
                  "Set restaurant commission to 8% and delivery fee to ₹25",
                  "Calculate monthly profit for 300 orders/day at ₹350 AOV",
                  "Verify CGST Sec 9(5) 5% and Income Tax Sec 194-O 0.1% TDS settings",
                  "Enable ₹15 Rider Rain Bonus for active delivery zones",
                  "Log high-priority alert for weekend food preparation rush",
                ].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={aiExecuting}
                    onClick={() => handleRunAiCommand(preset)}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-800 text-[11px] font-semibold text-left transition-colors"
                  >
                     {preset}
                  </button>
                ))}
              </div>
            </div>

            {aiHistory.length > 0 && (
              <div className="space-y-2 pt-3 border-t border-slate-800">
                {aiHistory.map((item) => {
                  const isCurrentSpeaking = speakingId === item.id;
                  return (
                    <div
                      key={item.id}
                      className="p-4 rounded-xl bg-slate-900 border border-slate-800 text-xs space-y-2 shadow-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-black text-emerald-400">
                            Founder:
                          </span>
                          <span className="text-white font-semibold">
                            {item.command}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-[10px] text-slate-500">
                            {item.time}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleSpeakText(item.id, item.response)}
                            className={`p-1.5 rounded-lg transition-colors ${
                              isCurrentSpeaking
                                ? "bg-emerald-500/30 text-emerald-300"
                                : "bg-slate-800 hover:bg-slate-700 text-slate-300"
                            }`}
                            title="Listen to UMAR AI voice response"
                          >
                            {isCurrentSpeaking ? (
                              <VolumeX className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <Volume2 className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </div>

                      <div className="bg-slate-950/70 p-3 rounded-lg border border-slate-800 text-slate-200 whitespace-pre-line leading-relaxed">
                        {item.response}
                      </div>

                      {item.imageUrls && item.imageUrls.length > 0 && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                          {item.imageUrls.map((imgUrl, imgIdx) => (
                            <div
                              key={imgIdx}
                              className="relative rounded-xl overflow-hidden border border-slate-700 bg-slate-950 aspect-square group shadow-md"
                            >
                              <img
                                src={imgUrl}
                                alt={`Generated asset ${imgIdx + 1}`}
                                className="w-full h-full object-cover transition-transform group-hover:scale-105"
                              />
                              <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/75 text-[10px] font-mono text-emerald-400 border border-emerald-500/30">
                                Google Imagen 3
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {item.videoUrl && (
                        <div className="pt-1">
                          <video
                            src={item.videoUrl}
                            controls
                            className="w-full rounded-xl border border-slate-700 bg-slate-950 max-h-72"
                          />
                        </div>
                      )}

                      {item.appliedAction && (
                        <div className="flex items-center gap-2 pt-1 text-[11px]">
                          <span className="px-2 py-0.5 rounded font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 flex items-center gap-1">
                            <CheckCircle2 className="h-3 w-3" />
                            <span>Action Verified:</span>
                          </span>
                          <span className="text-slate-300 font-medium">
                            {item.appliedAction.detail}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {activeWorldId === "umarai" && currentTabId === "teams" && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div>
              <h2 className="text-base font-black text-slate-900">
                 16 Specialist Platform Teams
              </h2>
              <p className="text-xs text-slate-600">
                Every specialist team powers a real part of your platform. Click
                any team to open its workspace.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {SIXTEEN_SPECIALIST_TEAMS.map((team) => (
                <div
                  key={team.id}
                  className="p-4 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-3"
                >
                  <div>
                    <h3 className="text-xs md:text-sm font-black text-slate-900">
                      {team.name}
                    </h3>
                    <p className="text-xs text-slate-600 mt-0.5">{team.role}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => selectWorld(team.worldId, team.tabId)}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-emerald-600 text-white text-xs font-bold shrink-0"
                  >
                    Open
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {activeWorldId === "umarai" && currentTabId === "benchmarks" && (
          <Suspense
            fallback={
              <WorldSuspenseShield
                worldTitle="Algorithm & AI Model Settings"
                emoji="AI"
              />
            }
          >
            <AlgorithmSettings />
          </Suspense>
        )}

        {/* ===================================================================
            WORLD 7 (`design`) SUB-CATEGORY TABS
        =================================================================== */}
        {activeWorldId === "design" && currentTabId === "app-look" && (
          <Suspense
            fallback={
              <WorldSuspenseShield
                worldTitle="Customer App Theme & Colors"
                emoji="APP"
              />
            }
          >
            <CustomerAppUiSettings section="theme" />
          </Suspense>
        )}

        {activeWorldId === "design" && currentTabId === "banners" && (
          <Suspense
            fallback={
              <WorldSuspenseShield
                worldTitle="Storefront Promo Banners"
                emoji="UI"
              />
            }
          >
            <CustomerAppUiSettings section="banners" />
          </Suspense>
        )}

        {activeWorldId === "design" && currentTabId === "app-builder" && (
          <Suspense
            fallback={
              <WorldSuspenseShield
                worldTitle="Bottom Navigation Builder"
                emoji="UI"
              />
            }
          >
            <CustomerAppUiSettings section="navigation" />
          </Suspense>
        )}

        {activeWorldId === "design" && currentTabId === "design-studio" && (
          <Suspense
            fallback={
              <WorldSuspenseShield
                worldTitle="Visual Token & SDUI Studio"
                emoji="UI"
              />
            }
          >
            <CustomerAppUiSettings section="cards" />
          </Suspense>
        )}

        {activeWorldId === "design" && currentTabId === "media-studio" && (
          <Suspense
            fallback={
              <WorldSuspenseShield
                worldTitle="Home Sections Layout"
                emoji="UI"
              />
            }
          >
            <CustomerAppUiSettings section="sections" />
          </Suspense>
        )}

        {activeWorldId === "design" && currentTabId === "social-studio" && (
          <Suspense
            fallback={
              <WorldSuspenseShield
                worldTitle="All Storefront Controls"
                emoji="SOC"
              />
            }
          >
            <CustomerAppUiSettings section="all" />
          </Suspense>
        )}

        {/* ===================================================================
            WORLD 8 (`connections`) SUB-CATEGORY TABS
        =================================================================== */}
        {activeWorldId === "connections" && currentTabId === "plugins" && (
          <Suspense
            fallback={
              <WorldSuspenseShield
                worldTitle="Payment, SMS & AI Plugin Connectors"
                emoji="KEY"
              />
            }
          >
            <PluginConnectors />
          </Suspense>
        )}

        {activeWorldId === "connections" && currentTabId === "map-zones" && (
          <AdminErrorBoundary inline sectionName="Live Zone Map">
            <Suspense fallback={<LiveMapSkeleton />}>
              <LazyDeliveryZoneMap />
            </Suspense>
          </AdminErrorBoundary>
        )}

        {/* ===================================================================
            WORLD 9 (`alerts`) SUB-CATEGORY TABS
        =================================================================== */}
        {activeWorldId === "alerts" && currentTabId === "action-center" && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-black text-slate-900">
                   Live 6-Tier Action Center ({activeUnresolvedAlerts.length}{" "}
                  Open · {allAlerts.length} Total)
                </h2>
                <p className="text-xs text-slate-600">
                  Live alerts from your PostgreSQL database and Founder logs.
                </p>
              </div>
              <button
                type="button"
                onClick={() => selectSubTab("create-alert")}
                className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1.5"
              >
                <Plus className="h-3.5 w-3.5" /> Log New Operational Alert
              </button>
            </div>

            {/* 6-Tier Filter Bar */}
            <div className="flex flex-wrap gap-2">
              {(
                [
                  "ALL",
                  "EMERGENCY",
                  "DANGER",
                  "CRITICAL",
                  "HIGH",
                  "MEDIUM",
                  "LOW",
                ] as const
              ).map((tier) => (
                <button
                  key={tier}
                  type="button"
                  onClick={() => setSelectedAlertTierFilter(tier)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                    selectedAlertTierFilter === tier
                      ? "bg-slate-900 text-white border-slate-900"
                      : "bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200"
                  }`}
                >
                  {tier === "ALL" ? `All Tiers (${allAlerts.length})` : tier}
                </button>
              ))}
            </div>

            {filteredAlerts.length === 0 ? (
              <div className="p-8 rounded-xl bg-slate-50 border border-dashed border-slate-200 text-center">
                <CheckCircle2 className="h-8 w-8 text-emerald-600 mx-auto mb-2" />
                <p className="text-sm font-bold text-slate-900">
                  Zero Alerts in This Tier
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Your PostgreSQL operations are clear for this filter.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {filteredAlerts.map((alert) => (
                  <div
                    key={alert.id}
                    className={`p-4 rounded-xl border flex flex-col md:flex-row md:items-center justify-between gap-4 ${
                      alert.resolved
                        ? "bg-slate-50 border-slate-200 opacity-70"
                        : "bg-white border-slate-300 shadow-2xs"
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`text-[10px] font-black px-2.5 py-0.5 rounded uppercase ${
                            alert.tier === "EMERGENCY" ||
                            alert.tier === "DANGER" ||
                            alert.tier === "CRITICAL"
                              ? "bg-rose-100 text-rose-800 border border-rose-200"
                              : alert.tier === "HIGH"
                              ? "bg-orange-100 text-orange-900 border border-orange-200"
                              : "bg-blue-100 text-blue-800 border border-blue-200"
                          }`}
                        >
                          {alert.tier}
                        </span>
                        <span className="text-xs font-bold text-slate-500">
                          {alert.category}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          · {alert.createdAt}
                        </span>
                      </div>
                      <h3 className="text-sm font-black text-slate-900">
                        {alert.title}
                      </h3>
                      <p className="text-xs text-slate-600">
                        <strong>What happened:</strong> {alert.whatHappened}
                      </p>
                      <p className="text-xs text-emerald-700 font-semibold">
                        <strong>Next step:</strong> {alert.recommendedAction}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {alert.targetWorld && (
                        <button
                          type="button"
                          onClick={() =>
                            selectWorld(
                              alert.targetWorld!,
                              alert.targetTab || "dashboard"
                            )
                          }
                          className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-emerald-600 text-white text-xs font-bold"
                        >
                          {alert.actionButtonLabel}
                        </button>
                      )}
                      {!alert.resolved ? (
                        <button
                          type="button"
                          onClick={() => handleResolveAlert(alert.id)}
                          className="px-3.5 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-xs font-bold"
                        >
                          Mark Resolved
                        </button>
                      ) : (
                        <span className="px-3 py-1.5 rounded-lg bg-emerald-100 text-emerald-800 text-xs font-bold">
                          Resolved
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {activeWorldId === "alerts" && currentTabId === "create-alert" && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <h2 className="text-base font-black text-slate-900">
               Log a Real Operational Alert (Saved to PostgreSQL)
            </h2>
            <form onSubmit={handleCreateCustomAlert} className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Priority Tier (6 Tiers)
                  </label>
                  <select
                    value={newAlertTier}
                    onChange={(e) =>
                      setNewAlertTier(e.target.value as AlertTier)
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold bg-white"
                  >
                    <option value="EMERGENCY">1. EMERGENCY</option>
                    <option value="DANGER">2. DANGER</option>
                    <option value="CRITICAL">3. CRITICAL</option>
                    <option value="HIGH">4. HIGH</option>
                    <option value="MEDIUM">5. MEDIUM</option>
                    <option value="LOW">6. LOW</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Business Area
                  </label>
                  <input
                    type="text"
                    value={newAlertCategory}
                    onChange={(e) => setNewAlertCategory(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs bg-white"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Alert Title
                </label>
                <input
                  type="text"
                  value={newAlertTitle}
                  onChange={(e) => setNewAlertTitle(e.target.value)}
                  placeholder="Example: Call new restaurant partner in Indiranagar to verify FSSAI certificate"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs bg-white"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  What Happened / Context
                </label>
                <input
                  type="text"
                  value={newAlertDetails}
                  onChange={(e) => setNewAlertDetails(e.target.value)}
                  placeholder="Plain-English explanation..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs bg-white"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Recommended Next Step
                </label>
                <input
                  type="text"
                  value={newAlertAction}
                  onChange={(e) => setNewAlertAction(e.target.value)}
                  placeholder="Action to resolve..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs bg-white"
                />
              </div>
              <button
                type="submit"
                className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black"
              >
                Save Alert to Action Center
              </button>
            </form>
          </section>
        )}

        {activeWorldId === "alerts" && currentTabId === "fair-policy" && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <h2 className="text-base font-black text-slate-900">
               Fair Partner Protection Rules (Zero Unfair Blocking)
            </h2>
            <p className="text-xs text-slate-600">
              OrderKing protects local restaurants and delivery riders from
              sudden automated account bans.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                <h3 className="text-sm font-black text-slate-900">
                  1. 14-Day FSSAI Renewal Grace
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  If a restaurant has applied for FoSCoS renewal, their kitchen
                  stays open for 14 days while they upload the new certificate.
                </p>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                <h3 className="text-sm font-black text-slate-900">
                  2. Zero Rider Penalty for Traffic or Rain
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  Riders are never fined or blocked for weather delays, kitchen
                  prep delays, or apartment gate waits.
                </p>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                <h3 className="text-sm font-black text-slate-900">
                  3. Human Review Before Any Pause
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  Only the Founder can approve pausing a partner account after
                  inspecting real evidence.
                </p>
              </div>
            </div>
          </section>
        )}

        {/* ===================================================================
            WORLD 10 (`settings`) SUB-CATEGORY TABS
        =================================================================== */}
        {activeWorldId === "settings" && currentTabId === "all-worlds" && (
          <div className="space-y-5">
            {TEN_WORLDS.map((w) => (
              <WorldSettingsPanel
                key={w.id}
                world={w}
                values={worldSettings[w.id] || w.defaultSettings}
                onChange={(key, val) => updateField(w.id, key, val)}
                onSave={() => handleSaveWorldSettings(w.id)}
                isSaving={savingWorldId === w.id}
                boxTitle={`${w.emoji} ${w.title}`}
              />
            ))}
          </div>
        )}

        {activeWorldId === "settings" && currentTabId === "languages" && (
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <h2 className="text-base font-black text-slate-900">
               10 Indian Food Delivery Benchmark Languages
            </h2>
            <p className="text-xs text-slate-600">
              Active across Customer App, Restaurant Partner App, and Delivery
              Rider voice guidance.
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5">
              {INDIAN_23_LANGUAGES_LIST.map((lang) => (
                <div
                  key={lang}
                  className="p-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-800 flex items-center justify-between"
                >
                  <span>{lang}</span>
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                </div>
              ))}
            </div>
          </section>
        )}

        {activeWorldId === "settings" && currentTabId === "activity-log" && (
          <section className="bg-slate-950 text-white rounded-2xl border border-slate-800 p-5 shadow-xs space-y-3">
            <h2 className="text-base font-black text-white">
               Real Session & PostgreSQL Activity Log
            </h2>
            <div className="space-y-2">
              {activityLog.length === 0 ? (
                <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-400">
                  No PostgreSQL audit log entries recorded yet.
                </div>
              ) : (
                activityLog.map((entry) => (
                  <div
                    key={entry.id}
                    className="p-3 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-between text-xs"
                  >
                    <span className="text-slate-200">{entry.text}</span>
                    <span className="text-[10px] text-slate-400 shrink-0">
                      {entry.time}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>
        )}

        {/* Fallback Card: Default view if tab is unmatched */}
            {(!currentWorld.tabs.some((t) => t.id === currentTabId) ||
              !worldAllowedTabs.includes(currentTabId)) && (
              <section className="bg-white rounded-2xl border border-slate-200 p-8 shadow-xs text-center space-y-4">
                <div className="h-12 w-12 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center text-2xl mx-auto">
                  {currentWorld.emoji}
                </div>
                <div>
                  <h2 className="text-base font-black text-slate-900">
                    {currentWorld.title}
                  </h2>
                  <p className="text-xs text-slate-600 mt-1 max-w-md mx-auto">
                    {currentWorld.explanation}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => selectSubTab("dashboard")}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs inline-flex items-center gap-1.5 shadow-xs transition-colors"
                >
                  <span>Open {currentWorld.navLabel} Dashboard</span>
                </button>
              </section>
            )}
          </div>
        </Suspense>
      </AdminErrorBoundary>
    </main>

      {/* =====================================================================
          ENTERPRISE DUAL-VERTICAL BOTTOM NAVIGATION BAR
          Clearly separated: OrderKing Food Delivery | KingPay Fintech & Travel | System
      ===================================================================== */}
      <nav
        aria-label="Navigation"
        className="fixed bottom-0 inset-x-0 z-50 bg-slate-950/95 backdrop-blur-md border-t border-slate-800 shadow-2xl"
      >
        <div className="max-w-7xl mx-auto px-2 py-1">
          <div className="hidden sm:flex items-center justify-between text-[10px] font-bold px-2 pb-1 border-b border-slate-800/80 mb-1">
            <span className="text-orange-400">OrderKing Delivery</span>
            <span className="text-emerald-400">KingPay Fintech &amp; Travel</span>
            <span className="text-slate-400">Platform Management</span>
          </div>
          <div className="grid grid-cols-5 sm:grid-cols-10 gap-1">
            {TEN_WORLDS.map((world) => {
              const isSelected = activeWorldId === world.id;
              const showAlertBadge =
                world.id === "alerts" && activeUnresolvedAlerts.length > 0;
              const WorldIcon = world.icon || Home;
              return (
                <button
                  key={world.id}
                  type="button"
                  onClick={() => selectWorld(world.id, "dashboard")}
                  className={`relative flex flex-col items-center justify-center py-1.5 px-1 rounded-xl transition-all ${
                    isSelected
                      ? "bg-emerald-600 text-white font-bold shadow-sm"
                      : "text-slate-400 hover:text-white hover:bg-slate-900 font-medium"
                  }`}
                >
                  <WorldIcon className="h-4 w-4" />
                  <span className="text-[10px] mt-1 tracking-tight truncate max-w-full">
                    {world.navLabel}
                  </span>
                  {showAlertBadge && (
                    <span className="absolute top-1 right-2 h-4 min-w-4 px-1 rounded-full bg-rose-500 text-white text-[9px] font-bold flex items-center justify-center">
                      {activeUnresolvedAlerts.length}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </nav>
    </div>
  );
}

// ============================================================================
// 5. REUSABLE CLEAN UI BUILDING BLOCKS
// ============================================================================

function ResultMetricCard({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70">
      <p className="text-xs font-bold text-slate-500">{label}</p>
      <p className="text-2xl font-black text-slate-900 mt-1">{value}</p>
      <p className="text-[11px] text-emerald-700 font-semibold mt-1">{sub}</p>
    </div>
  );
}

function ActionCard({
  title,
  description,
  buttonLabel,
  onClick,
  urgent = false,
}: {
  title: string;
  description: string;
  buttonLabel: string;
  onClick: () => void;
  urgent?: boolean;
}) {
  return (
    <div
      className={`p-4 rounded-xl border flex flex-col justify-between gap-3 ${
        urgent
          ? "bg-orange-50/70 border-orange-300"
          : "bg-slate-50/70 border-slate-200"
      }`}
    >
      <div>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-black text-slate-900">{title}</h3>
          {urgent && (
            <span className="text-[10px] font-black px-2 py-0.5 rounded bg-orange-200 text-orange-950">
              Action Needed
            </span>
          )}
        </div>
        <p className="text-xs text-slate-600 mt-1 leading-relaxed">
          {description}
        </p>
      </div>
      <button
        type="button"
        onClick={onClick}
        className="w-full py-2 px-3 rounded-xl bg-slate-900 hover:bg-emerald-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors"
      >
        <span>{buttonLabel}</span>
        <ChevronRight className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

function WorldSettingsPanel({
  world,
  values,
  onChange,
  onSave,
  isSaving,
  boxTitle,
}: {
  world: WorldDefinition;
  values: Record<string, any>;
  onChange: (key: string, value: any) => void;
  onSave: () => void;
  isSaving: boolean;
  boxTitle: string;
}) {
  return (
    <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
        <div>
          <span className="text-[11px] font-black uppercase tracking-wider text-indigo-700 bg-indigo-50 px-2.5 py-0.5 rounded-md border border-indigo-200">
            PostgreSQL `platform_settings` + Local Backup
          </span>
          <h2 className="text-base font-black text-slate-900 mt-1.5">
            {boxTitle}
          </h2>
        </div>
        <button
          type="button"
          disabled={isSaving}
          onClick={onSave}
          className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-black flex items-center justify-center gap-2 shadow-xs transition-colors shrink-0"
        >
          <Save className="h-4 w-4" />
          <span>
            {isSaving ? "Saving to PostgreSQL..." : "Save Settings"}
          </span>
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {world.settingsFields.map((field) => {
          const currentVal =
            values[field.key] !== undefined
              ? values[field.key]
              : field.defaultValue;

          return (
            <div
              key={field.key}
              className="p-4 rounded-xl border border-slate-200 bg-slate-50/60 flex flex-col justify-between gap-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <label className="text-xs md:text-sm font-black text-slate-900">
                    {field.label}
                  </label>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {field.description}
                  </p>
                </div>

                {field.type === "toggle" && (
                  <button
                    type="button"
                    onClick={() => onChange(field.key, !currentVal)}
                    aria-label={field.label}
                    className={`shrink-0 w-12 h-6 rounded-full flex items-center px-1 transition-colors ${
                      currentVal ? "bg-emerald-600" : "bg-slate-300"
                    }`}
                  >
                    <span
                      className={`w-4 h-4 bg-white rounded-full shadow-xs transition-transform ${
                        currentVal ? "translate-x-6" : "translate-x-0"
                      }`}
                    />
                  </button>
                )}
              </div>

              {field.type === "number" && (
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    value={currentVal}
                    onChange={(e) =>
                      onChange(
                        field.key,
                        e.target.value === "" ? 0 : Number(e.target.value)
                      )
                    }
                    aria-label={field.label}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-900 focus:outline-none focus:border-emerald-500"
                  />
                  {field.unit && (
                    <span className="text-xs font-bold text-slate-500 shrink-0">
                      {field.unit}
                    </span>
                  )}
                </div>
              )}

              {field.type === "text" && (
                <input
                  type="text"
                  value={String(currentVal ?? "")}
                  onChange={(e) => onChange(field.key, e.target.value)}
                  aria-label={field.label}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-900 focus:outline-none focus:border-emerald-500"
                />
              )}

              {field.type === "select" && (
                <select
                  value={String(currentVal ?? "")}
                  onChange={(e) => onChange(field.key, e.target.value)}
                  aria-label={field.label}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-900 focus:outline-none focus:border-emerald-500"
                >
                  {(field.options || []).map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
