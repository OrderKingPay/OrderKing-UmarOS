import { createServerFn, createMiddleware } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { platformConfig } from "@/lib/platform-config";
import { notificationChannelStatus } from "@/lib/adapters/notifications";
import { storageAdapter } from "@/lib/adapters/storage";
import { dispatchAdapter } from "@/lib/adapters/dispatch";
import { getBankingGatewayStatus } from "@/lib/adapters/banking-gateway";
import { newId } from "@/lib/utils";
import { loadMemberships, writeAudit } from "./helpers";
import { validateUpload } from "@/lib/adapters/storage";

import { type DynamicCustomizationState } from "@orderking/ui";

export function buildPartnerCustomizationState(): DynamicCustomizationState {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    designTokens: {
      palette: {
        primary: platformConfig.theme.primary,
        primaryForeground: "#FFFFFF",
        primaryFg: "#FFFFFF",
        background: platformConfig.theme.background,
        bg: platformConfig.theme.background,
        surface: platformConfig.theme.surface,
        surfaceElevated: "#251E1B",
        surface2: "#251E1B",
        foreground: platformConfig.theme.text,
        fg: platformConfig.theme.text,
        muted: platformConfig.theme.textMuted,
        subtle: "#9A8D82",
        accent: platformConfig.theme.accent,
        border: platformConfig.theme.border,
        borderStrong: "#D3C4B0",
        danger: platformConfig.theme.danger,
        success: platformConfig.theme.success,
        warn: platformConfig.theme.warning,
        card: "#1C1714",
      },
      radius: {
        xsPx: 4,
        smPx: 8,
        mdPx: 12,
        lgPx: 16,
        xlPx: 24,
        full: false,
      },
      shadows: {
        sm: "0 1px 2px 0 rgba(0, 0, 0, 0.05)",
        md: "0 4px 6px -1px rgba(0, 0, 0, 0.1)",
        lg: "0 10px 15px -3px rgba(0, 0, 0, 0.1)",
      },
    },
    commissionConfig: {
      standardDeliveryBps: platformConfig.commission.defaultDeliveryCommissionBps,
      dineInBps: platformConfig.commission.defaultDineInCommissionBps,
      minDeliveryBps: 1800,
      maxDeliveryBps: 3500,
      defaultBps: platformConfig.commission.defaultBps,
      tiers: platformConfig.commission.tierList.map((t) => ({
        key: t.key,
        bps: t.bps,
        percentage: t.percentage,
        label: t.label,
        description: t.description,
      })),
    },
    merchantBranding: {
      appName: platformConfig.brand.appName,
      shortAppName: platformConfig.brand.shortAppName,
      restaurantFacingBrandName: platformConfig.brand.restaurantFacingBrandName,
      tagline: platformConfig.brand.tagline,
      logo: platformConfig.brand.restaurantFacingLogo,
      darkLogo: platformConfig.brand.darkLogo,
      lightLogo: platformConfig.brand.lightLogo,
      primaryColor: platformConfig.theme.primary,
      accentColor: platformConfig.theme.accent,
      supportEmail: platformConfig.support.email,
    },
    textOverrides: {},
    featureSwitches: platformConfig.featureFlags,
  };
}

export function getAiAdapterStatus() {
  const hasGemini = Boolean(process.env.GEMINI_API_KEY);
  const hasOpenAI = Boolean(process.env.OPENAI_API_KEY);
  const hasXAI = Boolean(process.env.XAI_API_KEY);
  const provider = hasGemini ? "Google Gemini" : hasOpenAI ? "OpenAI" : hasXAI ? "xAI" : "UNCONFIGURED";
  return {
    connected: hasGemini || hasOpenAI || hasXAI,
    provider,
  };
}

export async function loadPartnerCustomizationState(sqlInstance?: any): Promise<DynamicCustomizationState> {
  const base = buildPartnerCustomizationState();
  let sql = sqlInstance;
  if (!sql) {
    try {
      const { getSql } = await import("@/lib/db");
      sql = await getSql();
    } catch {
      return base;
    }
  }
  const applyCustomizationRecord = (key: string, rawVal: unknown) => {
    try {
      const val = typeof rawVal === "string" ? JSON.parse(rawVal) : rawVal;
      if (!val || typeof val !== "object") return;
      if (key === "commission_settings") {
        base.commissionConfig = { ...base.commissionConfig, ...val };
      } else if (key === "pricing_delivery_rules") {
        const currentComm = base.commissionConfig!;
        const deliveryBps = Number(
          (val as any).platformCommissionBps ??
            (val as any).standardDeliveryBps ??
            currentComm.standardDeliveryBps,
        );
        const dineInBps = Number(
          (val as any).dineInCommissionBps ??
            (val as any).dineInBps ??
            currentComm.dineInBps,
        );
        base.commissionConfig = {
          ...currentComm,
          standardDeliveryBps: Number.isFinite(deliveryBps)
            ? deliveryBps
            : currentComm.standardDeliveryBps,
          dineInBps: Number.isFinite(dineInBps)
            ? dineInBps
            : currentComm.dineInBps,
        };
      } else if (key === "platform_modules") {
        base.featureSwitches = { ...base.featureSwitches, ...val };
      } else if (
        key === "platform_customization" ||
        key === "partner_customization" ||
        key === "branding_customization" ||
        key === "dynamic_branding"
      ) {
        if ((val as any).designTokens) {
          base.designTokens = { ...base.designTokens, ...(val as any).designTokens };
        }
        if ((val as any).commissionConfig) {
          base.commissionConfig = { ...base.commissionConfig, ...(val as any).commissionConfig };
        }
        if ((val as any).merchantBranding) {
          base.merchantBranding = { ...base.merchantBranding, ...(val as any).merchantBranding };
        }
        if ((val as any).featureSwitches) {
          base.featureSwitches = { ...base.featureSwitches, ...(val as any).featureSwitches };
        }
        if ((val as any).textOverrides) {
          base.textOverrides = { ...base.textOverrides, ...(val as any).textOverrides };
        }
      }
    } catch (parseErr) {
      console.warn(`[PartnerBootstrap] Ignored malformed customization JSON for ${key}:`, parseErr);
    }
  };

  try {
    const rows = await sql`
      SELECT key, value_json FROM platform_settings
      WHERE key IN ('platform_customization', 'partner_customization', 'branding_customization', 'commission_settings')
    `;
    if (rows && rows.length > 0) {
      for (const row of rows) {
        applyCustomizationRecord(String(row.key), row.value_json);
      }
    }
  } catch {
    // Table may use HDmaster org_id/settings_json schema
  }

  try {
    const appCfgRows = await sql`
      SELECT key, value_json FROM app_configurations
      WHERE key IN ('platform_customization', 'partner_customization', 'branding_customization', 'commission_settings', 'pricing_delivery_rules', 'platform_modules', 'dynamic_branding')
    `;
    if (appCfgRows && appCfgRows.length > 0) {
      for (const row of appCfgRows) {
        applyCustomizationRecord(String(row.key), row.value_json);
      }
    }
  } catch {
    // non-fatal
  }

  try {
    const orgSettings = await sql`
      SELECT org_id, settings_json FROM platform_settings
      WHERE org_id IN ('default', 'partner', 'orderking')
      LIMIT 3
    `;
    if (orgSettings && orgSettings.length > 0) {
      for (const row of orgSettings) {
        applyCustomizationRecord("platform_customization", row.settings_json);
      }
    }
  } catch {
    // non-fatal
  }
  return base;
}

export const optionalAuthMiddleware = createMiddleware({ type: "function" })
  .client(async ({ next }) => {
    let bearerToken: string | undefined;
    try {
      const { getBearerToken } = await import("@/lib/auth/client");
      bearerToken = getBearerToken() ?? undefined;
    } catch {
      bearerToken = undefined;
    }
    return next({ sendContext: { bearerToken } });
  })
  .server(async ({ next, context }) => {
    return next({ context: { bearerToken: (context as any)?.bearerToken } });
  });

export const getBootstrap = createServerFn({ method: "GET" })
  .middleware([optionalAuthMiddleware])
  .handler(async ({ context }) => {
    let userId: string | null = null;
    try {
      const { getSessionUser } = await import("@/lib/auth/verify.server");
      const u = await getSessionUser((context as any)?.bearerToken);
      userId = u?.id || null;
    } catch (authErr) {
      console.warn("[PartnerBootstrap] Optional session lookup failed:", authErr);
    }

    const customization = await loadPartnerCustomizationState();
    const bankingStatus = getBankingGatewayStatus();
    const aiAdapter = getAiAdapterStatus();

    if (!userId) {
      return {
        userId: null,
        memberships: [],
        branding: {
          appName: platformConfig.brand.appName,
          tagline: platformConfig.brand.tagline,
          restaurantFacingBrandName: platformConfig.brand.restaurantFacingBrandName,
          logo: platformConfig.brand.restaurantFacingLogo,
          primary: platformConfig.theme.primary,
          supportEmail: platformConfig.support.email,
        },
        customization,
        featureFlags: platformConfig.featureFlags,
        adapters: {
          notifications: notificationChannelStatus(),
          storage: { connected: storageAdapter.connected, provider: storageAdapter.provider },
          dispatch: { connected: dispatchAdapter.connected, provider: dispatchAdapter.provider },
          payments: {
            connected: bankingStatus.readyForLivePayouts,
            provider: bankingStatus.activeProvider,
            status: bankingStatus.status,
            instructions: bankingStatus.instructions,
          },
          banking: bankingStatus,
          ai: aiAdapter,
        },
        commissionOptionsBps: [...platformConfig.commission.allowedBps],
      };
    }

    try {
      const sql = await getSql();
      const memberships = await loadMemberships(sql, userId);
      return {
        userId,
        memberships,
        branding: {
          appName: platformConfig.brand.appName,
          tagline: platformConfig.brand.tagline,
          restaurantFacingBrandName: platformConfig.brand.restaurantFacingBrandName,
          logo: platformConfig.brand.restaurantFacingLogo,
          primary: platformConfig.theme.primary,
          supportEmail: platformConfig.support.email,
        },
        customization,
        featureFlags: platformConfig.featureFlags,
        adapters: {
          notifications: notificationChannelStatus(),
          storage: { connected: storageAdapter.connected, provider: storageAdapter.provider },
          dispatch: { connected: dispatchAdapter.connected, provider: dispatchAdapter.provider },
          payments: {
            connected: bankingStatus.readyForLivePayouts,
            provider: bankingStatus.activeProvider,
            status: bankingStatus.status,
            instructions: bankingStatus.instructions,
          },
          banking: bankingStatus,
          ai: aiAdapter,
        },
        commissionOptionsBps: [...platformConfig.commission.allowedBps],
      };
    } catch (error) {
      console.error("[getBootstrap] Failed DB connect:", error);
      return {
        userId,
        memberships: [],
        branding: {
          appName: platformConfig.brand.appName,
          tagline: platformConfig.brand.tagline,
          restaurantFacingBrandName: platformConfig.brand.restaurantFacingBrandName,
          logo: platformConfig.brand.restaurantFacingLogo,
          primary: platformConfig.theme.primary,
          supportEmail: platformConfig.support.email,
        },
        customization,
        featureFlags: platformConfig.featureFlags,
        adapters: {
          notifications: notificationChannelStatus(),
          storage: { connected: storageAdapter.connected, provider: storageAdapter.provider },
          dispatch: { connected: dispatchAdapter.connected, provider: dispatchAdapter.provider },
          payments: {
            connected: bankingStatus.readyForLivePayouts,
            provider: bankingStatus.activeProvider,
            status: bankingStatus.status,
            instructions: bankingStatus.instructions,
          },
          banking: bankingStatus,
          ai: aiAdapter,
        },
        commissionOptionsBps: [...platformConfig.commission.allowedBps],
      };
    }
  });

export async function resolveRestaurantCityAndZone(
  sql: Sql,
  rest: {
    city_id?: unknown;
    zone_id?: unknown;
    city?: unknown;
    service_area?: unknown;
    address?: unknown;
  },
  fallbackLat: number | null,
  fallbackLng: number | null,
  outlets: Array<{ zone_id?: string | null }> = [],
): Promise<{ cityId: string | null; zoneId: string | null; cityName: string }> {
  let resolvedCityId = "";
  let resolvedZoneId = "";
  let resolvedCityName = "";

  try {
    const rawCityId = rest.city_id ? String(rest.city_id).trim() : "";
    if (rawCityId && rawCityId !== "city_1") {
      const cRows = await sql<{ id: string; name: string }>`
        select id, name from cities where id = ${rawCityId} limit 1
      `.catch((err) => {
        console.warn("[LocationResolver] City lookup error:", err);
        return [];
      });
      if (cRows[0]) {
        resolvedCityId = cRows[0].id;
        resolvedCityName = cRows[0].name;
      }
    }

    const rawZoneId = rest.zone_id ? String(rest.zone_id).trim() : "";
    if (rawZoneId && rawZoneId !== "zne_1") {
      const zRows = await sql<{ id: string; city_id: string | null }>`
        select id, city_id from service_zones where id = ${rawZoneId} limit 1
      `.catch((err) => {
        console.warn("[LocationResolver] Zone lookup error:", err);
        return [];
      });
      if (zRows[0]) {
        resolvedZoneId = zRows[0].id;
        if (!resolvedCityId && zRows[0].city_id && zRows[0].city_id !== "city_1") {
          resolvedCityId = zRows[0].city_id;
        }
      }
    }

    if (!resolvedZoneId) {
      const candidateZoneIds = outlets
        .map((o) => (o.zone_id ? String(o.zone_id).trim() : ""))
        .filter((zId) => Boolean(zId) && zId !== "zne_1");
      if (candidateZoneIds.length > 0) {
        const zRows = await sql.query<{ id: string; city_id: string | null }>(
          `select id, city_id from service_zones where id = any($1::text[])`,
          [candidateZoneIds],
        ).catch((err) => {
          console.warn("[LocationResolver] Outlet zone batch lookup error:", err);
          return [];
        });
        const zMap = new Map(zRows.map((z) => [z.id, z]));
        for (const oZoneId of candidateZoneIds) {
          const match = zMap.get(oZoneId);
          if (match) {
            resolvedZoneId = match.id;
            if (!resolvedCityId && match.city_id && match.city_id !== "city_1") {
              resolvedCityId = match.city_id;
            }
            break;
          }
        }
      }
    }

    if (!resolvedCityId) {
      const allCities = await sql<{ id: string; name: string; state?: string | null; data_label?: string | null }>`
        select id, name, state, data_label from cities where active = true
      `.catch((err) => {
        console.warn("[LocationResolver] Active cities list error:", err);
        return [];
      });
      const cityText = String(rest.city || "").trim().toLowerCase();
      const areaText = String(rest.service_area || "").trim().toLowerCase();
      const addrText = String(rest.address || "").trim().toLowerCase();
      const realCities = allCities.filter(
        (c) => c.id !== "city_1" && c.name.trim().toLowerCase() !== "test",
      );
      const candidates = realCities.length > 0 ? realCities : allCities;

      const matchedCity =
        (cityText.length > 0
          ? candidates.find((c) => c.name.trim().toLowerCase() === cityText)
          : undefined) ||
        (areaText.length > 0
          ? candidates.find((c) => c.name.trim().toLowerCase() === areaText)
          : undefined) ||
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
      const zRows = await sql<{ id: string }>`
        select id from service_zones
        where city_id = ${resolvedCityId}
          and id <> 'zne_1'
        order by active desc, id asc
        limit 1
      `.catch((err) => {
        console.warn("[LocationResolver] City zone lookup error:", err);
        return [];
      });
      if (zRows[0]) resolvedZoneId = zRows[0].id;
    }

    if (
      !resolvedZoneId &&
      fallbackLat !== null &&
      fallbackLng !== null &&
      Number.isFinite(fallbackLat) &&
      Number.isFinite(fallbackLng) &&
      fallbackLat >= 6 &&
      fallbackLat <= 38 &&
      fallbackLng >= 68 &&
      fallbackLng <= 98
    ) {
      const rows = await sql<{
        id: string;
        city_id: string | null;
        name: string;
        center_lat: number | null;
        center_lng: number | null;
      }>`
        select id, city_id, name, center_lat, center_lng
        from service_zones
        where active = true
          and id <> 'zne_1'
          and lower(name) not like '%test%'
        order by id asc
      `.catch((err) => {
        console.warn("[LocationResolver] Geo zone list error:", err);
        return [];
      });
      const validZones = rows.filter((z) => {
        const zLat = Number(z.center_lat);
        const zLng = Number(z.center_lng);
        return Number.isFinite(zLat) && Number.isFinite(zLng) && (zLat !== 0 || zLng !== 0);
      });
      if (validZones.length > 0) {
        const { calculateHaversineDistanceKm } = await import("@/lib/osm-geocoder");
        let minDistance = Infinity;
        let closest = validZones[0];
        for (const z of validZones) {
          const dist = calculateHaversineDistanceKm(
            fallbackLat,
            fallbackLng,
            Number(z.center_lat),
            Number(z.center_lng),
          );
          if (dist < minDistance) {
            minDistance = dist;
            closest = z;
          }
        }
        resolvedZoneId = closest.id;
        if (!resolvedCityId && closest.city_id && closest.city_id !== "city_1") {
          resolvedCityId = closest.city_id;
        }
      }
    }

    if (!resolvedZoneId) {
      const fallbackZones = await sql<{ id: string; city_id: string | null; name: string }>`
        select id, city_id, name
        from service_zones
        where active = true
          and id <> 'zne_1'
          and lower(name) not like '%test%'
        order by id asc
      `.catch((err) => {
        console.warn("[LocationResolver] Fallback zone query error:", err);
        return [];
      });
      if (fallbackZones.length > 0) {
        const preferred =
          fallbackZones.find(
            (r) => r.id === "karimganj_core" || r.name.toLowerCase().includes("karimganj"),
          ) || fallbackZones[0];
        resolvedZoneId = preferred.id;
        if (!resolvedCityId && preferred.city_id && preferred.city_id !== "city_1") {
          resolvedCityId = preferred.city_id;
        }
      }
    }

    if (!resolvedCityId) {
      const fallbackCities = await sql<{ id: string; name: string }>`
        select id, name
        from cities
        where active = true
          and id <> 'city_1'
          and lower(name) <> 'test'
        order by case when data_label = 'LIVE' then 0 else 1 end asc, id asc
        limit 1
      `.catch((err) => {
        console.warn("[LocationResolver] Fallback city query error:", err);
        return [];
      });
      if (fallbackCities[0]) {
        resolvedCityId = fallbackCities[0].id;
        resolvedCityName = fallbackCities[0].name;
      }
    }

    if (resolvedCityId && !resolvedCityName) {
      const cRows = await sql<{ name: string }>`
        select name from cities where id = ${resolvedCityId} limit 1
      `.catch((err) => {
        console.warn("[LocationResolver] City name lookup error:", err);
        return [];
      });
      if (cRows[0]) resolvedCityName = cRows[0].name;
    }
  } catch {
    // Non-fatal fallback for isolated unit-test schemas
  }

  return {
    cityId: resolvedCityId || null,
    zoneId: resolvedZoneId || null,
    cityName: resolvedCityName,
  };
}

async function resolveNearestZoneId(sql: Sql, lat?: number | null, lng?: number | null): Promise<string> {
  const numLat = lat !== undefined && lat !== null && Number.isFinite(Number(lat)) ? Number(lat) : null;
  const numLng = lng !== undefined && lng !== null && Number.isFinite(Number(lng)) ? Number(lng) : null;
  const resolved = await resolveRestaurantCityAndZone(sql, {}, numLat, numLng);
  return resolved.zoneId || "karimganj_core";
}

export type CreateRestaurantDraftInput = {
  name: string;
  displayName: string;
  ownerName: string;
  phone: string;
  email: string;
  address: string;
  city?: string;
  landmark?: string;
  cuisine?: string;
  diet?: string;
  description?: string;
  lat?: number | string;
  lng?: number | string;
  serviceArea?: string;
};

export async function handleCreateRestaurantDraft(
  sql: Sql,
  userId: string,
  data: CreateRestaurantDraftInput,
) {
  const name = (data.name || "").trim();
  const displayName = (data.displayName || "").trim() || name;
  if (!name) throw new Error("Please enter your restaurant name to get started.");

  const rawLat =
    data.lat !== undefined && data.lat !== null && String(data.lat).trim() !== ""
      ? Number(data.lat)
      : null;
  const rawLng =
    data.lng !== undefined && data.lng !== null && String(data.lng).trim() !== ""
      ? Number(data.lng)
      : null;
  const outletLat = rawLat !== null && Number.isFinite(rawLat) ? rawLat : null;
  const outletLng = rawLng !== null && Number.isFinite(rawLng) ? rawLng : null;

  const location = await resolveRestaurantCityAndZone(
    sql,
    {
      city: data.city,
      service_area: data.serviceArea,
      address: data.address,
    },
    outletLat,
    outletLng,
  );
  const effectiveCity = (data.city || "").trim() || location.cityName;
  const effectiveServiceArea = (data.serviceArea || "").trim();
  const effectiveZoneId = location.zoneId || "karimganj_core";
  const outletArea = effectiveCity || effectiveServiceArea || "Main Area";

  // Reuse existing unsubmitted draft if present
  try {
    const existingDrafts = await sql<{ id: string; slug: string }>`
      select id, slug from restaurants
      where owner_user_id = ${userId}
        and verification_status = 'DRAFT'
        and (fssai_number is null or fssai_number = '')
      order by created_at desc
      limit 1
    `;
    if (existingDrafts.length > 0 && existingDrafts[0].id) {
      const existingId = existingDrafts[0].id;
      try {
        await sql`
          update restaurants
          set name = ${name},
              display_name = ${displayName},
              owner_name = ${(data.ownerName || "").trim()},
              phone = ${(data.phone || "").trim()},
              email = ${(data.email || "").trim()},
              address = ${(data.address || "").trim()},
              city = ${effectiveCity},
              service_area = ${effectiveServiceArea},
              city_id = coalesce(${location.cityId}, city_id),
              zone_id = coalesce(${location.zoneId}, zone_id),
              data_label = 'REAL',
              data_mode = 'LIVE',
              landmark = ${data.landmark?.trim() ?? ""},
              cuisine = ${data.cuisine?.trim() ?? ""},
              diet = ${data.diet ?? "NONVEG"},
              description = ${data.description?.trim() ?? ""},
              lat = ${outletLat},
              lng = ${outletLng},
              updated_at = now()
          where id = ${existingId}
        `;
      } catch {
        await sql`
          update restaurants
          set name = ${name},
              display_name = ${displayName},
              owner_name = ${(data.ownerName || "").trim()},
              phone = ${(data.phone || "").trim()},
              email = ${(data.email || "").trim()},
              address = ${(data.address || "").trim()},
              city = ${effectiveCity},
              landmark = ${data.landmark?.trim() ?? ""},
              cuisine = ${data.cuisine?.trim() ?? ""},
              diet = ${data.diet ?? "NONVEG"},
              description = ${data.description?.trim() ?? ""},
              lat = ${outletLat},
              lng = ${outletLng},
              data_label = 'REAL',
              updated_at = now()
          where id = ${existingId}
        `;
      }
      try {
        await sql`
          update restaurant_outlets
          set name = ${displayName},
              address_line = ${(data.address || "").trim()},
              area = ${outletArea},
              lat = coalesce(${outletLat}, lat),
              lng = coalesce(${outletLng}, lng),
              zone_id = ${effectiveZoneId},
              data_label = 'REAL'
          where restaurant_id = ${existingId}
        `;
      } catch {
        // Non-fatal if outlet sync not needed yet
      }
      return {
        ok: true as const,
        id: existingId,
        restaurantId: existingId,
        slug: existingDrafts[0].slug || "outlet",
        cityId: location.cityId,
        zoneId: location.zoneId,
        dataMode: "LIVE" as const,
      };
    }
  } catch (draftErr) {
    console.warn("[createRestaurantDraft] Non-fatal draft check error:", draftErr);
  }

  const restaurantId = newId("rst");
  const outletId = newId("out");
  const slug =
    (name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "outlet") +
    "-" +
    restaurantId.slice(-6);

  try {
    await sql`
      insert into restaurants (
        id, owner_user_id, slug, name, display_name, owner_name, phone, email,
        address, city, landmark, service_area, cuisine, diet, description,
        lat, lng, city_id, zone_id,
        verification_status, data_label, data_mode, active, status
      ) values (
        ${restaurantId}, ${userId}, ${slug}, ${name}, ${displayName},
        ${(data.ownerName || "").trim()}, ${(data.phone || "").trim()}, ${(data.email || "").trim()},
        ${(data.address || "").trim()}, ${effectiveCity}, ${data.landmark?.trim() ?? ""}, ${effectiveServiceArea},
        ${data.cuisine?.trim() ?? ""}, ${data.diet ?? "NONVEG"}, ${data.description?.trim() ?? ""},
        ${outletLat}, ${outletLng}, ${location.cityId}, ${location.zoneId},
        'DRAFT', 'REAL', 'LIVE', false, 'DRAFT'
      )
    `;
  } catch (primaryErr: any) {
    const errMsg = String(primaryErr?.message || primaryErr || "");
    if (!errMsg.includes("does not exist")) {
      throw primaryErr;
    }
    try {
      await sql`
        insert into restaurants (
          id, owner_user_id, name, display_name, owner_name, phone, email,
          address, landmark, cuisine, diet, description, verification_status, data_label, active, status
        ) values (
          ${restaurantId}, ${userId}, ${name}, ${displayName},
          ${(data.ownerName || "").trim()}, ${(data.phone || "").trim()}, ${(data.email || "").trim()},
          ${(data.address || "").trim()}, ${data.landmark?.trim() ?? ""},
          ${data.cuisine?.trim() ?? ""}, ${data.diet ?? "NONVEG"},
          ${data.description?.trim() ?? ""}, 'DRAFT', 'REAL', false, 'DRAFT'
        )
      `;
    } catch {
      await sql`
        insert into restaurants (
          id, owner_user_id, name, display_name, owner_name, phone, email,
          address, landmark, cuisine, diet, description, verification_status, data_label
        ) values (
          ${restaurantId}, ${userId}, ${name}, ${displayName},
          ${(data.ownerName || "").trim()}, ${(data.phone || "").trim()}, ${(data.email || "").trim()},
          ${(data.address || "").trim()}, ${data.landmark?.trim() ?? ""},
          ${data.cuisine?.trim() ?? ""}, ${data.diet ?? "NONVEG"},
          ${data.description?.trim() ?? ""}, 'DRAFT', 'REAL'
        )
      `;
    }
  }

  try {
    await sql`
      insert into outlets (id, restaurant_id, name, address, is_primary)
      values (${outletId}, ${restaurantId}, ${displayName}, ${(data.address || "").trim()}, true)
    `;
  } catch (e) {
    console.warn("[createRestaurantDraft] Non-fatal outlets insert error:", e);
  }

  try {
    await sql`
      insert into restaurant_outlets (id, restaurant_id, name, address_line, area, lat, lng, zone_id, active, data_label)
      values (${outletId}, ${restaurantId}, ${displayName}, ${(data.address || "").trim()}, ${outletArea}, ${outletLat}, ${outletLng}, ${effectiveZoneId}, false, 'REAL')
      on conflict (id) do update set active = false, data_label = 'REAL', zone_id = ${effectiveZoneId}
    `;
  } catch {
    try {
      await sql`
        insert into restaurant_outlets (id, restaurant_id, name, address_line, area, lat, lng, zone_id, active)
        values (${outletId}, ${restaurantId}, ${displayName}, ${(data.address || "").trim()}, ${outletArea}, ${outletLat}, ${outletLng}, ${effectiveZoneId}, false)
        on conflict (id) do update set active = false
      `;
    } catch {
      // Non-fatal if outlet already exists or schema table constraint handles migration
    }
  }

  try {
    await sql`
      insert into restaurant_staff (id, restaurant_id, outlet_id, user_id, role, is_active)
      values (${newId("stf")}, ${restaurantId}, ${outletId}, ${userId}, 'OWNER', true)
    `;
  } catch {
    try {
      await sql`
        insert into restaurant_staff (id, restaurant_id, outlet_id, user_id, role)
        values (${newId("stf")}, ${restaurantId}, ${outletId}, ${userId}, 'OWNER')
      `;
    } catch (staffErr) {
      console.warn("[createRestaurantDraft] Non-fatal staff insert error:", staffErr);
    }
  }

  const seedDays = [0, 1, 2, 3, 4, 5, 6];
  const hourIds = seedDays.map(() => newId("hrs"));
  try {
    await sql.query(
      `insert into restaurant_hours (id, restaurant_id, outlet_id, weekday, open_minutes, close_minutes)
       select v.id, $1, $2, v.weekday, $3, $4
       from unnest($5::text[], $6::int[]) as v(id, weekday)`,
      [restaurantId, outletId, 11 * 60, 22 * 60, hourIds, seedDays],
    );
  } catch (outletColErr) {
    try {
      await sql.query(
        `insert into restaurant_hours (id, restaurant_id, weekday, open_minutes, close_minutes)
         select v.id, $1, v.weekday, $2, $3
         from unnest($4::text[], $5::int[]) as v(id, weekday)`,
        [restaurantId, 11 * 60, 22 * 60, hourIds, seedDays],
      );
    } catch (hrsErr) {
      console.warn("[createRestaurantDraft] Failed seeding default hours:", hrsErr, outletColErr);
    }
  }

  try {
    await writeAudit(sql, {
      restaurantId,
      actorUserId: userId,
      action: "create_draft",
      entityType: "restaurant",
      entityId: restaurantId,
    });
  } catch (auditErr) {
    console.warn("[createRestaurantDraft] Non-fatal audit log error:", auditErr);
  }

  // HDmaster transition or external sync hook:
  // Safely wrap URL parsing and synchronization so draft creation NEVER fails due to external URL errors
  try {
    const hdUrl = process.env.HDMASTER_URL?.trim();
    if (hdUrl) {
      try {
        const parsed = new URL(hdUrl);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          // External sync isolated
        }
      } catch (urlErr) {
        console.warn("[createRestaurantDraft] HDMASTER_URL is not a valid absolute URL; ignoring external sync:", urlErr);
      }
    }
  } catch (syncErr) {
    console.warn("[createRestaurantDraft] External sync non-fatal error:", syncErr);
  }

  return {
    ok: true as const,
    restaurantId,
    cityId: location.cityId,
    zoneId: location.zoneId,
    verificationStatus: "DRAFT" as const,
    dataLabel: "REAL" as const,
    dataMode: "LIVE" as const,
  };
}

export const createRestaurantDraft = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: CreateRestaurantDraftInput) => d)
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    return handleCreateRestaurantDraft(sql, context.userId, data);
  });

export const updateRestaurantProfile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: {
    restaurantId?: string;
    name?: string;
    displayName?: string;
    ownerName?: string;
    phone?: string;
    email?: string;
    address?: string;
    city?: string;
    landmark?: string;
    serviceArea?: string;
    cuisine?: string;
    diet?: string;
    description?: string;
    gstin?: string;
    fssaiNumber?: string;
    fssaiLicenseNumber?: string;
    fboName?: string;
    pan?: string;
    prepMinutes?: number;
    peakPrepMinutes?: number;
    minOrderPaise?: number;
    packingPaise?: number;
    contactPersons?: string;
    lat?: number;
    lng?: number;
    deliveryAvailable?: boolean;
    weeklyHolidays?: string;
    bankAccount?: string;
    bankIfsc?: string;
    bankName?: string;
    openingTime?: string;
    closingTime?: string;
    businessStructure?: string;
    commissionBps?: number;
    [key: string]: any;
  }) => d)
  .handler(async ({ context, data }) => {
    const { withVendor } = await import("./helpers");
    return withVendor(context.userId, String(data.restaurantId ?? ""), "onboarding.edit", async (sql, ctx) => {
      const fields = [
        "name",
        "display_name",
        "owner_name",
        "phone",
        "email",
        "address",
        "city",
        "landmark",
        "service_area",
        "cuisine",
        "diet",
        "description",
        "gstin",
        "fssai_number",
        "fssai_license_number",
        "fssai_expiry_date",
        "fbo_name",
        "pan",
        "bank_account",
        "bank_ifsc",
        "bank_name",
        "bank_holder",
        "prep_minutes",
        "peak_prep_minutes",
        "min_order_paise",
        "packing_paise",
        "contact_persons",
        "lat",
        "lng",
        "delivery_available",
        "weekly_holidays",
      ] as const;
      const map: Record<string, string> = {
        name: "name",
        displayName: "display_name",
        ownerName: "owner_name",
        phone: "phone",
        email: "email",
        address: "address",
        city: "city",
        landmark: "landmark",
        serviceArea: "service_area",
        cuisine: "cuisine",
        diet: "diet",
        description: "description",
        gstin: "gstin",
        fssaiNumber: "fssai_number",
        fssaiLicenseNumber: "fssai_license_number",
        fssaiExpiryDate: "fssai_expiry_date",
        fboName: "fbo_name",
        pan: "pan",
        bankAccount: "bank_account",
        bankIfsc: "bank_ifsc",
        bankName: "bank_name",
        bankHolder: "bank_holder",
        prepMinutes: "prep_minutes",
        peakPrepMinutes: "peak_prep_minutes",
        minOrderPaise: "min_order_paise",
        packingPaise: "packing_paise",
        contactPersons: "contact_persons",
        lat: "lat",
        lng: "lng",
        deliveryAvailable: "delivery_available",
        weeklyHolidays: "weekly_holidays",
      };

      if (!data.fssaiNumber && data.fssaiLicenseNumber) {
        data.fssaiNumber = data.fssaiLicenseNumber;
      }
      if (!data.fssaiLicenseNumber && data.fssaiNumber) {
        data.fssaiLicenseNumber = data.fssaiNumber;
      }
      const { validateFssai, validatePan, validateIfsc, validateGstin } = await import("@/lib/merchant-kyc");
      if (data.fssaiNumber && data.fssaiNumber.trim() && !validateFssai(data.fssaiNumber.trim())) {
        throw new Error("Please enter a valid 14-digit FSSAI registration or license number.");
      }
      if (data.pan && data.pan.trim() && !validatePan(data.pan.trim())) {
        throw new Error("Please enter a valid 10-character PAN number (e.g. ABCDE1234F).");
      }
      if (data.bankIfsc && data.bankIfsc.trim() && !validateIfsc(data.bankIfsc.trim())) {
        throw new Error("Please enter a valid 11-character Bank IFSC code (e.g. HDFC0001234).");
      }
      if (data.gstin && data.gstin.trim() && !validateGstin(data.gstin.trim())) {
        throw new Error("Please enter a valid 15-character GSTIN, or leave blank if turnover is under ₹20 Lakhs.");
      }

      // Strict 1 km Geofence Enforcement:
      // Once an outlet is UNDER_REVIEW or VERIFIED, map pin adjustments are constrained to within 1 km (1,000 m).
      if (
        data.lat !== undefined &&
        data.lng !== undefined &&
        Number.isFinite(Number(data.lat)) &&
        Number.isFinite(Number(data.lng))
      ) {
        const curRows = await sql<{
          lat: number | null;
          lng: number | null;
          verification_status: string;
        }>`select lat, lng, verification_status from restaurants where id = ${ctx.restaurantId} limit 1`;
        const cur = curRows[0];
        if (cur) {
          const { validateOutletPinRelocation } = await import("@/lib/osm-geocoder");
          const check = validateOutletPinRelocation({
            verificationStatus: cur.verification_status,
            registeredLat: cur.lat,
            registeredLng: cur.lng,
            newLat: Number(data.lat),
            newLng: Number(data.lng),
            maxRadiusKm: 1.0,
          });
          if (!check.allowed) {
            throw new Error(check.reason || "Map pin adjustment exceeds 1 km limit.");
          }
        }
      }

      const pendingUpdates: Array<{ col: string; val: unknown }> = [];
      for (const [k, col] of Object.entries(map)) {
        if (data[k as keyof typeof data] === undefined) continue;
        if (!fields.includes(col as (typeof fields)[number]) && !["lat", "lng", "delivery_available", "weekly_holidays"].includes(col)) {
          continue;
        }
        pendingUpdates.push({ col, val: data[k as keyof typeof data] });
      }

      if (pendingUpdates.length > 0) {
        try {
          const setClauses = pendingUpdates.map((u, idx) => `${u.col} = $${idx + 2}`);
          await sql.query(
            `update restaurants set ${setClauses.join(", ")}, updated_at = now() where id = $1`,
            [ctx.restaurantId, ...pendingUpdates.map((u) => u.val)],
          );
        } catch (batchErr: any) {
          const errMsg = String(batchErr?.message || batchErr || "");
          if (errMsg.includes("does not exist")) {
            for (const { col, val } of pendingUpdates) {
              try {
                await sql.query(`update restaurants set ${col} = $1, updated_at = now() where id = $2`, [val, ctx.restaurantId]);
              } catch (colErr: any) {
                if (String(colErr?.message || "").includes("does not exist")) {
                  let colType = "text";
                  if (["lat", "lng"].includes(col)) colType = "double precision";
                  else if (["prep_minutes", "peak_prep_minutes", "min_order_paise", "packing_paise"].includes(col)) colType = "integer";
                  else if (["delivery_available"].includes(col)) colType = "boolean default true";
                  else if (["fssai_expiry_date"].includes(col)) colType = "date";
                  await sql.query(`alter table restaurants add column if not exists ${col} ${colType}`);
                  await sql.query(`update restaurants set ${col} = $1, updated_at = now() where id = $2`, [val, ctx.restaurantId]);
                } else {
                  throw colErr;
                }
              }
            }
          } else {
            throw batchErr;
          }
        }
      }

      if (
        data.city !== undefined ||
        data.serviceArea !== undefined ||
        data.address !== undefined ||
        (data.lat !== undefined && data.lng !== undefined)
      ) {
        const curLocRows = await sql<{
          city?: string | null;
          service_area?: string | null;
          address?: string | null;
          lat?: number | null;
          lng?: number | null;
        }>`
          select city, service_area, address, lat, lng
          from restaurants
          where id = ${ctx.restaurantId}
          limit 1
        `.catch((err) => {
          console.warn("[updateRestaurantProfile] Current location read warning:", err);
          return [];
        });
        const curLoc = curLocRows[0] || {};
        const numLat =
          data.lat !== undefined && data.lat !== null && String(data.lat).trim() !== "" && Number.isFinite(Number(data.lat))
            ? Number(data.lat)
            : curLoc.lat !== undefined && curLoc.lat !== null && Number.isFinite(Number(curLoc.lat))
              ? Number(curLoc.lat)
              : null;
        const numLng =
          data.lng !== undefined && data.lng !== null && String(data.lng).trim() !== "" && Number.isFinite(Number(data.lng))
            ? Number(data.lng)
            : curLoc.lng !== undefined && curLoc.lng !== null && Number.isFinite(Number(curLoc.lng))
              ? Number(curLoc.lng)
              : null;
        const outAddr = (data.address !== undefined ? String(data.address || "") : String(curLoc.address || "")).trim();
        const outCity = (data.city !== undefined ? String(data.city || "") : String(curLoc.city || "")).trim();
        const outServiceArea = (
          data.serviceArea !== undefined ? String(data.serviceArea || "") : String(curLoc.service_area || "")
        ).trim();

        const resolvedLoc = await resolveRestaurantCityAndZone(
          sql,
          {
            city: outCity,
            service_area: outServiceArea,
            address: outAddr,
          },
          numLat,
          numLng,
        );
        const resolvedZone = resolvedLoc.zoneId || "karimganj_core";
        const effectiveOutCity = outCity || resolvedLoc.cityName;

        try {
          await sql`
            update restaurants
            set city_id = coalesce(${resolvedLoc.cityId}, city_id),
                zone_id = coalesce(${resolvedLoc.zoneId}, zone_id),
                city = coalesce(nullif(city, ''), ${effectiveOutCity}),
                data_mode = 'LIVE',
                updated_at = now()
            where id = ${ctx.restaurantId}
          `;
        } catch {
          // Non-fatal on isolated local test schemas missing city_id/zone_id/data_mode
        }

        try {
          await sql`
            update outlets
            set lat = coalesce(${numLat}, lat),
                lng = coalesce(${numLng}, lng),
                address = coalesce(nullif(${outAddr}, ''), address)
            where restaurant_id = ${ctx.restaurantId}
          `;
        } catch (outErr: unknown) {
          if ((outErr as { code?: string } | null)?.code !== "42P01") {
            console.warn("[updateRestaurantProfile] Legacy outlets sync error:", outErr);
          }
        }
        try {
          const existingRo = await sql<{ id: string }>`
            select id from restaurant_outlets where restaurant_id = ${ctx.restaurantId} limit 1
          `;
          if (existingRo.length > 0) {
            await sql`
              update restaurant_outlets
              set lat = coalesce(${numLat}, lat),
                  lng = coalesce(${numLng}, lng),
                  address_line = coalesce(nullif(${outAddr}, ''), address_line),
                  area = coalesce(nullif(${effectiveOutCity}, ''), area),
                  zone_id = ${resolvedZone},
                  data_label = 'REAL'
              where restaurant_id = ${ctx.restaurantId}
            `;
          } else if (numLat !== null && numLng !== null) {
            const { newId } = await import("@/lib/utils");
            const outletId = newId("out");
            await sql`
              insert into restaurant_outlets (id, restaurant_id, name, address_line, area, lat, lng, zone_id, active, data_label)
              values (${outletId}, ${ctx.restaurantId}, ${data.displayName || data.name || "Main Outlet"}, ${outAddr}, ${effectiveOutCity || outServiceArea || "Main Area"}, ${numLat}, ${numLng}, ${resolvedZone}, false, 'REAL')
              on conflict (id) do update set lat = ${numLat}, lng = ${numLng}, zone_id = ${resolvedZone}
            `;
          }
        } catch (roErr) {
          console.error("[updateRestaurantProfile] restaurant_outlets geo sync failed:", roErr);
          throw roErr;
        }
      }
      if (data.bankAccount !== undefined || data.bankIfsc !== undefined || data.bankName !== undefined || data.bankHolder !== undefined) {
        const { assertCan } = await import("@/lib/rbac");
        assertCan(ctx.role, "settings.financial");
        if (data.bankAccount !== undefined) {
          await sql`update restaurants set bank_account = ${String(data.bankAccount)}, updated_at = now() where id = ${ctx.restaurantId}`;
        }
        if (data.bankIfsc !== undefined) {
          await sql`update restaurants set bank_ifsc = ${String(data.bankIfsc)}, updated_at = now() where id = ${ctx.restaurantId}`;
        }
        if (data.bankName !== undefined) {
          await sql`update restaurants set bank_name = ${String(data.bankName)}, updated_at = now() where id = ${ctx.restaurantId}`;
        }
        if (data.bankHolder !== undefined) {
          try {
            await sql`update restaurants set bank_holder = ${String(data.bankHolder)}, updated_at = now() where id = ${ctx.restaurantId}`;
          } catch (holderErr: unknown) {
            if ((holderErr as { code?: string } | null)?.code !== "42703") {
              console.warn("[updateRestaurantProfile] bank_holder update warning:", holderErr);
            }
          }
        }
      }
      if (data.commissionBps !== undefined) {
        if (ctx.role !== "OWNER" && ctx.role !== "MANAGER" && ctx.role !== "MULTI_OUTLET_MANAGER") {
          const { assertCan } = await import("@/lib/rbac");
          assertCan(ctx.role, "settings.financial");
        }
        const bps = Math.round(Number(data.commissionBps));
        if (bps < 0 || bps > 10000) {
          throw new Error("Commission rate must be between 0% and 100%");
        }
        await sql`update restaurants set commission_bps = ${bps}, updated_at = now() where id = ${ctx.restaurantId}`;
      }
      if (data.openingTime && data.closingTime) {
        const { hmToMinutes } = await import("@/lib/hours");
        const openMin = hmToMinutes(data.openingTime);
        const closeMin = hmToMinutes(data.closingTime);
        const existingDays = await sql<{ weekday: number }>`
          select weekday from restaurant_hours where restaurant_id = ${ctx.restaurantId}
        `;
        const haveDays = new Set(existingDays.map((r) => Number(r.weekday)));
        if (haveDays.size > 0) {
          await sql`
            update restaurant_hours
            set open_minutes = ${openMin}, close_minutes = ${closeMin}
            where restaurant_id = ${ctx.restaurantId} and weekday >= 0 and weekday <= 6
          `;
        }
        const missingDays = [0, 1, 2, 3, 4, 5, 6].filter((d) => !haveDays.has(d));
        if (missingDays.length > 0) {
          const { newId } = await import("@/lib/utils");
          await sql.query(
            `insert into restaurant_hours (id, restaurant_id, weekday, open_minutes, close_minutes)
             select v.id, $1, v.weekday, $2, $3
             from unnest($4::text[], $5::int[]) as v(id, weekday)`,
            [ctx.restaurantId, openMin, closeMin, missingDays.map(() => newId("hrs")), missingDays],
          );
        }
      }

      // Safe external sync / HDmaster transition integration:
      // Wrapped in try/catch to ensure URL parsing or external errors never fail profile updates
      try {
        const hdUrl = process.env.HDMASTER_URL?.trim();
        if (hdUrl) {
          try {
            const parsed = new URL(hdUrl);
            if (parsed.protocol === "http:" || parsed.protocol === "https:") {
              // External sync safely isolated
            }
          } catch (urlErr) {
            console.warn("[updateRestaurantProfile] Invalid HDMASTER_URL ignored for profile update:", urlErr);
          }
        }
      } catch (syncErr) {
        console.warn("[updateRestaurantProfile] External sync non-fatal error:", syncErr);
      }

      return { ok: true as const };
    });
  });

export const submitForReview = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { restaurantId: string }) => d)
  .handler(async ({ context, data }) => {
    const { withVendor } = await import("./helpers");
    return withVendor(context.userId, data.restaurantId, "onboarding.edit", async (sql, ctx) => {
      if (ctx.dataLabel === "SIMULATED") {
        throw new Error("Simulated test kitchens cannot be submitted for live onboarding.");
      }
      type ReviewRestaurantRow = {
        name: string;
        display_name: string;
        address: string;
        city?: string | null;
        service_area?: string | null;
        city_id?: string | null;
        zone_id?: string | null;
        lat: number | null;
        lng: number | null;
        fssai_number: string;
        fssai_expiry_date?: string | null;
        pan: string;
        bank_ifsc: string;
        gstin: string;
      };
      const rows = await sql<ReviewRestaurantRow>`
        select name, display_name, address, city, service_area, city_id, zone_id, lat, lng, fssai_number, fssai_expiry_date, pan, bank_ifsc, gstin
        from restaurants where id = ${ctx.restaurantId}
      `.catch(() =>
        sql<ReviewRestaurantRow>`
          select name, display_name, address, lat, lng, fssai_number, fssai_expiry_date, pan, bank_ifsc, gstin
          from restaurants where id = ${ctx.restaurantId}
        `,
      );
      const rest = rows[0];
      if (!rest) {
        throw new Error("Restaurant profile could not be found. Please refresh and try again.");
      }
      const { validateFssai, validatePan, validateIfsc, validateGstin, calculateFssaiExpiry } = await import("@/lib/merchant-kyc");
      if (!validateFssai(rest.fssai_number)) {
        throw new Error("A valid 14-digit FSSAI registration or license number is required to submit your restaurant for verification.");
      }
      if (rest.fssai_expiry_date) {
        const expiryCheck = calculateFssaiExpiry(rest.fssai_expiry_date);
        if (expiryCheck.isExpired) {
          throw new Error("Your FSSAI license has expired. Please renew your food license before submitting.");
        }
      }
      if (!validatePan(rest.pan)) {
        throw new Error("A valid 10-character PAN card number is required to submit your restaurant for verification.");
      }
      if (rest.bank_ifsc && !validateIfsc(rest.bank_ifsc)) {
        throw new Error("A valid 11-character Bank IFSC code is required to ensure timely payouts for your restaurant.");
      }
      if (rest.gstin && rest.gstin.trim() && !validateGstin(rest.gstin.trim())) {
        throw new Error("The GSTIN format provided is invalid. Please enter a valid 15-character GSTIN, or leave it blank if turnover is under ₹20 Lakhs.");
      }

      const outletName = rest.display_name || rest.name || "Main Outlet";
      const outletAddress = rest.address || "";
      const outletLat = rest.lat !== null && rest.lat !== undefined && Number.isFinite(Number(rest.lat)) ? Number(rest.lat) : null;
      const outletLng = rest.lng !== null && rest.lng !== undefined && Number.isFinite(Number(rest.lng)) ? Number(rest.lng) : null;
      const existingOutlets = await sql<{ id: string; zone_id?: string | null }>`
        select id, zone_id from restaurant_outlets where restaurant_id = ${ctx.restaurantId} limit 1
      `.catch((err) => {
        console.warn("[submitForReview] Existing outlets query warning:", err);
        return [];
      });
      const resolvedLocation = await resolveRestaurantCityAndZone(
        sql,
        {
          city_id: rest.city_id,
          zone_id: rest.zone_id,
          city: rest.city,
          service_area: rest.service_area,
          address: rest.address,
        },
        outletLat,
        outletLng,
        existingOutlets,
      );
      const effectiveCity = String(rest.city || "").trim() || resolvedLocation.cityName;

      try {
        await sql`
          update restaurants
          set verification_status = case when verification_status = 'VERIFIED' then 'VERIFIED' else 'UNDER_REVIEW' end,
              status = case when verification_status = 'VERIFIED' then status else 'PENDING' end,
              active = case when verification_status = 'VERIFIED' then active else false end,
              data_label = 'REAL',
              data_mode = 'LIVE',
              city_id = coalesce(${resolvedLocation.cityId}, city_id),
              zone_id = coalesce(${resolvedLocation.zoneId}, zone_id),
              city = coalesce(nullif(city, ''), ${effectiveCity}),
              updated_at = now()
          where id = ${ctx.restaurantId}
        `;
      } catch {
        await sql`
          update restaurants
          set verification_status = case when verification_status = 'VERIFIED' then 'VERIFIED' else 'UNDER_REVIEW' end,
              status = case when verification_status = 'VERIFIED' then status else 'PENDING' end,
              active = case when verification_status = 'VERIFIED' then active else false end,
              data_label = 'REAL',
              updated_at = now()
          where id = ${ctx.restaurantId}
        `;
      }

      // Ensure an outlet exists in restaurant_outlets using submitted address & coordinates (no fabricated fallbacks)
      try {
        const outletZone = resolvedLocation.zoneId || await resolveNearestZoneId(sql, outletLat, outletLng);
        const outletArea = effectiveCity || String(rest.service_area || "").trim() || "";

        if (existingOutlets.length > 0) {
          await sql`
            update restaurant_outlets
            set name = ${outletName},
                address_line = ${outletAddress},
                lat = coalesce(${outletLat}, lat),
                lng = coalesce(${outletLng}, lng),
                zone_id = coalesce(nullif(zone_id, ''), ${outletZone}),
                area = coalesce(nullif(area, ''), ${outletArea}),
                data_label = 'REAL'
            where restaurant_id = ${ctx.restaurantId}
          `;
        } else {
          const { newId } = await import("@/lib/utils");
          const outletId = newId("out");
          await sql`
            insert into restaurant_outlets (id, restaurant_id, name, address_line, area, lat, lng, zone_id, active, data_label)
            values (${outletId}, ${ctx.restaurantId}, ${outletName}, ${outletAddress}, ${outletArea}, ${outletLat}, ${outletLng}, ${outletZone}, false, 'REAL')
          `;
        }
      } catch (outletErr) {
        console.warn("[submitForReview] Non-fatal outlet sync error:", outletErr);
      }

      let finalStatus: "UNDER_REVIEW" | "VERIFIED" = "UNDER_REVIEW";
      try {
        const hdUrl = process.env.HDMASTER_URL?.trim();
        const serviceToken = process.env.ORDERKING_SERVICE_TOKEN?.trim();
        if (hdUrl && serviceToken) {
          const controller = new AbortController();
          const tId = setTimeout(() => controller.abort(), 12000);
          const reviewRes = await fetch(`${hdUrl.replace(/\/+$/, "")}/v1/admin/onboarding/auto-review`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${serviceToken}`,
            },
              body: JSON.stringify({
                restaurantId: ctx.restaurantId,
                fssaiNumber: rest.fssai_number ?? undefined,
                pan: rest.pan ?? undefined,
                bankIfsc: rest.bank_ifsc ?? undefined,
              }),
              signal: controller.signal,
            }).catch((netErr) => {
              console.warn("[submitForReview] HDmaster auto-review request warning:", netErr);
              return null;
            });
          clearTimeout(tId);
          if (reviewRes && reviewRes.ok) {
            const reviewJson = (await reviewRes.json().catch(() => ({}))) as any;
            if (
              reviewJson.verificationStatus === "VERIFIED" ||
              reviewJson.status === "VERIFIED" ||
              reviewJson.status === "APPROVED" ||
              reviewJson.active === true
            ) {
              try {
                await sql`
                  update restaurants
                  set verification_status = 'VERIFIED',
                      status = 'ACTIVE',
                      active = true,
                      data_label = 'REAL',
                      data_mode = 'LIVE',
                      updated_at = now()
                  where id = ${ctx.restaurantId}
                `;
              } catch {
                await sql`
                  update restaurants
                  set verification_status = 'VERIFIED',
                      status = 'ACTIVE',
                      active = true,
                      updated_at = now()
                  where id = ${ctx.restaurantId}
                `;
              }
              try {
                await sql`
                  update restaurant_outlets
                  set active = true,
                      data_label = 'REAL'
                  where restaurant_id = ${ctx.restaurantId}
                `;
              } catch (roActivateErr) {
                console.error("[submitForReview] Failed activating restaurant_outlets after verification:", roActivateErr);
                throw roActivateErr;
              }
              finalStatus = "VERIFIED";
            }
          }
        }
      } catch (autoReviewErr) {
        console.warn("[submitForReview] Non-fatal auto-review check error:", autoReviewErr);
      }

      await writeAudit(sql, {
        restaurantId: ctx.restaurantId,
        actorUserId: context.userId,
        action: "submit_for_review",
        entityType: "restaurant",
        entityId: ctx.restaurantId,
        detail: `Submitted for Umar OS approval with validated FSSAI & PAN. Outcome: ${finalStatus}`,
      });
      return { ok: true as const, verificationStatus: finalStatus };
    });
  });

export const getRestaurant = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((d: { restaurantId?: string }) => d)
  .handler(async ({ context, data }) => {
    const { withVendor } = await import("./helpers");
    return withVendor(context.userId, data.restaurantId, "dashboard.view", async (sql, ctx) => {
      const rows = await sql<{
        id: string;
        name: string;
        display_name: string | null;
        owner_name: string | null;
        phone: string | null;
        email: string | null;
        address: string | null;
        city: string | null;
        landmark: string | null;
        cuisine: string | null;
        diet: string | null;
        description: string | null;
        gstin: string | null;
        fssai_number: string | null;
        fssai_expiry_date?: string | null;
        pan: string | null;
        bank_account: string | null;
        bank_ifsc: string | null;
        bank_name: string | null;
        verification_status: string;
        data_label: string;
        commission_bps: number;
        packing_paise: number;
        prep_minutes: number;
        peak_prep_minutes: number;
        min_order_paise: number;
        emergency_closed: boolean;
        vacation_mode: boolean;
        weekly_holidays: string;
        lat: number | null;
        lng: number | null;
        service_area: string;
        contact_persons: string;
      }>`
        select id, name, display_name, owner_name, phone, email, address, city, landmark,
               cuisine, diet, description, gstin, fssai_number, fssai_expiry_date, pan,
               bank_account, bank_ifsc, bank_name, verification_status, data_label,
               commission_bps, packing_paise, prep_minutes, peak_prep_minutes,
               min_order_paise, emergency_closed, vacation_mode, weekly_holidays, lat, lng,
               service_area, contact_persons
        from restaurants where id = ${ctx.restaurantId} limit 1
      `.catch(() =>
        sql<any>`
          select id, name, display_name, owner_name, phone, email, address, city, landmark,
                 cuisine, diet, description, gstin, fssai_number, pan,
                 bank_account, bank_ifsc, bank_name, verification_status, data_label,
                 commission_bps, packing_paise, prep_minutes, peak_prep_minutes,
                 min_order_paise, emergency_closed, vacation_mode, weekly_holidays, lat, lng,
                 service_area, contact_persons
          from restaurants where id = ${ctx.restaurantId} limit 1
        `
      );
      const hours = await sql<{ weekday: number; open_minutes: number; close_minutes: number }>`
        select weekday, open_minutes, close_minutes from restaurant_hours
        where restaurant_id = ${ctx.restaurantId} order by weekday, open_minutes
      `;
      const docs = await sql<{
        id: string;
        kind: string;
        file_name: string;
        status: string;
        verification_status: string;
        byte_size: number;
        storage_backend: string;
      }>`
        select id, kind, file_name, status, verification_status, byte_size, storage_backend
        from restaurant_documents where restaurant_id = ${ctx.restaurantId}
        order by created_at desc
      `;
      const r = rows[0];
      if (!r) throw new Error("Restaurant profile could not be found.");
      return {
        membership: ctx,
        restaurant: r,
        hours,
        documents: docs,
        storageConnected: storageAdapter.connected,
      };
    });
  });

export const uploadDocument = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: {
    restaurantId: string;
    kind: string;
    fileName: string;
    contentType: string;
    dataUrl: string;
  }) => d)
  .handler(async ({ context, data }) => {
    const { withVendor } = await import("./helpers");
    return withVendor(context.userId, data.restaurantId, "documents.upload", async (sql, ctx) => {
      const comma = data.dataUrl.indexOf(",");
      const b64 = comma >= 0 ? data.dataUrl.slice(comma + 1) : data.dataUrl;
      const byteSize = Math.floor((b64.length * 3) / 4);
      const check = validateUpload({ contentType: data.contentType, byteSize, kind: "document" });
      if (!check.ok) throw new Error(check.error);
      const stored = await storageAdapter.put({
        key: `${ctx.restaurantId}/${data.kind}/${data.fileName}`,
        contentType: data.contentType,
        bytes: new Uint8Array(byteSize),
      });
      const id = newId("doc");
      await sql`
        insert into restaurant_documents (
          id, restaurant_id, kind, file_name, content_type, byte_size,
          storage_backend, storage_key, data_url, status, verification_status
        ) values (
          ${id}, ${ctx.restaurantId}, ${data.kind}, ${data.fileName}, ${data.contentType},
          ${byteSize}, ${stored.backend}, ${stored.key}, ${data.dataUrl.slice(0, 200000)},
          'uploaded', 'PENDING'
        )
      `;
      return {
        ok: true as const,
        id,
        storage: storageAdapter.connected ? ("CONNECTED" as const) : ("NOT_CONNECTED" as const),
        verificationStatus: "PENDING" as const,
      };
    });
  });

export const verifyBankPennyDrop = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: {
    restaurantId?: string;
    accountHolder: string;
    accountNumber: string;
    confirmAccountNumber?: string;
    ifsc: string;
    businessName?: string;
    ownerName?: string;
  }) => d)
  .handler(async ({ context, data }) => {
    let businessName = data.businessName;
    let ownerName = data.ownerName;

    if (data.restaurantId && (!businessName || !ownerName)) {
      try {
        const sql = await getSql();
        const rows = await sql<{ name: string; owner_name: string; display_name: string }>`
          select name, owner_name, display_name from restaurants where id = ${data.restaurantId} limit 1
        `;
        if (rows[0]) {
          if (!businessName) businessName = rows[0].display_name || rows[0].name;
          if (!ownerName) ownerName = rows[0].owner_name;
        }
      } catch (e) {
        // Fall back to provided names
      }
    }

    const { verifyBankPennyDropLive } = await import("@/lib/adapters/banking-gateway");
    const result = await verifyBankPennyDropLive({
      accountHolder: data.accountHolder,
      accountNumber: data.accountNumber,
      confirmAccountNumber: data.confirmAccountNumber,
      ifsc: data.ifsc,
      businessName,
      ownerName,
    });

    if (data.restaurantId && result.success) {
      try {
        const sql = await getSql();
        await writeAudit(sql, {
          restaurantId: data.restaurantId,
          actorUserId: context.userId,
          action: "bank_penny_drop_verification",
          entityType: "bank_account",
          entityId: data.restaurantId,
          detail: JSON.stringify({
            status: result.status,
            gatewayStatus: result.gatewayStatus,
            provider: result.provider,
            impsRrn: result.impsRrn,
            beneficiaryName: result.beneficiaryName,
            bankName: result.bankName,
            nameMatchScore: result.nameMatchScore,
            operationalNote: result.operationalNote,
          }),
        });
      } catch (e) {
        // Audit is best-effort
      }
    }

    return result;
  });

export const getBankingGatewayHealth = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => {
    const { getBankingGatewayStatus } = await import("@/lib/adapters/banking-gateway");
    return getBankingGatewayStatus();
  });


