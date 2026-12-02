
import { createServerFn } from "@tanstack/react-start";
import { getSql } from "@/lib/db";
import { distanceKm, travelMinutes } from "@/lib/geo";
import { isOpenNow, localMinutesNow, type HourWindow } from "@/lib/hours";
import { matchesQuery } from "@/lib/search";
import type { DataLabel } from "@/lib/config/types";
import type {
  CategoryView,
  MenuCategoryView,
  RestaurantCard,
  RestaurantDetail,
  ZoneOption,
} from "@/lib/market-types";
import { loadConfig } from "./load-config";
import { getMarketContext } from "./dynamic-sort";

type RestaurantRow = {
  id: string;
  slug: string;
  name: string;
  description_en: string;
  description_bn: string;
  cover_image: string | null;
  cuisine_summary: string;
  veg_only: boolean;
  rating_avg: string | number | null;
  rating_count: number;
  prep_minutes: number;
  min_order_paise: number | null;
  promoted: boolean;
  data_label: DataLabel;
  outlet_id: string;
  zone_id: string;
  zone_name: string;
  address_line: string;
  area: string;
  lat: number;
  lng: number;
  open_override: boolean | null;
  delivery_base_paise: number;
  delivery_per_km_paise: number;
  delivery_free_over_paise: number | null;
};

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
  return map;
}

const RESTAURANT_SELECT = `
  select r.id, r.slug, r.name, r.description_en, r.description_bn, r.cover_image, r.cuisine_summary,
         r.veg_only, r.rating_avg, r.rating_count, r.prep_minutes, r.min_order_paise, r.promoted, r.data_label,
         o.id as outlet_id, o.zone_id, z.name as zone_name, o.address_line, o.area, o.lat, o.lng, o.open_override,
         z.delivery_base_paise, z.delivery_per_km_paise, z.delivery_free_over_paise
  from restaurants r
  join restaurant_outlets o on o.restaurant_id = r.id and o.active = true
  join service_zones z on z.id = o.zone_id
`;

async function toCard(
  row: RestaurantRow,
  origin: { lat: number; lng: number },
  hours: Map<string, HourWindow[]>,
  offerLabel: string | null,
  cfg: Awaited<ReturnType<typeof loadConfig>>,
): Promise<RestaurantCard> {
  const dist = distanceKm(origin, { lat: row.lat, lng: row.lng });
  const open =
    row.open_override == null ? isOpenNow(hours.get(row.outlet_id) ?? [], cfg.business.timezone) : row.open_override;
  return {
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
    hasOffer: Boolean(offerLabel),
    offerLabel,
    zoneName: row.zone_name,
    ratingAvg: num(row.rating_avg),
    ratingCount: row.rating_count,
  };
}

export const listZones = createServerFn({ method: "GET" }).handler(async () => {
  try {
    const sql = await getSql();
    const rows = await sql<{
      id: string;
      name: string;
      city_id: string;
      city_name: string;
      center_lat: number;
      center_lng: number;
      min_order_paise: number;
      delivery_base_paise: number;
    }>`
      select z.id, z.name, z.city_id, c.name as city_name, z.center_lat, z.center_lng,
             z.min_order_paise, z.delivery_base_paise
      from service_zones z
      join cities c on c.id = z.city_id
      where z.active = true
        and (z.center_lat <> 0 or z.center_lng <> 0)
        and z.name not ilike 'Test%'
      order by z.name
    `;
    const zones: ZoneOption[] = rows.map((r) => ({
      id: r.id,
      name: r.name,
      cityId: r.city_id,
      cityName: r.city_name,
      lat: r.center_lat,
      lng: r.center_lng,
      minOrderPaise: r.min_order_paise,
      deliveryBasePaise: r.delivery_base_paise,
    }));
    return { zones };
  } catch (err) {
    console.error("listZones failed:", err);
    return { zones: [] };
  }
});

export const listCategories = createServerFn({ method: "GET" })
  .validator((input: { lang?: string }) => input)
  .handler(async ({ data }: any) => {
    try {
      const sql = await getSql();
      const rows = await sql<{
        id: string;
        slug: string;
        name_en: string;
        name_bn: string;
        image_url: string | null;
      }>`select id, slug, name_en, name_bn, image_url from categories where active = true order by sort_order`;
      const lang = data.lang === "bn" ? "bn" : "en";
      const categories: CategoryView[] = rows.map((r) => ({
        id: r.id,
        slug: r.slug,
        name: lang === "bn" ? r.name_bn : r.name_en,
        imageUrl: r.image_url,
      }));
      return { categories };
    } catch (err) {
      console.error("listCategories failed:", err);
      return { categories: [] };
    }
  });

export const listRestaurants = createServerFn({ method: "POST" })
  .validator((input: {
    zoneId: string;
    lat: number;
    lng: number;
    q?: string;
    veg?: boolean;
    openNow?: boolean;
    category?: string;
    lang?: string;
  }) => input)
  .handler(async ({ data }: any) => {
    const cfg = await loadConfig();
    const sql = await getSql();
    const q = data.q?.trim() ?? "";
    const term = `%${q}%`;
    
    // Construct dynamic query
    let query = `${RESTAURANT_SELECT} where r.active = true and r.data_label in ('REAL', 'LIVE', 'VERIFIED') and upper(coalesce(r.verification_status, '')) in ('VERIFIED', 'APPROVED') and coalesce(r.data_mode, 'LIVE') = 'LIVE' and r.name not ilike 'Test%'`;
    const params: any[] = [];
    
    if (data.veg) {
      query += ` and r.veg_only = true`;
    }
    
    if (data.category) {
      params.push(data.category);
      query += ` and exists (select 1 from restaurant_categories rc where rc.restaurant_id = r.id and rc.category_id = $${params.length})`;
    }
    
    if (q) {
      const tsQuery = q.split(/[\\s]+/)
        .map((w: any) => w.replace(/[^a-z0-9]/gi, ''))
        .filter((w: any) => w.length > 0)
        .map((w: any) => w + ':*')
        .join(' & ');

      if (tsQuery) {
        params.push(tsQuery);
        const pos = params.length;
        query += ` and (
          r.search_vector @@ to_tsquery('english', $${pos}) or 
          exists (
            select 1 from menu_items m 
            where m.restaurant_id = r.id 
            and (m.search_vector @@ to_tsquery('english', $${pos})) 
            and m.available = true
          )
        )`;
      }
    }

    
    query += ` order by r.promoted desc, r.name`;
    
    const rows = await sql.query<RestaurantRow>(query, params);

    const promos = await sql<{ id: string; restaurant_id: string | null; name_en: string }>`
      select id, restaurant_id, name_en from promotions where active = true
    `;
    const hours = await loadHours();
    const origin = { lat: data.lat, lng: data.lng };

    const cards: RestaurantCard[] = [];
    for (const row of rows) {
      const offer = promos.find((p) => !p.restaurant_id || p.restaurant_id === row.id);
      const card = await toCard(row, origin, hours, offer?.name_en ?? null, cfg);
      if (data.openNow && !card.open) continue;
      cards.push(card);
    }

    const marketContext = getMarketContext();
    cards.sort((a, b) => {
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

    return {
      restaurants: cards,
      marketContext,
      sections: {
        offers: cards.filter((c) => c.hasOffer).slice(0, 8),
        popular: [...cards].sort((a, b) => (b.ratingAvg ?? 4.0) - (a.ratingAvg ?? 4.0)).slice(0, 8),
        fast: cards.filter((c) => c.etaMinutes <= 25).slice(0, 8),
        budget: [...cards].sort((a, b) => a.minOrderPaise - b.minOrderPaise).slice(0, 8),
        veg: cards.filter((c) => c.vegOnly),
        newKitchens: cards.slice(0, 6),
      },
    };
  });

export const getRestaurant = createServerFn({ method: "GET" })
  .validator((input: { slug: string; lat: number; lng: number; lang?: string }) => input)
  .handler(async ({ data }: any) => {
    const cfg = await loadConfig();
    const sql = await getSql();
    const lang = data.lang === "bn" ? "bn" : "en";
    const rows = await sql.query<RestaurantRow>(
      `${RESTAURANT_SELECT} where r.slug = $1 and r.active = true and r.data_label in ('REAL', 'LIVE', 'VERIFIED') and upper(coalesce(r.verification_status, '')) in ('VERIFIED', 'APPROVED') and coalesce(r.data_mode, 'LIVE') = 'LIVE' and r.name not ilike 'Test%'`,
      [data.slug],
    );
    const hasCoords = Number.isFinite(data.lat) && Number.isFinite(data.lng) && (data.lat !== 0 || data.lng !== 0);
    const row =
      rows.length > 1 && hasCoords
        ? [...rows].sort(
            (a, b) =>
              distanceKm({ lat: data.lat, lng: data.lng }, { lat: Number(a.lat), lng: Number(a.lng) }) -
              distanceKm({ lat: data.lat, lng: data.lng }, { lat: Number(b.lat), lng: Number(b.lng) }),
          )[0]
        : rows[0];
    if (!row) return { restaurant: null as RestaurantDetail | null };

    const hours = await loadHours();
    const promos = await sql<{ name_en: string; restaurant_id: string | null }>`
      select name_en, restaurant_id from promotions where active = true
    `;
    const offer = promos.find((p) => !p.restaurant_id || p.restaurant_id === row.id);
    const card = await toCard(row, { lat: data.lat, lng: data.lng }, hours, offer?.name_en ?? null, cfg);

    const cats = await sql<{ id: string; name_en: string; name_bn: string }>`
      select id, name_en, name_bn from menu_categories where restaurant_id = ${row.id} order by sort_order
    `;
    const items = await sql<{
      id: string;
      category_id: string;
      name_en: string;
      name_bn: string;
      description_en: string;
      description_bn: string;
      image_url: string | null;
      veg: boolean;
      spicy_level: number;
      bestseller: boolean;
      available: boolean;
      base_price_paise: number;
    }>`
      select id, category_id, name_en, name_bn, description_en, description_bn, image_url, veg, spicy_level,
             bestseller, available, base_price_paise
      from menu_items where restaurant_id = ${row.id} order by sort_order
    `;
    const variants = await sql<{
      id: string;
      item_id: string;
      name_en: string;
      name_bn: string;
      price_paise: number;
      is_default: boolean;
      available: boolean;
    }>`select id, item_id, name_en, name_bn, price_paise, is_default, available from menu_variants order by sort_order`;
    const groups = await sql<{
      id: string;
      item_id: string;
      name_en: string;
      name_bn: string;
      required: boolean;
      min_select: number;
      max_select: number;
    }>`select id, item_id, name_en, name_bn, required, min_select, max_select from addon_groups`;
    const addons = await sql<{
      id: string;
      group_id: string;
      name_en: string;
      name_bn: string;
      price_paise: number;
      available: boolean;
    }>`select id, group_id, name_en, name_bn, price_paise, available from addons`;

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
    };
    return { restaurant: detail };
  });

export type DishSearchResult = {
  id: string;
  name: string;
  description: string;
  imageUrl: string | null;
  pricePaise: number;
  veg: boolean;
  bestseller: boolean;
  available: boolean;
  restaurantId: string;
  restaurantName: string;
  restaurantSlug: string;
  restaurantRating: number | null;
  restaurantPrepMinutes: number;
  deliveryFeePaise: number;
  categoryName: string;
};

export const searchDishes = createServerFn({ method: "POST" })
  .validator((input: {
    lat: number;
    lng: number;
    q?: string;
    veg?: boolean;
    category?: string;
    lang?: string;
  }) => input)
  .handler(async ({ data }: any) => {
    const sql = await getSql();
    const lang = data.lang === "bn" ? "bn" : "en";
    const q = data.q?.trim() ?? "";

    const tsQuery = q ? q.split(/[\\s]+/)
      .map((w: any) => w.replace(/[^a-z0-9]/gi, ''))
      .filter((w: any) => w.length > 0)
      .map((w: any) => w + ':*')
      .join(' & ') : "";

    const params: any[] = [];
    let queryStr = `
      select m.id, m.restaurant_id, m.category_id, m.name_en, m.name_bn,
             m.description_en, m.description_bn, m.image_url, m.veg, m.bestseller,
             m.available, m.base_price_paise,
             r.name as restaurant_name, r.slug as restaurant_slug, r.rating_avg, r.prep_minutes,
             mc.name_en as category_name_en, mc.name_bn as category_name_bn,
             o.lat as outlet_lat, o.lng as outlet_lng,
             z.delivery_base_paise, z.delivery_per_km_paise
      from menu_items m
      join restaurants r on r.id = m.restaurant_id and r.active = true and r.data_label in ('REAL', 'LIVE', 'VERIFIED') and upper(coalesce(r.verification_status, '')) in ('VERIFIED', 'APPROVED') and coalesce(r.data_mode, 'LIVE') = 'LIVE' and r.name not ilike 'Test%'
      join menu_categories mc on mc.id = m.category_id
      join restaurant_outlets o on o.restaurant_id = r.id and o.active = true
      join service_zones z on z.id = o.zone_id
      where m.available = true
    `;

    if (tsQuery) {
      params.push(tsQuery);
      const pos = params.length;
      queryStr += ` and (m.search_vector @@ to_tsquery('english', $${pos}) or r.search_vector @@ to_tsquery('english', $${pos})) `;
    }

    queryStr += ` order by m.bestseller desc, r.rating_avg desc nulls last`;

    const rows = await sql.query<{
      id: string;
      restaurant_id: string;
      category_id: string;
      name_en: string;
      name_bn: string;
      description_en: string;
      description_bn: string;
      image_url: string | null;
      veg: boolean;
      bestseller: boolean;
      available: boolean;
      base_price_paise: number;
      restaurant_name: string;
      restaurant_slug: string;
      rating_avg: string | number | null;
      prep_minutes: number;
      category_name_en: string;
      category_name_bn: string;
      outlet_lat: number;
      outlet_lng: number;
      delivery_base_paise: number;
      delivery_per_km_paise: number;
    }>(queryStr, params);

    const origin = { lat: data.lat, lng: data.lng };
    const results: DishSearchResult[] = [];

    for (const row of rows) {
      if (data.veg && !row.veg) continue;
      if (data.category) {
        const catMatch =
          row.category_name_en.toLowerCase().includes(data.category.toLowerCase()) ||
          row.category_name_bn.toLowerCase().includes(data.category.toLowerCase()) ||
          row.name_en.toLowerCase().includes(data.category.toLowerCase());
        if (!catMatch) continue;
      }


      const dist = distanceKm(origin, { lat: row.outlet_lat, lng: row.outlet_lng });
      const fee = deliveryFee(dist, row.delivery_base_paise, row.delivery_per_km_paise, null);

      results.push({
        id: row.id,
        name: lang === "bn" ? row.name_bn : row.name_en,
        description: lang === "bn" ? row.description_bn : row.description_en,
        imageUrl: row.image_url,
        pricePaise: row.base_price_paise,
        veg: row.veg,
        bestseller: row.bestseller,
        available: row.available,
        restaurantId: row.restaurant_id,
        restaurantName: row.restaurant_name,
        restaurantSlug: row.restaurant_slug,
        restaurantRating: num(row.rating_avg),
        restaurantPrepMinutes: row.prep_minutes,
        deliveryFeePaise: fee,
        categoryName: lang === "bn" ? row.category_name_bn : row.category_name_en,
      });
    }

    return { dishes: results.slice(0, 40) };
  });

export const createCustomerDiningReservation = createServerFn({ method: "POST" })
  .validator(
    (input: {
      restaurantId: string;
      guestName: string;
      guestPhone: string;
      guestsCount: number;
      timeSlot: string;
      date: string;
      areaPreference: string;
      occasion?: string;
    }) => input,
  )
  .handler(async ({ data }: any) => {
    const restaurantId = String(data?.restaurantId ?? "").trim();
    const guestName = String(data?.guestName ?? "").trim();
    const guestPhone = String(data?.guestPhone ?? "").trim();
    const guestsCount = Number(data?.guestsCount ?? 2);
    const timeSlot = String(data?.timeSlot ?? "").trim();
    const date = String(data?.date ?? "TODAY").trim();
    const areaPreference = String(data?.areaPreference ?? "INDOOR").trim();
    const occasion = data?.occasion ? String(data.occasion).trim() : null;

    if (!restaurantId || restaurantId === "dining-onboarding") {
      return { ok: false as const, error: "Please select a participating restaurant before booking a table." };
    }
    if (!guestName) {
      return { ok: false as const, error: "Please enter guest name." };
    }
    if (guestPhone.replace(/\D/g, "").length < 10) {
      return { ok: false as const, error: "Please enter a valid 10-digit phone number." };
    }

    const sql = await getSql();
    const existing = await sql<{ id: string; name: string }>`
      select id, name from restaurants where id = ${restaurantId} and active = true limit 1
    `;
    if (existing.length === 0) {
      return { ok: false as const, error: "Selected restaurant is not available for table reservations." };
    }

    await sql`
      create table if not exists dining_reservations (
        id text primary key,
        restaurant_id text not null references restaurants(id) on delete cascade,
        booking_ref text not null,
        guest_name text not null,
        phone text not null,
        guests_count integer not null default 2,
        time_slot text not null,
        date text not null default 'Today',
        area_preference text not null,
        occasion text,
        status text not null default 'PENDING',
        assigned_table text,
        deposit_amount integer not null default 0,
        platform_fee_percent numeric(5,2) not null default 5.00,
        platform_fee_amount integer not null default 0,
        net_restaurant_payable integer not null default 0,
        merchant_commission_percent numeric(5,2) not null default 0.00,
        seated_at text,
        completed_at text,
        bill_amount integer,
        notes text,
        is_walk_in boolean not null default false,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
    `;

    const id = `dres_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const tbBuf = new Uint32Array(1);
    crypto.getRandomValues(tbBuf);
    const bookingRef = `TB-${100000 + (tbBuf[0] % 900000)}`;

    await sql`
      insert into dining_reservations (
        id, restaurant_id, booking_ref, guest_name, phone, guests_count,
        time_slot, date, area_preference, occasion, status, is_walk_in
      ) values (
        ${id}, ${restaurantId}, ${bookingRef}, ${guestName}, ${guestPhone}, ${Math.max(1, Math.min(30, Math.round(guestsCount)))},
        ${timeSlot}, ${date}, ${areaPreference}, ${occasion}, 'PENDING', false
      )
    `;

    return {
      ok: true as const,
      id,
      bookingRef,
      status: "PENDING",
      restaurantName: existing[0].name,
    };
  });

