import { createFileRoute } from "@tanstack/react-router";
import { getSql } from "@/lib/db";
import { loadConfig } from "@/lib/server/load-config";
import { num, deliveryFee, loadHours } from "@/lib/server/catalog-helpers";
import { queryRestaurantOutletsBySlugOrAlias } from "@/lib/server/restaurant-slug";
import { distanceKm, travelMinutes } from "@/lib/geo";
import { isOpenNow, localMinutesNow } from "@/lib/hours";
import type { RestaurantDetail, MenuCategoryView, RestaurantCard } from "@/lib/market-types";


export const Route = createFileRoute("/api/restaurant")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const url = new URL(request.url);
          const slug = url.searchParams.get("slug") || "";
          const zoneId = url.searchParams.get("zoneId") || "";
          const lat = parseFloat(url.searchParams.get("lat") || "0");
          const lng = parseFloat(url.searchParams.get("lng") || "0");
          const lang = url.searchParams.get("lang") || "en";

          const cfg = await loadConfig();
          const sql = await getSql();
          
          const rows = await queryRestaurantOutletsBySlugOrAlias<any>(sql, slug);

          const hasUserCoords = Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0);
          let row = rows[0];
          if (rows.length > 1) {
            if (hasUserCoords) {
              row = [...rows].sort((a, b) => {
                const da = distanceKm({ lat, lng }, { lat: Number(a.lat), lng: Number(a.lng) });
                const db = distanceKm({ lat, lng }, { lat: Number(b.lat), lng: Number(b.lng) });
                if (Math.abs(da - db) > 0.05) return da - db;
                return (a.zone_id === zoneId ? 0 : 1) - (b.zone_id === zoneId ? 0 : 1);
              })[0];
            } else if (zoneId) {
              row = rows.find((r: any) => r.zone_id === zoneId) ?? rows[0];
            }
          }
          if (!row) return new Response(JSON.stringify({ restaurant: null }), { status: 200, headers: { "content-type": "application/json" } });

          const [hours, promos, cats, items] = await Promise.all([
            loadHours(row.outlet_id ? [row.outlet_id] : undefined),
            sql<{ name_en: string; restaurant_id: string | null }>`
              select name_en, restaurant_id from promotions where active = true
            `.catch((err) => {
              console.warn("[api/restaurant] promotions query failed:", err);
              return [];
            }),
            sql<{ id: string; name_en: string; name_bn: string }>`
              select id, name_en, name_bn from menu_categories where restaurant_id = ${row.id} order by sort_order
            `.catch((err) => {
              console.warn("[api/restaurant] menu_categories query failed:", err);
              return [];
            }),
            sql<{
              id: string; category_id: string; name_en: string; name_bn: string; description_en: string;
              description_bn: string; image_url: string | null; veg: boolean; spicy_level: number;
              bestseller: boolean; available: boolean; base_price_paise: number;
            }>`
              select id, category_id, name_en, name_bn, description_en, description_bn, image_url, veg, spicy_level,
                     bestseller, available, base_price_paise
              from menu_items where restaurant_id = ${row.id} order by sort_order
            `.catch((err) => {
              console.warn("[api/restaurant] menu_items query failed:", err);
              return [];
            }),
          ]);
          const offer = promos.find((p) => !p.restaurant_id || p.restaurant_id === row.id);
          
          const dist = hasUserCoords ? distanceKm({ lat, lng }, { lat: row.lat, lng: row.lng }) : 0;
          const open = row.open_override == null ? isOpenNow(hours.get(row.outlet_id) ?? [], cfg.business.timezone) : row.open_override;

          const card: RestaurantCard = {
            id: row.id,
            slug: row.slug,
            name: row.name,
            coverImage: row.cover_image,
            cuisineSummary: row.cuisine_summary,
            vegOnly: row.veg_only,
            prepMinutes: row.prep_minutes,
            dataLabel: row.data_label,
            promoted: row.promoted,
            distanceKm: Math.round(dist * 10) / 10,
            etaMinutes: row.prep_minutes + travelMinutes(dist, cfg.marketplace.riderSpeedKmh),
            deliveryFeePaise: deliveryFee(dist, row.delivery_base_paise, row.delivery_per_km_paise, null),
            minOrderPaise: row.min_order_paise ?? cfg.marketplace.minOrderPaise,
            open,
            hasOffer: Boolean(offer?.name_en),
            offerLabel: offer?.name_en ?? null,
            zoneName: row.zone_name,
            ratingAvg: num(row.rating_avg),
            ratingCount: row.rating_count ?? 0,
            fssaiLicenseNumber: row.fssai_license_number || undefined,
          };

          const itemIds = items.map((i) => i.id);
          const [variants, groups] = itemIds.length > 0
            ? await Promise.all([
                sql.query<{
                  id: string; item_id: string; name_en: string; name_bn: string; price_paise: number;
                  is_default: boolean; available: boolean;
                }>(
                  `select id, item_id, name_en, name_bn, price_paise, is_default, available from menu_variants where item_id = any($1) order by sort_order`,
                  [itemIds],
                ).catch((err) => {
                  console.warn("[api/restaurant] menu_variants query failed:", err);
                  return [];
                }),
                sql.query<{
                  id: string; item_id: string; name_en: string; name_bn: string; required: boolean;
                  min_select: number; max_select: number;
                }>(
                  `select id, item_id, name_en, name_bn, required, min_select, max_select from addon_groups where item_id = any($1)`,
                  [itemIds],
                ).catch((err) => {
                  console.warn("[api/restaurant] addon_groups query failed:", err);
                  return [];
                }),
              ])
            : [[], []];

          let addons: {
            id: string; group_id: string; name_en: string; name_bn: string; price_paise: number; available: boolean;
          }[] = [];
          const groupIds = groups.map((g) => g.id);
          if (groupIds.length > 0) {
            try {
              addons = await sql.query<{
                id: string; group_id: string; name_en: string; name_bn: string; price_paise: number; available: boolean;
              }>(
                `select id, group_id, name_en, name_bn, price_paise, available from addons where group_id = any($1)`,
                [groupIds],
              );
            } catch (err) {
              console.warn("[api/restaurant] addons query failed:", err);
            }
          }

          const windows = hours.get(row.outlet_id) ?? [];
          const { weekday } = localMinutesNow(cfg.business.timezone);
          const today = windows.find((w: any) => w.weekday === weekday) ?? windows[0];
          const hoursLabel = today
            ? `${String(Math.floor(today.openMinute / 60)).padStart(2, "0")}:${String(today.openMinute % 60).padStart(2, "0")} – ${String(Math.floor(today.closeMinute / 60)).padStart(2, "0")}:${String(today.closeMinute % 60).padStart(2, "0")}`
            : "";

          const categories: MenuCategoryView[] = cats.map((c) => ({
            id: c.id,
            name: lang === "bn" ? c.name_bn : c.name_en,
            items: items
              .filter((it) => it.category_id === c.id)
              .map((it) => ({
                id: it.id,
                name: lang === "bn" ? it.name_bn : it.name_en,
                description: lang === "bn" ? it.description_bn : it.description_en,
                imageUrl: it.image_url,
                veg: it.veg,
                spicyLevel: it.spicy_level,
                bestseller: it.bestseller,
                available: it.available,
                basePricePaise: it.base_price_paise,
                variants: variants
                  .filter((v) => v.item_id === it.id)
                  .map((v) => ({
                    id: v.id,
                    name: lang === "bn" ? v.name_bn : v.name_en,
                    pricePaise: v.price_paise,
                    isDefault: v.is_default,
                    available: v.available,
                  })),
                addonGroups: groups
                  .filter((g) => g.item_id === it.id)
                  .map((g) => ({
                    id: g.id,
                    name: lang === "bn" ? g.name_bn : g.name_en,
                    required: g.required,
                    minSelect: g.min_select,
                    maxSelect: g.max_select,
                    addons: addons
                      .filter((a) => a.group_id === g.id)
                      .map((a) => ({
                        id: a.id,
                        name: lang === "bn" ? a.name_bn : a.name_en,
                        pricePaise: a.price_paise,
                        available: a.available,
                      })),
                  })),
              })),
          }));

          const detail: RestaurantDetail = {
            card,
            description: lang === "bn" ? row.description_bn : row.description_en,
            outletId: row.outlet_id,
            addressLine: row.address_line,
            area: row.area,
            hoursLabel,
            categories,
            fboName: row.fbo_name || row.legal_name || row.name,
            ownerName: row.owner_name || undefined,
            fssaiLicenseNumber: row.fssai_license_number || undefined,
            gstin: row.gstin || undefined,
            legalEntity: row.legal_name || row.name,
          };
          return new Response(JSON.stringify({ restaurant: detail }), {
            status: 200,
            headers: {
              "content-type": "application/json",
              "cache-control": "public, max-age=15, stale-while-revalidate=60",
            },
          });
        } catch (error) {
          console.error("GET /api/restaurant error:", error);
          const msg = error instanceof Error ? error.message : "Internal error";
          return new Response(JSON.stringify({ error: msg }), { status: 500, headers: { "content-type": "application/json" } });
        }
      },
    },
  },
});
