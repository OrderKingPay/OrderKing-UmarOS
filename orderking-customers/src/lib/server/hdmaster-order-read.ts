import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import type { OrderDetail } from "@/lib/market-types";
import type { QuoteLine } from "@/lib/pricing";
import { loadConfig } from "./load-config";

const statusMap: Record<string, OrderDetail["status"]> = {
  PENDING: "PLACED", CONFIRMED: "ACCEPTED", PREPARING: "PREPARING", READY: "READY", RIDER_ASSIGNED: "RIDER_ASSIGNED",
  PICKED_UP: "PICKED_UP", ON_THE_WAY: "ON_THE_WAY", ARRIVING: "ON_THE_WAY", DELIVERED: "DELIVERED", CANCELLED: "CANCELLED",
  RESTAURANT_REJECTED: "REJECTED", PAYMENT_FAILED: "FAILED_PAYMENT", DELIVERY_FAILED: "DELIVERY_FAILED", CUSTOMER_UNAVAILABLE: "DELIVERY_FAILED",
  REFUNDED: "REFUNDED", REFUND_PENDING: "REFUNDED", DISPUTED: "CANCELLED",
};

type DbOrderMoneyRow = {
  food_subtotal_paise?: number | null;
  food_paise?: number | null;
  restaurant_discount_paise?: number | null;
  platform_discount_paise?: number | null;
  packaging_paise?: number | null;
  packing_paise?: number | null;
  delivery_fee_paise?: number | null;
  service_fee_paise?: number | null;
  platform_fee_paise?: number | null;
  tax_paise?: number | null;
  total_paise?: number | null;
  customer_total_paise?: number | null;
};

type DbPriceLineRow = {
  code: string;
  name: string;
  amount_paise: number;
  source: string;
  funded_by: string | null;
  reason: string;
};

export function buildItemizedOrderLines(params: {
  items: { name: string; qty: number; unit_paise: number }[];
  totalPaise: number;
  dbPriceLines?: DbPriceLineRow[];
  dbOrder?: DbOrderMoneyRow | null;
  rowMoney?: DbOrderMoneyRow | null;
}): QuoteLine[] {
  if (params.dbPriceLines && params.dbPriceLines.length > 0) {
    const mapped: QuoteLine[] = params.dbPriceLines.map((l) => ({
      code: l.code,
      name: l.name,
      amountPaise: Number(l.amount_paise),
      source: l.source as QuoteLine["source"],
      fundedBy: (l.funded_by ?? "CUSTOMER") as QuoteLine["fundedBy"],
      reason: l.reason,
    }));
    if (!mapped.some((l) => l.code === "TOTAL")) {
      mapped.push({
        code: "TOTAL",
        name: "To pay",
        amountPaise: Number(params.totalPaise),
        source: "item",
        fundedBy: "CUSTOMER",
        reason: "Customer payable. Every other line is included in this total.",
      });
    }
    return mapped;
  }

  const itemsSubtotal = params.items.reduce(
    (sum, item) => sum + Number(item.unit_paise || 0) * Number(item.qty || 0),
    0,
  );
  const src = params.dbOrder ?? params.rowMoney ?? {};
  const foodPaise = Number(
    src.food_subtotal_paise ??
      src.food_paise ??
      params.rowMoney?.food_subtotal_paise ??
      params.rowMoney?.food_paise ??
      itemsSubtotal,
  );
  const restaurantDiscountPaise = Math.max(
    0,
    Number(src.restaurant_discount_paise ?? params.rowMoney?.restaurant_discount_paise ?? 0),
  );
  const platformDiscountPaise = Math.max(
    0,
    Number(src.platform_discount_paise ?? params.rowMoney?.platform_discount_paise ?? 0),
  );
  const packagingPaise = Math.max(
    0,
    Number(src.packaging_paise ?? src.packing_paise ?? params.rowMoney?.packaging_paise ?? 0),
  );
  const deliveryFeePaise = Math.max(
    0,
    Number(src.delivery_fee_paise ?? params.rowMoney?.delivery_fee_paise ?? 0),
  );
  const serviceFeePaise = Math.max(
    0,
    Number(src.service_fee_paise ?? src.platform_fee_paise ?? params.rowMoney?.service_fee_paise ?? 0),
  );
  const taxPaise = Math.max(0, Number(src.tax_paise ?? params.rowMoney?.tax_paise ?? 0));
  const totalPaise = Number(
    params.totalPaise || src.total_paise || src.customer_total_paise || foodPaise,
  );

  const lines: QuoteLine[] = [
    {
      code: "FOOD",
      name: "Food Total",
      amountPaise: foodPaise,
      source: "item",
      fundedBy: "CUSTOMER",
      reason: "Sum of item prices including chosen variants and add-ons.",
    },
  ];
  if (restaurantDiscountPaise > 0) {
    lines.push({
      code: "RESTAURANT_DISCOUNT",
      name: "Kitchen discount",
      amountPaise: -restaurantDiscountPaise,
      source: "promotion",
      fundedBy: "RESTAURANT",
      reason: "Discount funded by the kitchen.",
    });
  }
  if (platformDiscountPaise > 0) {
    lines.push({
      code: "PLATFORM_DISCOUNT",
      name: "Platform discount",
      amountPaise: -platformDiscountPaise,
      source: "promotion",
      fundedBy: "PLATFORM",
      reason: "Discount funded by the platform.",
    });
  }
  if (packagingPaise > 0) {
    lines.push({
      code: "PACKAGING",
      name: "Packaging",
      amountPaise: packagingPaise,
      source: "packaging",
      fundedBy: "CUSTOMER",
      reason: "Hygienic thermal packaging charged by the kitchen.",
    });
  }
  lines.push({
    code: "DELIVERY",
    name: "Delivery Fee",
    amountPaise: deliveryFeePaise,
    source: "delivery",
    fundedBy: "CUSTOMER",
    reason: deliveryFeePaise === 0 ? "Delivery fee waived." : "Distance-based delivery fee.",
  });
  if (serviceFeePaise > 0) {
    lines.push({
      code: "SERVICE",
      name: "Platform & Service Fee",
      amountPaise: serviceFeePaise,
      source: "service",
      fundedBy: "CUSTOMER",
      reason: "Platform uptime, small cart, and marketplace service charges.",
    });
  }
  if (taxPaise > 0) {
    lines.push({
      code: "TAX",
      name: "Govt Taxes (GST Sec 9(5))",
      amountPaise: taxPaise,
      source: "tax",
      fundedBy: "CUSTOMER",
      reason: "Statutory 5% CGST Sec 9(5) & 18% GST on platform services.",
    });
  }

  const accountedSum =
    foodPaise -
    restaurantDiscountPaise -
    platformDiscountPaise +
    packagingPaise +
    deliveryFeePaise +
    serviceFeePaise +
    taxPaise;
  const extrasDiff = totalPaise - accountedSum;
  if (extrasDiff > 0) {
    lines.push({
      code: packagingPaise === 0 ? "PACKAGING" : "SERVICE",
      name: packagingPaise === 0 ? "Packaging & Order Extras" : "Partner Tip / Extras",
      amountPaise: extrasDiff,
      source: packagingPaise === 0 ? "packaging" : "service",
      fundedBy: "CUSTOMER",
      reason: "Kitchen packaging, rider tip, or donations included in order total.",
    });
  }

  lines.push({
    code: "TOTAL",
    name: "To pay",
    amountPaise: totalPaise,
    source: "item",
    fundedBy: "CUSTOMER",
    reason: "Customer payable. Every other line is included in this total.",
  });

  return lines;
}

export const getMyHDmasterOrder = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: { orderId: string }) => input)
  .handler(async ({ context, data }: any) => {
    const cfg = await loadConfig();
    if (cfg.marketplace.launchMode !== "live") return { order: null as OrderDetail | null };
    const baseUrl = process.env.HDMASTER_URL?.replace(/\/$/, "");
    const token = process.env.ORDERKING_SERVICE_TOKEN?.trim();
    if (!baseUrl || !token) throw new Error("HDmaster integration is not configured.");
    const response = await fetch(
      `${baseUrl}/v1/admin/customer-order?orderId=${encodeURIComponent(String(data.orderId ?? ""))}&customerRef=${encodeURIComponent(String(context.userId ?? ""))}`,
      { headers: { authorization: `Bearer ${token}` }, cache: "no-store" },
    );
    const payload = (await response.json().catch(() => ({}))) as { data?: any; error?: string };
    if (!response.ok) throw new Error(payload.error ?? `HDmaster order read failed (${response.status})`);
    const row = payload.data;
    if (!row) return { order: null as OrderDetail | null };

    let dbPriceLines: DbPriceLineRow[] = [];
    let dbOrder: DbOrderMoneyRow | null = null;
    try {
      const sql = await getSql();
      dbPriceLines = await sql<DbPriceLineRow>`
        select code, name, amount_paise, source, funded_by, reason
        from order_price_lines
        where order_id = ${row.id}
        order by sort_order
      `;
      if (dbPriceLines.length === 0) {
        const ordRows = await sql<DbOrderMoneyRow>`
          select food_subtotal_paise, food_paise, restaurant_discount_paise, platform_discount_paise,
                 packaging_paise, packing_paise, delivery_fee_paise, service_fee_paise, platform_fee_paise,
                 tax_paise, total_paise, customer_total_paise
          from orders
          where id = ${row.id}
          limit 1
        `;
        dbOrder = ordRows[0] ?? null;
      }
    } catch {
      // Non-blocking fallback to HDmaster row breakdown
    }

    const status = statusMap[row.status] ?? "PLACED";
    const rowItems = (row.items ?? []).map((i: any) => ({
      name: String(i.name || "Item"),
      qty: Number(i.qty || 1),
      unit_paise: Number(i.unit_paise || 0),
    }));
    const lines = buildItemizedOrderLines({
      items: rowItems,
      totalPaise: Number(row.total_paise ?? 0),
      dbPriceLines,
      dbOrder,
      rowMoney: row,
    });

    const address =
      typeof row.delivery_address_json === "string"
        ? row.delivery_address_json
        : row.delivery_address_json
          ? JSON.stringify(row.delivery_address_json)
          : "";

    return {
      order: {
        summary: {
          id: row.id,
          publicId: row.public_id || row.id,
          status,
          restaurantName: row.restaurant_name,
          restaurantSlug: row.restaurant_slug,
          totalPaise: Number(row.total_paise),
          placedAt: row.placed_at,
          itemPreview: rowItems.map((i: { name: string }) => i.name).join(", "),
          dataLabel: row.data_mode === "PRODUCTION" || row.data_mode === "LIVE" ? "REAL" : "SIMULATED",
        },
        status,
        paymentMethod: row.payment_method,
        paymentStatus: row.payment_status,
        deliveryOtp: row.delivery_otp,
        notes: null,
        address,
        lines,
        items: rowItems.map((i: { name: string; qty: number; unit_paise: number }) => ({
          name: i.name,
          quantity: i.qty,
          lineTotalPaise: i.qty * i.unit_paise,
          instructions: null,
        })),
        events: (row.events ?? []).map((e: any) => ({
          toStatus: statusMap[e.to_status] ?? e.to_status,
          createdAt: e.created_at,
          note: e.note,
        })),
        restaurantSimulated: false,
        canCancel: ["PLACED", "ACCEPTED"].includes(status),
      } as OrderDetail,
    };
  });
