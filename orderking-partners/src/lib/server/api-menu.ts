import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { newId, asInt, asBool } from "@/lib/utils";
import { paise } from "@/lib/money";
import { withVendor, writeAudit } from "./helpers";
import type { Sql } from "@/lib/db";
import type { AvailabilityStatus, DietFlag } from "@/lib/contracts";
import { createPresignedUpload } from "./storage.server";
import { getMenuLockState, assertMenuUnlocked } from "@/lib/merchant-kyc";

export type ModifierOption = {
  id: string;
  name: string;
  pricePaise?: number; // base price in paise (e.g. 3000 for ₹30)
  price?: string; // string price in rupees (e.g. "30")
  isDefault?: boolean;
  inStock?: boolean;
  isActive?: boolean;
  // Variant price adders (e.g. Extra Cheese +₹30 on Regular / +₹60 on Large)
  variantPriceAdders?: Record<string, number>;
  variantPriceOverrides?: Record<string, number>;
};

export type ModifierGroup = {
  id: string;
  title: string; // Group Title
  minSelect: number; // Min selection limits (0 for optional, 1 for required)
  maxSelect: number; // Max selection limits (1 for radio, >1 for checkbox)
  type: "RADIO" | "CHECKBOX"; // Radio vs Checkbox
  required?: boolean;
  options: ModifierOption[];
};

type MenuItemRow = {
  id: string;
  category_id: string;
  name: string;
  description: string;
  diet: string;
  tags: string;
  recommended: boolean;
  best_seller: boolean;
  prep_minutes: number | null;
  sort_order: number;
  is_active: boolean;
  image_url: string | null;
  modifier_groups?: string | ModifierGroup[] | null;
};

export const getMenu = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((d: { restaurantId?: string }) => d)
  .handler(async ({ context, data }) => {
    return withVendor(context.userId, data.restaurantId, "menu.view", async (sql, ctx) => {
      const categories = await sql<{ id: string; name: string; sort_order: number; is_active: boolean }>`
        select id, name, sort_order, is_active from categories
        where restaurant_id = ${ctx.restaurantId}
        order by sort_order, name
      `;
      const menuCategories = await sql<{ id: string; name_en: string; sort_order: number }>`
        select id, name_en, sort_order from menu_categories
        where restaurant_id = ${ctx.restaurantId}
        order by sort_order, name_en
      `.catch((err: unknown) => {
        if ((err as { code?: string } | null)?.code !== "42P01") {
          console.warn("[PartnerMenu] menu_categories read warning:", err);
        }
        return [];
      });
      const categoryMap = new Map<string, { id: string; name: string; sort_order: number; is_active: boolean }>();
      for (const c of categories) categoryMap.set(c.id, c);
      for (const mc of menuCategories) {
        if (!categoryMap.has(mc.id)) {
          categoryMap.set(mc.id, { id: mc.id, name: mc.name_en, sort_order: mc.sort_order ?? 1, is_active: true });
        }
      }
      let items: MenuItemRow[] = [];
      try {
        items = await sql<MenuItemRow>`
          select id, category_id, name, description, diet, tags, recommended, best_seller,
                 prep_minutes, sort_order, is_active, image_url, modifier_groups
          from items where restaurant_id = ${ctx.restaurantId}
          order by sort_order, name
        `;
      } catch {
        items = await sql<MenuItemRow>`
          select id, category_id, name, description, diet, tags, recommended, best_seller,
                 prep_minutes, sort_order, is_active, image_url
          from items where restaurant_id = ${ctx.restaurantId}
          order by sort_order, name
        `;
      }
      const catalogMenuItems = await sql<{
        id: string;
        category_id: string | null;
        category: string | null;
        name: string;
        name_en: string | null;
        description_en: string | null;
        veg: boolean;
        bestseller: boolean;
        available: boolean;
        base_price_paise: number;
        price_paise: number;
        sort_order: number;
        image_url: string | null;
      }>`
        select id, category_id, category, name, name_en, description_en, veg, bestseller, available,
               base_price_paise, price_paise, sort_order, image_url
        from menu_items
        where restaurant_id = ${ctx.restaurantId}
        order by sort_order, name
      `.catch((err: unknown) => {
        if ((err as { code?: string } | null)?.code !== "42P01") {
          console.warn("[PartnerMenu] menu_items read warning:", err);
        }
        return [];
      });
      const variants = await sql<{
        id: string;
        item_id: string;
        name: string;
        price_paise: number;
        sort_order: number;
        is_active: boolean;
      }>`
        select id, item_id, name, price_paise, sort_order, is_active
        from variants where restaurant_id = ${ctx.restaurantId}
        order by sort_order
      `;
      const existingItemIds = new Set(items.map((it) => it.id));
      const existingVariantItemIds = new Set(variants.map((v) => v.item_id));
      const menuItemDefaultAvail = new Map<string, string>();
      for (const mi of catalogMenuItems) {
        menuItemDefaultAvail.set(mi.id, mi.available ? "available" : "out_of_stock");
        const resolvedCatId = mi.category_id || `cat_${ctx.restaurantId}_${(mi.category || "menu").toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
        if (!categoryMap.has(resolvedCatId)) {
          categoryMap.set(resolvedCatId, {
            id: resolvedCatId,
            name: mi.category || "Menu",
            sort_order: 100,
            is_active: true,
          });
        }
        if (!existingItemIds.has(mi.id)) {
          items.push({
            id: mi.id,
            category_id: resolvedCatId,
            name: mi.name_en || mi.name,
            description: mi.description_en || "",
            diet: mi.veg ? "VEG" : "NON_VEG",
            tags: "",
            recommended: false,
            best_seller: Boolean(mi.bestseller),
            prep_minutes: null,
            sort_order: mi.sort_order ?? 1,
            is_active: true,
            image_url: mi.image_url ?? null,
          });
        }
        if (!existingVariantItemIds.has(mi.id)) {
          variants.push({
            id: `var_base_${mi.id}`,
            item_id: mi.id,
            name: "Regular",
            price_paise: asInt(mi.base_price_paise || mi.price_paise),
            sort_order: 0,
            is_active: true,
          });
        }
      }
      const addons = await sql<{ id: string; name: string; price_paise: number; is_active: boolean }>`
        select id, name, price_paise, is_active from addons where restaurant_id = ${ctx.restaurantId}
      `;
      const links = await sql<{ item_id: string; addon_id: string }>`
        select ia.item_id, ia.addon_id
        from item_addons ia
        join items i on i.id = ia.item_id
        where i.restaurant_id = ${ctx.restaurantId}
      `;
      // Automated reset for temporary 86 stock where next_available_at (e.g. 06:00 AM next-day) has passed
      await sql`
        update item_availability
        set status = 'available', next_available_at = null, updated_at = now()
        where restaurant_id = ${ctx.restaurantId}
          and status <> 'available'
          and next_available_at is not null
          and next_available_at <= now()
      `;

      const availability = await sql<{
        item_id: string;
        status: string;
        next_available_at: string | null;
        note: string;
      }>`
        select item_id,
               case
                 when next_available_at is not null and next_available_at <= now() then 'available'
                 else status
               end as status,
               case
                 when next_available_at is not null and next_available_at <= now() then null
                 else next_available_at::text
               end as next_available_at,
               note
        from item_availability where restaurant_id = ${ctx.restaurantId}
      `;
      const mergedCategories = Array.from(categoryMap.values()).sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
      const lockState = getMenuLockState(ctx.verificationStatus);
      return {
        restaurantId: ctx.restaurantId,
        role: ctx.role,
        dataLabel: ctx.dataLabel,
        verificationStatus: ctx.verificationStatus,
        menuStatus: lockState.menuStatus,
        isMenuLocked: lockState.isLocked,
        menuLockReason: lockState.reason,
        categories: mergedCategories,
        items: items.map((it) => {
          let modifierGroups: ModifierGroup[] = [];
          if (it.modifier_groups) {
            try {
              modifierGroups = typeof it.modifier_groups === "string"
                ? JSON.parse(it.modifier_groups)
                : (it.modifier_groups as ModifierGroup[]);
            } catch {
              modifierGroups = [];
            }
          }
          const { modifier_groups: _rawMg, ...itemFields } = it;
          return {
            ...itemFields,
            recommended: asBool(it.recommended),
            bestSeller: asBool(it.best_seller),
            isActive: asBool(it.is_active),
            availability: availability.find((a) => a.item_id === it.id)?.status ?? menuItemDefaultAvail.get(it.id) ?? "available",
            nextAvailableAt: availability.find((a) => a.item_id === it.id)?.next_available_at ?? null,
            variants: variants.filter((v) => v.item_id === it.id).map((v) => ({
              ...v,
              pricePaise: asInt(v.price_paise),
              isActive: asBool(v.is_active),
            })),
            addonIds: links.filter((l) => l.item_id === it.id).map((l) => l.addon_id),
            modifierGroups,
          };
        }),
        addons: addons.map((a) => ({ ...a, pricePaise: asInt(a.price_paise), isActive: asBool(a.is_active) })),
      };
    });
  });

export async function buildUniqueCategorySlug(
  sql: Sql,
  restaurantId: string,
  name: string,
  categoryId?: string,
): Promise<string> {
  const baseSlug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "category";
  const restTag =
    restaurantId.replace(/[^a-z0-9]/gi, "").slice(-6).toLowerCase() || "rest";

  try {
    const existing = await sql<{ id: string; slug: string }>`
      select id, slug from categories
      where slug = ${baseSlug}
         or slug like ${`${baseSlug}-%`}
    `;
    const usedSlugs = new Set(
      (existing || [])
        .filter((row) => !categoryId || row.id !== categoryId)
        .map((row) => String(row.slug || "").trim())
        .filter(Boolean),
    );
    if (!usedSlugs.has(baseSlug)) return baseSlug;

    const restScoped = `${baseSlug}-${restTag}`;
    if (!usedSlugs.has(restScoped)) return restScoped;

    for (let idx = 2; idx <= 50; idx++) {
      const candidate = `${restScoped}-${idx}`;
      if (!usedSlugs.has(candidate)) return candidate;
    }
  } catch {
    // Fallback to scoped slug if isolated local test schema lacks categories.slug
  }

  const suffix = (categoryId || newId("cat")).replace(/[^a-z0-9]/gi, "").slice(-6).toLowerCase();
  return `${baseSlug}-${suffix || Date.now().toString(36)}`;
}

export async function handleSaveCategory(
  sql: Sql,
  ctx: { restaurantId: string; verificationStatus: string },
  data: { restaurantId?: string; id?: string; name: string; sortOrder?: number },
) {
  assertMenuUnlocked(ctx.verificationStatus);
  const name = data.name.trim();
  if (!name) throw new Error("Category name is required");
  if (data.id) {
    try {
      await sql`
        update categories
        set name = ${name},
            name_en = ${name},
            name_bn = ${name},
            sort_order = ${asInt(data.sortOrder)}
        where id = ${data.id} and restaurant_id = ${ctx.restaurantId}
      `;
    } catch (updErr: any) {
      const msg = String(updErr?.message || updErr || "");
      if (!msg.includes("does not exist")) throw updErr;
      await sql`
        update categories set name = ${name}, sort_order = ${asInt(data.sortOrder)}
        where id = ${data.id} and restaurant_id = ${ctx.restaurantId}
      `;
    }
    try {
      await sql`
        update menu_categories set name_en = ${name}, name_bn = ${name}, sort_order = ${asInt(data.sortOrder, 1)}
        where id = ${data.id} and restaurant_id = ${ctx.restaurantId}
      `;
    } catch {
      // non-fatal
    }
    return { ok: true as const, id: data.id };
  }

  const id = newId("cat");
  let slug = await buildUniqueCategorySlug(sql, ctx.restaurantId, name, id);
  const insertWithSlug = async (slugValue: string) => {
    await sql`
      insert into categories (id, restaurant_id, slug, name_en, name_bn, name, sort_order, active, is_active)
      values (${id}, ${ctx.restaurantId}, ${slugValue}, ${name}, ${name}, ${name}, ${asInt(data.sortOrder)}, true, true)
    `;
  };

  try {
    await insertWithSlug(slug);
  } catch (catErr: any) {
    const msg = String(catErr?.message || catErr || "");
    if (catErr?.code === "23505" || msg.includes("categories_slug_key") || msg.toLowerCase().includes("unique")) {
      slug = `${slug}-${id.replace(/[^a-z0-9]/gi, "").slice(-4).toLowerCase()}`;
      await insertWithSlug(slug);
    } else if (msg.includes("does not exist")) {
      await sql`
        insert into categories (id, restaurant_id, name, sort_order)
        values (${id}, ${ctx.restaurantId}, ${name}, ${asInt(data.sortOrder)})
      `;
    } else {
      throw catErr;
    }
  }

  try {
    await sql`
      insert into menu_categories (id, restaurant_id, name_en, name_bn, sort_order)
      values (${id}, ${ctx.restaurantId}, ${name}, ${name}, ${asInt(data.sortOrder, 1)})
      on conflict (id) do update set name_en = excluded.name_en, sort_order = excluded.sort_order
    `;
  } catch {
    // non-fatal
  }
  return { ok: true as const, id, slug };
}

export const saveCategory = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { restaurantId?: string; id?: string; name: string; sortOrder?: number }) => d)
  .handler(async ({ context, data }) => {
    return withVendor(context.userId, data.restaurantId, "menu.edit", async (sql, ctx) => {
      return handleSaveCategory(sql, ctx, data);
    });
  });

export const reorderCategories = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { restaurantId?: string; orderedIds: string[] }) => d)
  .handler(async ({ context, data }) => {
    return withVendor(context.userId, data.restaurantId, "menu.edit", async (sql, ctx) => {
      assertMenuUnlocked(ctx.verificationStatus);
      if (data.orderedIds.length > 0) {
        await sql.query(
          `update categories as c
           set sort_order = v.ord
           from unnest($1::text[], $2::int[]) as v(id, ord)
           where c.id = v.id and c.restaurant_id = $3`,
          [data.orderedIds, data.orderedIds.map((_, idx) => idx), ctx.restaurantId],
        );
      }
      return { ok: true as const };
    });
  });

export const getMenuItemUploadUrl = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { restaurantId?: string; fileName: string; contentType: string; itemId?: string }) => d)
  .handler(async ({ context, data }) => {
    return withVendor(context.userId, data.restaurantId, "menu.edit", async (_sql, ctx) => {
      assertMenuUnlocked(ctx.verificationStatus);
      const upload = await createPresignedUpload({
        fileName: data.fileName,
        contentType: data.contentType,
        target: "menu_item",
        targetId: data.itemId || ctx.restaurantId,
      });
      return upload;
    });
  });

export const saveItem = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: {
    restaurantId?: string;
    id?: string;
    categoryId: string;
    name: string;
    description?: string;
    diet?: DietFlag;
    tags?: string;
    recommended?: boolean;
    prepMinutes?: number | null;
    imageUrl?: string | null;
    variants: { id?: string; name: string; pricePaise: number }[];
    addonIds?: string[];
    modifierGroups?: ModifierGroup[];
  }) => d)
  .handler(async ({ context, data }) => {
    return withVendor(context.userId, data.restaurantId, "menu.edit", async (sql, ctx) => {
      assertMenuUnlocked(ctx.verificationStatus);
      const name = data.name.trim();
      if (!name) throw new Error("Item name is required");
      if (!data.variants.length) throw new Error("At least one variant is required");
      for (const v of data.variants) paise(v.pricePaise);

      const cat = await sql<{ id: string; name?: string }>`
        select id, name from categories where id = ${data.categoryId} and restaurant_id = ${ctx.restaurantId}
      `;
      if (!cat[0]) throw new Error("Category not found");

      try {
        const catName = cat[0].name || name;
        await sql`
          insert into menu_categories (id, restaurant_id, name_en, name_bn, sort_order)
          values (${data.categoryId}, ${ctx.restaurantId}, ${catName}, ${catName}, 1)
          on conflict (id) do nothing
        `;
      } catch (mcErr: unknown) {
        if ((mcErr as { code?: string } | null)?.code !== "42P01") {
          console.warn("[PartnerMenu] menu_categories mirror skipped:", mcErr);
        }
      }

      const modifierGroupsJson = JSON.stringify(data.modifierGroups ?? []);

      let itemId = data.id;
      if (itemId) {
        const owned = await sql<{ id: string }>`
          select id from items where id = ${itemId} and restaurant_id = ${ctx.restaurantId}
        `;
        if (!owned[0]) throw new Error("Item not found");
        try {
          await sql`
            update items set
              category_id = ${data.categoryId},
              name = ${name},
              description = ${data.description ?? ""},
              diet = ${data.diet ?? "NONVEG"},
              tags = ${data.tags ?? ""},
              recommended = ${Boolean(data.recommended)},
              prep_minutes = ${data.prepMinutes ?? null},
              image_url = coalesce(${data.imageUrl ?? null}, image_url),
              modifier_groups = ${modifierGroupsJson}::jsonb
            where id = ${itemId} and restaurant_id = ${ctx.restaurantId}
          `;
        } catch {
          await sql`
            update items set
              category_id = ${data.categoryId},
              name = ${name},
              description = ${data.description ?? ""},
              diet = ${data.diet ?? "NONVEG"},
              tags = ${data.tags ?? ""},
              recommended = ${Boolean(data.recommended)},
              prep_minutes = ${data.prepMinutes ?? null},
              image_url = coalesce(${data.imageUrl ?? null}, image_url)
            where id = ${itemId} and restaurant_id = ${ctx.restaurantId}
          `;
        }
      } else {
        itemId = newId("itm");
        try {
          await sql`
            insert into items (
              id, restaurant_id, category_id, name, description, diet, tags, recommended, prep_minutes, image_url, modifier_groups
            ) values (
              ${itemId}, ${ctx.restaurantId}, ${data.categoryId}, ${name},
              ${data.description ?? ""}, ${data.diet ?? "NONVEG"}, ${data.tags ?? ""},
              ${Boolean(data.recommended)}, ${data.prepMinutes ?? null}, ${data.imageUrl ?? null},
              ${modifierGroupsJson}::jsonb
            )
          `;
        } catch {
          await sql`
            insert into items (
              id, restaurant_id, category_id, name, description, diet, tags, recommended, prep_minutes, image_url
            ) values (
              ${itemId}, ${ctx.restaurantId}, ${data.categoryId}, ${name},
              ${data.description ?? ""}, ${data.diet ?? "NONVEG"}, ${data.tags ?? ""},
              ${Boolean(data.recommended)}, ${data.prepMinutes ?? null}, ${data.imageUrl ?? null}
            )
          `;
        }
        await sql`
          insert into item_availability (item_id, restaurant_id, status)
          values (${itemId}, ${ctx.restaurantId}, 'available')
        `;
      }

      const existing = await sql<{ id: string }>`
        select id from variants where item_id = ${itemId} and restaurant_id = ${ctx.restaurantId}
      `;
      const keep = new Set<string>();
      let sort = 0;
      for (const v of data.variants) {
        if (v.id && existing.some((e) => e.id === v.id)) {
          keep.add(v.id);
          await sql`
            update variants set name = ${v.name.trim()}, price_paise = ${v.pricePaise}, sort_order = ${sort}
            where id = ${v.id} and restaurant_id = ${ctx.restaurantId}
          `;
          try {
            await sql`
              update menu_variants
              set name_en = ${v.name.trim()}, name_bn = ${v.name.trim()}, price_paise = ${v.pricePaise}, available = true
              where id = ${v.id}
            `;
          } catch (mvErr: unknown) {
            if ((mvErr as { code?: string } | null)?.code !== "42P01") {
              console.warn("[PartnerMenu] menu_variants update mirror skipped:", mvErr);
            }
          }
        } else {
          const vid = newId("var");
          keep.add(vid);
          await sql`
            insert into variants (id, item_id, restaurant_id, name, price_paise, sort_order)
            values (${vid}, ${itemId}, ${ctx.restaurantId}, ${v.name.trim()}, ${v.pricePaise}, ${sort})
          `;
          try {
            await sql`
              insert into menu_variants (id, item_id, name_en, name_bn, price_paise, is_default, available, sort_order)
              values (${vid}, ${itemId}, ${v.name.trim()}, ${v.name.trim()}, ${v.pricePaise}, ${sort === 0}, true, ${sort})
              on conflict (id) do update set price_paise = excluded.price_paise, available = true
            `;
          } catch (mvErr: unknown) {
            if ((mvErr as { code?: string } | null)?.code !== "42P01") {
              console.warn("[PartnerMenu] menu_variants insert mirror skipped:", mvErr);
            }
          }
        }
        sort += 1;
      }
      const deactivateIds = existing.filter((e) => !keep.has(e.id)).map((e) => e.id);
      if (deactivateIds.length > 0) {
        await sql.query(
          `update variants set is_active = false where id = any($1::text[]) and restaurant_id = $2`,
          [deactivateIds, ctx.restaurantId],
        );
      }

      await sql`delete from item_addons where item_id = ${itemId}`;
      const addonIds = (data.addonIds ?? []).filter(Boolean);
      if (addonIds.length > 0) {
        await sql.query(
          `insert into item_addons (item_id, addon_id)
           select $1, id from addons where id = any($2::text[]) and restaurant_id = $3`,
          [itemId, addonIds, ctx.restaurantId],
        );
      }
      const basePricePaise = data.variants[0]?.pricePaise ?? 0;
      const isVeg = (data.diet ?? "NONVEG") === "VEG";
      try {
        await sql`
          insert into menu_items (
            id, restaurant_id, category_id, name_en, name_bn, name, description_en,
            veg, available, base_price_paise, price_paise, sort_order, data_label
          ) values (
            ${itemId}, ${ctx.restaurantId}, ${data.categoryId}, ${name}, ${name}, ${name}, ${data.description ?? ""},
            ${isVeg}, true, ${basePricePaise}, ${basePricePaise}, 1, 'REAL'
          )
          on conflict (id) do update set
            category_id = excluded.category_id,
            name_en = excluded.name_en,
            name_bn = excluded.name_bn,
            name = excluded.name,
            description_en = excluded.description_en,
            veg = excluded.veg,
            available = true,
            base_price_paise = excluded.base_price_paise,
            price_paise = excluded.price_paise
        `;
      } catch {
        // non-fatal if table schema differs in development
      }

      await writeAudit(sql, {
        restaurantId: ctx.restaurantId,
        actorUserId: context.userId,
        action: data.id ? "item_update" : "item_create",
        entityType: "item",
        entityId: itemId,
        detail: "Menu change does not alter historical order snapshots",
      });
      return { ok: true as const, id: itemId };
    });
  });

export const duplicateItem = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { restaurantId?: string; itemId: string }) => d)
  .handler(async ({ context, data }) => {
    return withVendor(context.userId, data.restaurantId, "menu.edit", async (sql, ctx) => {
      assertMenuUnlocked(ctx.verificationStatus);
      const items = await sql<{ id: string }>`
        select id from items where id = ${data.itemId} and restaurant_id = ${ctx.restaurantId}
      `;
      if (!items[0]) throw new Error("Item not found");
      const nid = newId("itm");
      try {
        await sql`
          insert into items (
            id, restaurant_id, category_id, name, description, diet, tags, recommended, prep_minutes, sort_order, modifier_groups
          )
          select ${nid}, restaurant_id, category_id, name || ' (copy)', description, diet, tags, false, prep_minutes, sort_order + 1, modifier_groups
          from items where id = ${data.itemId} and restaurant_id = ${ctx.restaurantId}
        `;
      } catch {
        await sql`
          insert into items (
            id, restaurant_id, category_id, name, description, diet, tags, recommended, prep_minutes, sort_order
          )
          select ${nid}, restaurant_id, category_id, name || ' (copy)', description, diet, tags, false, prep_minutes, sort_order + 1
          from items where id = ${data.itemId} and restaurant_id = ${ctx.restaurantId}
        `;
      }
      const variants = await sql<{
        name: string;
        price_paise: number;
        sort_order: number;
      }>`
        select name, price_paise, sort_order from variants
        where item_id = ${data.itemId} and restaurant_id = ${ctx.restaurantId}
      `;
      if (variants.length > 0) {
        await sql.query(
          `insert into variants (id, item_id, restaurant_id, name, price_paise, sort_order)
           select v.vid, $1, $2, v.name, v.price, v.sort
           from unnest($3::text[], $4::text[], $5::int[], $6::int[]) as v(vid, name, price, sort)`,
          [
            nid,
            ctx.restaurantId,
            variants.map(() => newId("var")),
            variants.map((v) => v.name),
            variants.map((v) => v.price_paise),
            variants.map((v) => v.sort_order),
          ],
        );
      }
      await sql`
        insert into item_availability (item_id, restaurant_id, status)
        values (${nid}, ${ctx.restaurantId}, 'available')
      `;
      await sql`
        insert into item_addons (item_id, addon_id)
        select ${nid}, addon_id from item_addons where item_id = ${data.itemId}
      `;
      return { ok: true as const, id: nid };
    });
  });

export const setAvailability = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: {
    restaurantId?: string;
    itemIds: string[];
    status: AvailabilityStatus;
    nextAvailableAt?: string | null;
  }) => d)
  .handler(async ({ context, data }) => {
    return withVendor(context.userId, data.restaurantId, "availability.edit", async (sql, ctx) => {
      assertMenuUnlocked(ctx.verificationStatus);
      const itemIds = data.itemIds.filter(Boolean);
      if (itemIds.length > 0) {
        await sql.query(
          `insert into item_availability (item_id, restaurant_id, status, next_available_at, updated_at)
           select id, restaurant_id, $2, $3, now()
           from items where id = any($1::text[]) and restaurant_id = $4
           on conflict (item_id) do update set
             status = excluded.status,
             next_available_at = excluded.next_available_at,
             updated_at = now()`,
          [itemIds, data.status, data.nextAvailableAt ?? null, ctx.restaurantId],
        );
        await sql.query(
          `update menu_items
           set available = ($2 = 'available')
           where id = any($1::text[]) and restaurant_id = $3`,
          [itemIds, data.status, ctx.restaurantId],
        );
      }
      return { ok: true as const };
    });
  });

export const saveAddon = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((d: { restaurantId?: string; id?: string; name: string; pricePaise: number }) => d)
  .handler(async ({ context, data }) => {
    return withVendor(context.userId, data.restaurantId, "menu.edit", async (sql, ctx) => {
      assertMenuUnlocked(ctx.verificationStatus);
      paise(data.pricePaise);
      const name = data.name.trim();
      if (!name) throw new Error("Add-on name is required");
      if (data.id) {
        await sql`
          update addons set name = ${name}, price_paise = ${data.pricePaise}
          where id = ${data.id} and restaurant_id = ${ctx.restaurantId}
        `;
        return { ok: true as const, id: data.id };
      }
      const id = newId("add");
      await sql`
        insert into addons (id, restaurant_id, name, price_paise)
        values (${id}, ${ctx.restaurantId}, ${name}, ${data.pricePaise})
      `;
      return { ok: true as const, id };
    });
  });

export async function fetchPublicCatalog() {
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  const rows = await sql<{
    id: string;
    display_name: string;
    cuisine: string;
    diet: string;
    address: string;
    data_label: string;
    verification_status: string;
    logo_url: string | null;
  }>`
    select id, display_name, cuisine, diet, address, data_label, verification_status, logo_url
    from restaurants
    where verification_status = 'VERIFIED'
      and data_label in ('REAL','VERIFIED','LIVE')
    order by display_name
  `;
  return {
    apiVersion: "v1" as const,
    restaurants: rows,
    note: "Only verified real kitchens.",
  };
}

export const listPublicCatalog = createServerFn({ method: "GET" }).handler(async () => {
  return fetchPublicCatalog();
});
