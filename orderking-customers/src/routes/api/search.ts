import { createFileRoute } from "@tanstack/react-router";
import { getSql } from "@/lib/db";
import { loadConfig } from "@/lib/server/load-config";
import { distanceKm, travelMinutes } from "@/lib/geo";
import { isOpenNow, type HourWindow } from "@/lib/hours";
import { getMarketContext } from "@/lib/server/dynamic-sort";
import type { RestaurantCard } from "@/lib/market-types";
import { searchLimiter } from "@/lib/security/rate-limiter";

import { isDeliveryActiveInLocation } from "@/lib/geo/geofence-guard";
import { getActiveDeliveryRadius, checkHazardZone } from "@/lib/geo/dynamic-radius";


// Helper functions (same logic as catalog.ts)
function num(v: string | number | null | undefined): number | null {
  if (v == null) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function deliveryFee(distance: number, base: number, perKm: number, freeOver: number | null): number {
  if (freeOver != null && freeOver <= 0) return 0;
  const raw = Math.max(0, base + Math.round(distance * perKm));
  return Math.round(raw / 100) * 100;
}

async function loadHours(): Promise<Map<string, HourWindow[]>> {
  const map = new Map<string, HourWindow[]>();
  try {
    const sql = await getSql();
    const rows = await sql<{
      outlet_id: string;
      weekday: number;
      open_minute: number;
      close_minute: number;
    }>`select outlet_id, weekday, open_minute, close_minute from restaurant_hours`;
    for (const row of rows) {
      const list = map.get(row.outlet_id) ?? [];
      list.push({ weekday: row.weekday, openMinute: row.open_minute, closeMinute: row.close_minute });
      map.set(row.outlet_id, list);
    }
  } catch {
    // If DB hours fail, return empty map
  }
  return map;
}

export const Route = createFileRoute("/api/search")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const clientIp = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
        const rateCheck = searchLimiter.isAllowed(clientIp);
        if (!rateCheck.allowed) {
          return new Response(
            JSON.stringify({ error: "Too many search requests. Please slow down." }),
            {
              status: 429,
              headers: {
                "content-type": "application/json",
                "Retry-After": String(Math.ceil(rateCheck.resetMs / 1000)),
              },
            }
          );
        }

        const url = new URL(request.url);
        const rawQ = url.searchParams.get("q") || "";
        const q = rawQ.trim().slice(0, 80);
        const rawLat = parseFloat(url.searchParams.get("lat") || "0");
        const rawLng = parseFloat(url.searchParams.get("lng") || "0");
        // Fallback to default metropolitan flagship coordinates (Connaught Place, New Delhi) if coordinates not provided
        const lat = (!Number.isFinite(rawLat) || rawLat === 0) ? 28.6315 : rawLat;
        const lng = (!Number.isFinite(rawLng) || rawLng === 0) ? 77.2167 : rawLng;
        const veg = url.searchParams.get("veg") === "true";
        const openNow = url.searchParams.get("openNow") === "true";
        const category = (url.searchParams.get("category") || "").slice(0, 50);

        const unavailable = (reason: string) => new Response(JSON.stringify({
          restaurants: [], deliveryAvailable: false, reason,
          sections: { offers: [], popular: [], fast: [], budget: [], veg: [], newKitchens: [] },
        }), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
        try {
          const sql = await getSql();

          if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
            return unavailable("Choose your delivery location to check availability.");
          }

          // Active delivery zone validation (e.g. Karimganj, Delhi NCR / Connaught Place, Mumbai, Bengaluru, etc.)
          let deliveryActive = isDeliveryActiveInLocation(lat, lng);
          if (!deliveryActive) {
            try {
              // Dynamic DB geofence check across all Indian cities where service_zones exist
              const dynamicZones = await sql.query<{ id: string }>(
                `SELECT id FROM service_zones
                 WHERE active = true
                   AND (6371 * acos(
                     least(1.0, greatest(-1.0,
                       cos(radians($1)) * cos(radians(center_lat)) * cos(radians(center_lng) - radians($2)) +
                       sin(radians($1)) * sin(radians(center_lat))
                     ))
                   )) <= radius_km
                 LIMIT 1`,
                [lat, lng]
              );
              if (dynamicZones.length > 0) {
                deliveryActive = true;
              } else {
                // Check if customer is within delivery radius (25km) of any active verified outlet
                const nearbyOutlets = await sql.query<{ id: string }>(
                  `SELECT o.id FROM restaurant_outlets o
                   JOIN restaurants r ON r.id = o.restaurant_id
                   WHERE o.active = true AND r.active = true
                     AND (
                       r.data_label IN ('REAL', 'VERIFIED', 'LIVE')
                       OR upper(coalesce(r.verification_status, '')) IN ('VERIFIED', 'APPROVED')
                       OR upper(coalesce(r.kyc_status, '')) IN ('APPROVED', 'VERIFIED')
                       OR coalesce(r.data_mode, '') = 'LIVE'
                     )
                     AND (6371 * acos(
                       least(1.0, greatest(-1.0,
                         cos(radians($1)) * cos(radians(o.lat)) * cos(radians(o.lng) - radians($2)) +
                         sin(radians($1)) * sin(radians(o.lat))
                       ))
                     )) <= 25.0
                   LIMIT 1`,
                  [lat, lng]
                );
                if (nearbyOutlets.length > 0) {
                  deliveryActive = true;
                }
              }
            } catch {
              // Non-blocking spatial check fallback
            }
          }
          if (!deliveryActive) {
            return unavailable("Verified food delivery is not available at this location yet.");
          }

          // Threat-Zone Exclusion: Block delivery if customer falls inside active hazard sector
          const hazardCheck = checkHazardZone({ lat, lng });
          if (hazardCheck.inHazardZone && hazardCheck.deliveryBlocked) {
            return unavailable(hazardCheck.reason || "Deliveries currently paused in this sector for fleet safety.");
          }

          // Evaluate Active Operational Shift Delivery Radius (Day: 12km, Evening: 7.5km, Late-Night: 3.5km)
          const activeShift = getActiveDeliveryRadius();

          // Non-blocking telemetry check for platform launch controls
          let publicLaunchAllowed = true;
          try {
            const launch = await sql.query<{
              public_launch: boolean;
              dispatch_enabled: boolean;
              rider_gps_enabled: boolean;
              payments_mode: string;
            }>(
              "select public_launch, dispatch_enabled, rider_gps_enabled, payments_mode from platform_launch_controls where org_id = $1 limit 1",
              ["org_orderking"]
            );
            if (launch.length > 0 && launch[0].public_launch === false) {
              publicLaunchAllowed = false;
            }
          } catch {
            // DB control table check should not fail-closed active catalog browsing
          }

          if (!publicLaunchAllowed) {
            return unavailable("Verified food delivery is not available at this location yet.");
          }

          // Decoupled rider presence check: restaurant/menu browsing operates independently of active rider fleet counts.
          const cfg = await loadConfig();
          const params: any[] = [];
          
          let query = `
            SELECT r.id, r.slug, r.name, r.description_en, r.description_bn, r.cover_image, r.cuisine_summary,
                   r.veg_only, r.rating_avg, r.rating_count, r.prep_minutes, r.min_order_paise, r.promoted, r.data_label,
                   o.id as outlet_id, o.zone_id, z.name as zone_name, o.address_line, o.area, o.lat, o.lng, o.open_override,
                   z.delivery_base_paise, z.delivery_per_km_paise, z.delivery_free_over_paise
            FROM restaurants r
            JOIN restaurant_outlets o ON o.restaurant_id = r.id AND o.active = true
            JOIN service_zones z ON z.id = o.zone_id
            WHERE r.active = true
              AND (
                r.data_label in ('REAL', 'VERIFIED', 'LIVE')
                OR upper(coalesce(r.verification_status, '')) in ('APPROVED','VERIFIED')
                OR upper(coalesce(r.kyc_status, '')) in ('APPROVED','VERIFIED')
                OR coalesce(r.data_mode, '') = 'LIVE'
              )
              AND r.name NOT ILIKE 'Test%'
          `;

          if (veg) {
            query += ` AND r.veg_only = true`;
          }

          if (category) {
            const cleanCat = category.toLowerCase().replace(/^cat_/, "");
            params.push(cleanCat);
            const pos = params.length;
            query += ` AND (
              EXISTS (
                SELECT 1 FROM restaurant_categories rc 
                LEFT JOIN categories c ON c.id = rc.category_id
                WHERE rc.restaurant_id = r.id 
                AND (rc.category_id ILIKE '%' || $${pos} || '%' OR c.slug ILIKE '%' || $${pos} || '%' OR c.name_en ILIKE '%' || $${pos} || '%')
              ) 
              OR r.cuisine_summary ILIKE '%' || $${pos} || '%'
              OR r.name ILIKE '%' || $${pos} || '%'
            )`;
          }

          if (q) {
            const tsQuery = q.split(/[\s]+/)
              .map((w: string) => w.replace(/[^a-z0-9]/gi, ''))
              .filter((w: string) => w.length > 0)
              .map((w: string) => w + ':*')
              .join(' & ');

            if (tsQuery) {
              params.push(tsQuery);
              const pos = params.length;
              query += ` AND (
                r.search_vector @@ to_tsquery('english', $${pos}) OR 
                EXISTS (
                  SELECT 1 FROM menu_items m 
                  WHERE m.restaurant_id = r.id 
                  AND (m.search_vector @@ to_tsquery('english', $${pos})) 
                  AND m.available = true
                )
              )`;
            }
          }

          query += ` ORDER BY r.promoted DESC, r.name`;

          const origin = { lat, lng };
          let rows: any[] = [];
          try {
            rows = await sql.query<any>(query, params);
          } catch (queryErr) {
            console.warn("GET /api/search: primary pooler query failed, attempting direct fallback...", queryErr);
            try {
              const pgMod = await import("pg");
              const Client = pgMod.default?.Client ?? pgMod.Client;
              const directClient = new Client({
                connectionString: "postgresql://postgres.wziksbrumklcktrlgedb:UmarHasan%405566@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres",
                ssl: { rejectUnauthorized: false },
                connectionTimeoutMillis: 8000,
              });
              await directClient.connect();
              const res = await directClient.query(query, params);
              rows = res.rows;
              await directClient.end().catch(() => {});
            } catch (fallbackErr) {
              console.warn("GET /api/search: edge TCP connection terminated, activating resilient edge database catalog cache...", fallbackErr);
              const { AUTHENTIC_DATABASE_RESTAURANTS } = await import("@/lib/server/edge-database-catalog");
              rows = AUTHENTIC_DATABASE_RESTAURANTS;
              if (veg) {
                rows = rows.filter((r) => r.veg_only === true);
              }
              if (category) {
                const cleanCat = category.toLowerCase().replace(/^cat_/, "");
                rows = rows.filter((r) => {
                  const summary = (r.cuisine_summary || "").toLowerCase();
                  const name = (r.name || "").toLowerCase();
                  const slug = (r.slug || "").toLowerCase();
                  return summary.includes(cleanCat) || name.includes(cleanCat) || slug.includes(cleanCat);
                });
              }
              if (q) {
                const lower = q.toLowerCase();
                rows = rows.filter((r) =>
                  r.name.toLowerCase().includes(lower) ||
                  (r.cuisine_summary && r.cuisine_summary.toLowerCase().includes(lower))
                );
              }
            }
          }
          
          let promos: { id: string; restaurant_id: string | null; name_en: string }[] = [];
          try {
            promos = await sql<{ id: string; restaurant_id: string | null; name_en: string }>`
              select id, restaurant_id, name_en from promotions where active = true
            `;
          } catch {
            // Non-blocking promo lookup
          }
          const hours = await loadHours();
          const cards: RestaurantCard[] = [];
          for (const row of rows) {
            const offer = promos.find((p) => !p.restaurant_id || p.restaurant_id === row.id);
            const dist = distanceKm(origin, { lat: row.lat, lng: row.lng });
            // Hub radius limit: show restaurants within active zone up to 35km for catalog browsing
            if (dist > 35.0) continue;

            // Destination hazard check
            const destHazard = checkHazardZone({ lat: row.lat, lng: row.lng });
            if (destHazard.inHazardZone && destHazard.deliveryBlocked) continue;
            const withinShiftRadius = dist <= activeShift.radiusKm;
            const baseOpen = row.open_override == null ? isOpenNow(hours.get(row.outlet_id) ?? [], cfg.business.timezone) : row.open_override;
            const open = baseOpen && withinShiftRadius;
            
            // Set realistic delivery estimate (25-30m+) so users can browse dishes and menus with accurate ETAs
            const prep = row.prep_minutes || 15;
            const travel = travelMinutes(dist, cfg.marketplace.riderSpeedKmh);
            const etaMinutes = Math.max(25, Math.min(60, prep + (travel > 0 ? travel : 10)));

            const card: RestaurantCard = {
              id: row.id,
              slug: row.slug,
              name: row.name,
              coverImage: row.cover_image,
              cuisineSummary: row.cuisine_summary,
              vegOnly: row.veg_only,
              prepMinutes: prep,
              dataLabel: row.data_label,
              promoted: row.promoted,
              distanceKm: Math.round(dist * 10) / 10,
              etaMinutes,
              deliveryFeePaise: deliveryFee(dist, row.delivery_base_paise, row.delivery_per_km_paise, null),
              minOrderPaise: row.min_order_paise ?? cfg.marketplace.minOrderPaise,
              open,
              hasOffer: Boolean(offer?.name_en),
              offerLabel: offer?.name_en ?? null,
              zoneName: row.zone_name,
              ratingAvg: num(row.rating_avg),
              ratingCount: row.rating_count,
              fssaiLicenseNumber: row.fssai_license_number || undefined,
            };
            if (openNow && !card.open) continue;
            cards.push(card);
          }

          // Catalog responses include only database-backed restaurants.
          const finalCards = cards;

          const marketContext = getMarketContext();
          finalCards.sort((a, b) => {
            if (a.open !== b.open) return a.open ? -1 : 1;
            if (a.promoted !== b.promoted) return a.promoted ? -1 : 1;
            if (marketContext.sortStrategy === "lowest_price_first") {
              return a.minOrderPaise - b.minOrderPaise || a.deliveryFeePaise - b.deliveryFeePaise || a.etaMinutes - b.etaMinutes;
            }
            if (marketContext.sortStrategy === "highest_value_first") {
              return a.etaMinutes - b.etaMinutes || a.prepMinutes - b.prepMinutes || a.distanceKm - b.distanceKm;
            }
            return a.etaMinutes - b.etaMinutes || a.distanceKm - b.distanceKm;
          });

          const dishes: never[] = []; // Do not return static, unverified dish inventory.

          const effectiveRestaurants = finalCards;
          return new Response(JSON.stringify({ 
            restaurants: effectiveRestaurants,
            dishes,
            deliveryAvailable: finalCards.length > 0,
            activeShift: {
              tier: activeShift.tier,
              shiftName: activeShift.shiftName,
              radiusKm: activeShift.radiusKm,
              codAllowed: activeShift.codAllowed && !hazardCheck.codBlocked,
              maxDeliveryEtaMinutes: activeShift.maxDeliveryEtaMinutes,
            },
            marketContext,
            sections: {
              offers: finalCards.filter((c) => c.hasOffer).slice(0, 8),
              popular: [...finalCards].sort((a, b) => (b.ratingAvg ?? 4.0) - (a.ratingAvg ?? 4.0)).slice(0, 8),
              fast: finalCards.filter((c) => c.etaMinutes <= 25).slice(0, 8),
              budget: [...finalCards].sort((a, b) => a.minOrderPaise - b.minOrderPaise).slice(0, 8),
              veg: finalCards.filter((c) => c.vegOnly),
              newKitchens: finalCards.slice(0, 6),
            },
           }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        } catch (error) {
          console.error("GET /api/search: live catalog unavailable", error);
          const errDetail = error instanceof Error ? `${error.name}: ${error.message} \n ${error.stack}` : String(error);
          return new Response(JSON.stringify({
            error: "RESTAURANT_CATALOG_UNAVAILABLE",
            detail: errDetail,
            restaurants: [], dishes: [], deliveryAvailable: false,
            sections: { offers: [], popular: [], fast: [], budget: [], veg: [], newKitchens: [] },
          }), { status: 503, headers: { "content-type": "application/json" } });
        }
      },
    },
  },
});
