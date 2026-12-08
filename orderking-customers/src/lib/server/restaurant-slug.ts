import type { Sql } from "@/lib/db";

export function normalizeRestaurantSlug(rawSlug: string): string {
  return (rawSlug || "").trim().toLowerCase().replace(/^\/+|\/+$/g, "");
}

export async function queryRestaurantOutletsBySlugOrAlias<T extends { id: string }>(
  sql: Sql,
  rawSlug: string,
  extraWhere = "",
): Promise<T[]> {
  const raw = (rawSlug || "").trim();
  const normalized = normalizeRestaurantSlug(raw);
  if (!normalized) return [];

  const rows = await sql.query<T & { _match_rank?: number }>(
    `
      SELECT r.id, r.slug, r.name, r.description_en, r.description_bn, r.cover_image, r.cuisine_summary,
             r.fssai_license_number, r.gstin, r.legal_name, r.fbo_name, r.owner_name,
             r.veg_only, r.rating_avg, r.rating_count, r.prep_minutes, r.min_order_paise, r.promoted, r.data_label,
             o.id as outlet_id, o.zone_id, z.name as zone_name, o.address_line, o.area, o.lat, o.lng, o.open_override,
             z.delivery_base_paise, z.delivery_per_km_paise, z.delivery_free_over_paise,
             CASE
               WHEN lower(r.slug) = $1 THEN 0
               WHEN r.id = $2 THEN 1
               WHEN lower(r.slug) LIKE $3 THEN 2
               WHEN trim(both '-' from regexp_replace(lower(r.name), '[^a-z0-9]+', '-', 'g')) = $1 THEN 3
               ELSE 4
             END AS _match_rank
      FROM restaurants r
      JOIN restaurant_outlets o ON o.restaurant_id = r.id AND o.active = true
      JOIN service_zones z ON z.id = o.zone_id
      WHERE r.active = true
        AND r.data_label IN ('REAL', 'VERIFIED', 'LIVE')
        AND upper(coalesce(r.verification_status, '')) IN ('VERIFIED', 'APPROVED')
        AND coalesce(r.data_mode, 'LIVE') = 'LIVE'
        AND r.name NOT ILIKE 'Test%'
        AND (
          lower(r.slug) = $1
          OR r.id = $2
          OR lower(r.slug) LIKE $3
          OR trim(both '-' from regexp_replace(lower(r.name), '[^a-z0-9]+', '-', 'g')) = $1
        )
        ${extraWhere}
      ORDER BY _match_rank ASC, r.promoted DESC, r.id ASC
    `,
    [normalized, raw, `${normalized}-%`],
  );

  if (rows.length === 0) return [];
  const bestRestaurantId = rows[0]!.id;
  return rows.filter((r) => r.id === bestRestaurantId);
}
