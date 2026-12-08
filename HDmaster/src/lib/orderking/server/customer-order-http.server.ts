import { randomInt } from "node:crypto";
import { ForbiddenError, requirePermission } from "@/lib/orderking/rbac";
import { appendAudit, ensureWorkspace, nid } from "@/lib/orderking/server/workspace.server";
import { getSql } from "@/lib/db";
import { z } from "zod";

function json(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } }); }
function failCustomerHttp(err: unknown): Response {
  if (err instanceof ForbiddenError) return json({ error: err.message, code: "FORBIDDEN" }, 403);
  const message = err instanceof Error ? err.message : "Unexpected error";
  if (message === "Unauthorized") return json({ error: message, code: "UNAUTHORIZED" }, 401);
  return json({ error: message, code: "BAD_REQUEST" }, 400);
}
function serviceUserId(request: Request): string { const authorization = request.headers.get("authorization")?.trim(); const token = process.env.ORDERKING_SERVICE_TOKEN?.trim(); const userId = process.env.ORDERKING_SERVICE_USER_ID?.trim(); if (!token || !userId || authorization !== `Bearer ${token}`) throw new Error("Unauthorized"); return userId; }

type CustomerOrderInput = {
  customerRef: string; restaurantId: string; cityId: string; zoneId: string; paymentMethod: "COD" | "UPI_SANDBOX" | "KING_PAY" | "RAZORPAY_ONLINE" | "DIRECT_UPI";
  foodPaise: number; restaurantDiscountPaise: number; platformDiscountPaise: number; deliveryFeePaise: number; serviceFeePaise: number; taxPaise: number; totalPaise: number; commissionPaise: number;
  address: { line1: string; area: string; landmark?: string; instructions?: string; label?: string; lat?: number; lng?: number }; notes?: string;
  lines: { itemId: string; name: string; qty: number; unitPaise: number }[];
};

async function authorizeService(request: Request) {
  const userId = serviceUserId(request);
  const ws = await ensureWorkspace(userId);
  return { userId, ws };
}

export async function handleCustomerOrderHttp(request: Request): Promise<Response> {
  try {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    const idempotencyKey = request.headers.get("Idempotency-Key")?.trim();
    if (!idempotencyKey || idempotencyKey.length < 8) return json({ error: "Idempotency-Key is required", code: "IDEMPOTENCY_REQUIRED" }, 400);
    const { ws } = await authorizeService(request);
    requirePermission(ws.ctx, "modify_orders", { orgId: ws.ctx.orgId, cityId: ws.ctx.cityId });
    
    const customerOrderSchema = z.object({
      customerRef: z.string().min(1),
      restaurantId: z.string().min(1),
      cityId: z.string().min(1),
      zoneId: z.string().min(1),
      paymentMethod: z.enum(["COD", "UPI_SANDBOX", "KING_PAY", "RAZORPAY_ONLINE", "DIRECT_UPI"]),
      foodPaise: z.number().min(0),
      restaurantDiscountPaise: z.number().min(0),
      platformDiscountPaise: z.number().min(0),
      deliveryFeePaise: z.number().min(0),
      serviceFeePaise: z.number().min(0),
      taxPaise: z.number().min(0),
      totalPaise: z.number().min(0),
      commissionPaise: z.number().min(0),
      address: z.object({
        line1: z.string().min(1),
        area: z.string().min(1),
        landmark: z.string().optional(),
        instructions: z.string().optional(),
        label: z.string().optional(),
        lat: z.number().optional(),
        lng: z.number().optional()
      }),
      notes: z.string().optional(),
      lines: z.array(z.object({
        itemId: z.string().min(1),
        name: z.string().min(1),
        qty: z.number().min(1),
        unitPaise: z.number().min(0)
      })).min(1)
    });

    let input: CustomerOrderInput;
    try {
      input = customerOrderSchema.parse(await request.json());
    } catch (e: any) {
      return json({ error: "Invalid request payload", details: e.errors, code: "INVALID_REQUEST" }, 400);
    }
    
    if (input.paymentMethod === "UPI_SANDBOX" && ws.dataMode === "PRODUCTION") return json({ error: "Sandbox payment is not permitted in PRODUCTION", code: "PAYMENT_MODE_INVALID" }, 409);
    if (input.paymentMethod === "COD") {
      const nowIst = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
      const hour = nowIst.getHours();
      if (hour >= 23 || hour < 4) {
        return json({
          error: "Cash on Delivery is locked out between 23:00 and 04:00 IST for rider safety. Only verified NPCI UPI (orderking@ybl) and prepaid payments are permitted.",
          code: "LATE_NIGHT_COD_LOCKOUT",
        }, 403);
      }
    }
    if (input.totalPaise < 0 || input.foodPaise < 0 || input.lines.some((line) => line.qty <= 0 || line.unitPaise < 0)) return json({ error: "Invalid monetary or quantity values", code: "INVALID_AMOUNT" }, 400);
    const sql = await getSql();
    const duplicate = await sql<{ response_json: string }>`select response_json from idempotency_keys where key=${idempotencyKey} and org_id=${ws.ctx.orgId} limit 1`;
    if (duplicate[0]) return json({ data: JSON.parse(duplicate[0].response_json) });
    const restaurant = await sql<{ id: string; city_id: string | null; zone_id: string | null; status: string; commission_bps: number | null; data_label?: string | null; data_mode?: string | null }>`
      select id, city_id, zone_id, status, commission_bps, data_label, data_mode
      from restaurants
      where id=${input.restaurantId} and org_id=${ws.ctx.orgId}
      limit 1
    `;
    if (!restaurant[0]) return json({ error: "Restaurant not found", code: "RESTAURANT_NOT_FOUND" }, 404);
    if (
      ws.dataMode === "PRODUCTION" &&
      (String(restaurant[0].data_label || "").toUpperCase() === "SIMULATED" ||
        String(restaurant[0].data_mode || "").toUpperCase() === "SIMULATED")
    ) {
      return json({ error: "Simulated test kitchens cannot accept live orders", code: "SIMULATED_RESTAURANT_BLOCKED" }, 409);
    }
    const directZoneMatch = restaurant[0].city_id === input.cityId && restaurant[0].zone_id === input.zoneId;
    let outletZoneMatch = false;
    let resolvedOutletId: string | null = null;
    try {
      const outlets = await sql<{ id: string; zone_id: string }>`
        select id, zone_id from restaurant_outlets
        where restaurant_id=${input.restaurantId} and active = true
        order by (case when zone_id = ${input.zoneId} then 0 else 1 end) asc
        limit 5
      `;
      const matchedOutlet = outlets.find((o) => o.zone_id === input.zoneId);
      if (matchedOutlet) {
        resolvedOutletId = matchedOutlet.id;
        const zoneRows = await sql<{ id: string; city_id: string }>`
          select id, city_id from service_zones where id=${input.zoneId} and active = true
          union all
          select id, city_id from zones where id=${input.zoneId}
          limit 1
        `;
        if (zoneRows[0] && zoneRows[0].city_id === input.cityId) {
          outletZoneMatch = true;
        }
      } else if (outlets[0]) {
        resolvedOutletId = outlets[0].id;
      }
    } catch {}
    if (!directZoneMatch && !outletZoneMatch) return json({ error: "Restaurant serviceability mismatch", code: "SERVICEABILITY_MISMATCH" }, 409);
    if (!["ACTIVE", "OPEN"].includes(restaurant[0].status)) return json({ error: "Restaurant is not accepting orders", code: "RESTAURANT_UNAVAILABLE" }, 409);
    const menu = await sql<{ id: string; name: string; price_paise: number; available: number }>`select id,name,price_paise,available from menu_items where org_id=${ws.ctx.orgId} and restaurant_id=${input.restaurantId}`;
    const menuById = new Map(menu.map((item) => [item.id, item]));
    for (const line of input.lines) { const item = menuById.get(line.itemId); if (!item || !item.available) return json({ error: `Menu item unavailable: ${line.itemId}`, code: "MENU_ITEM_UNAVAILABLE" }, 409); if (item.price_paise !== line.unitPaise) return json({ error: `Menu price changed for ${item.name}; refresh the menu and retry`, code: "MENU_PRICE_CHANGED" }, 409); }
    const customerRows = await sql<{ id: string }>`select id from customers where org_id=${ws.ctx.orgId} and display_ref=${input.customerRef} limit 1`;
    let customerId = customerRows[0]?.id;
    if (!customerId) { customerId = nid("cus"); await sql`insert into customers (id,org_id,city_id,display_ref,phone_masked,status,data_mode) values (${customerId},${ws.ctx.orgId},${input.cityId},${input.customerRef},'MASKED','ACTIVE',${ws.dataMode})`; }
    const orderId = nid("ord");
    const publicCode = `OK-${randomInt(100000, 1000000)}`;
    const deliveryOtp = String(randomInt(1000, 10000));
      if (input.paymentMethod === "KING_PAY") {
        const { kingpayLedgerEngine } = await import("@/lib/orderking/finance/kingpay-ledger-engine");
        let entryStatus = "PENDING";
        try {
          await sql.transaction(async (tx) => {
            const entry = await kingpayLedgerEngine.processPayment(
              tx,
              idempotencyKey + ":wallet",
              customerId,
              input.restaurantId,
              input.totalPaise,
              2
            );
            entryStatus = entry.status;
          });
        } catch (e: any) {
          return json({ error: e.message || "Payment failed", code: "PAYMENT_FAILED" }, 402);
        }
        if (entryStatus === "BLOCKED_AML") return json({ error: "Payment blocked by AML policy", code: "AML_BLOCKED" }, 403);
      }
    if (process.env.VERCEL_ENV === "production" && input.paymentMethod === "UPI_SANDBOX") {
      return json({ error: "Sandbox UPI is not available in production.", code: "SANDBOX_PAYMENT_BLOCKED" }, 400);
    }
    const paymentStatus =
      input.paymentMethod === "COD"
        ? "PENDING"
        : input.paymentMethod === "KING_PAY"
          ? "PAID_WALLET"
          : input.paymentMethod === "DIRECT_UPI"
            ? "DIRECT_UPI_SETTLED"
            : input.paymentMethod === "RAZORPAY_ONLINE"
              ? "PAID"
              : "AUTHORIZED_SANDBOX";
    const resolvedCommissionBps =
      restaurant[0].commission_bps != null && Number.isFinite(Number(restaurant[0].commission_bps))
        ? Math.round(Number(restaurant[0].commission_bps))
        : input.foodPaise > 0 && input.commissionPaise > 0
          ? Math.round((input.commissionPaise * 10000) / input.foodPaise)
          : Math.round(Number(ws.settings.commissionBps ?? 1000));
    const restaurantPayablePaise = Math.max(0, input.foodPaise - input.restaurantDiscountPaise - input.commissionPaise);
    const dataLabel = ws.dataMode === "SANDBOX" ? "SIMULATED" : "REAL";
    const addressJsonStr = JSON.stringify(input.address);
    const result = { orderId, publicId: publicCode, deliveryOtp, status: "PENDING", paymentStatus, totalPaise: input.totalPaise, dataMode: ws.dataMode };

    const priceLines: Array<{ code: string; name: string; amountPaise: number; source: string; fundedBy: string; reason: string }> = [
      {
        code: "FOOD",
        name: "Food Total",
        amountPaise: input.foodPaise,
        source: "item",
        fundedBy: "CUSTOMER",
        reason: "Sum of ordered menu item prices.",
      },
    ];
    if (input.restaurantDiscountPaise > 0) {
      priceLines.push({
        code: "RESTAURANT_DISCOUNT",
        name: "Kitchen discount",
        amountPaise: -input.restaurantDiscountPaise,
        source: "promotion",
        fundedBy: "RESTAURANT",
        reason: "Discount funded by the kitchen, not by the platform.",
      });
    }
    if (input.platformDiscountPaise > 0) {
      priceLines.push({
        code: "PLATFORM_DISCOUNT",
        name: "Platform discount",
        amountPaise: -input.platformDiscountPaise,
        source: "promotion",
        fundedBy: "PLATFORM",
        reason: "Discount funded by the platform. The kitchen is not charged for this amount.",
      });
    }
    priceLines.push({
      code: "DELIVERY",
      name: "Delivery Fee",
      amountPaise: input.deliveryFeePaise,
      source: "delivery",
      fundedBy: "CUSTOMER",
      reason: input.deliveryFeePaise === 0 ? "Delivery fee waived." : "Base distance slab fee for this zone.",
    });
    if (input.serviceFeePaise > 0) {
      priceLines.push({
        code: "PLATFORM_FEE",
        name: "Platform Fee",
        amountPaise: input.serviceFeePaise,
        source: "platform",
        fundedBy: "CUSTOMER",
        reason: "Flat platform operations and service fee.",
      });
    }
    if (input.taxPaise > 0) {
      priceLines.push({
        code: "TAX",
        name: "Govt Taxes (GST)",
        amountPaise: input.taxPaise,
        source: "tax",
        fundedBy: "CUSTOMER",
        reason: "Statutory GST charges under Section 9(5) CGST Act.",
      });
    }
    priceLines.push({
      code: "TOTAL",
      name: "To pay",
      amountPaise: input.totalPaise,
      source: "item",
      fundedBy: "CUSTOMER",
      reason: "Customer payable. Every other line is included in this total.",
    });

    const { processLoyaltyForOrder } = await import("@/lib/orderking/loyalty-engine");
    await sql.transaction(async (tx) => {
      await tx`
        insert into orders (
          id, public_id, order_number, org_id, city_id, zone_id, restaurant_id, outlet_id,
          customer_id, user_id, customer_ref, customer_area,
          status, state, payment_status, payment_method, is_cod,
          food_paise, food_subtotal_paise, food_value_paise,
          restaurant_discount_paise, platform_discount_paise, platform_funded_discount_paise,
          delivery_fee_paise, service_fee_paise, platform_fee_paise,
          tax_paise, total_paise, customer_total_paise,
          commission_bps, commission_paise, restaurant_payable_paise,
          idempotency_key, promised_at, placed_at, updated_at,
          data_mode, data_label, address_snapshot, delivery_address_json,
          delivery_lat, delivery_lng, delivery_otp, notes, special_instructions
        ) values (
          ${orderId}, ${publicCode}, ${publicCode}, ${ws.ctx.orgId}, ${input.cityId}, ${input.zoneId}, ${input.restaurantId}, ${resolvedOutletId},
          ${customerId}, ${input.customerRef}, ${input.customerRef}, ${input.address.area},
          'PENDING', 'PLACED', ${paymentStatus}, ${input.paymentMethod}, ${input.paymentMethod === "COD"},
          ${input.foodPaise}, ${input.foodPaise}, ${input.foodPaise},
          ${input.restaurantDiscountPaise}, ${input.platformDiscountPaise}, ${input.platformDiscountPaise},
          ${input.deliveryFeePaise}, ${input.serviceFeePaise}, ${input.serviceFeePaise},
          ${input.taxPaise}, ${input.totalPaise}, ${input.totalPaise},
          ${resolvedCommissionBps}, ${input.commissionPaise}, ${restaurantPayablePaise},
          ${idempotencyKey}, now()+interval '45 minutes', now(), now(),
          ${ws.dataMode}, ${dataLabel}, ${addressJsonStr}, ${addressJsonStr},
          ${input.address.lat ?? null}, ${input.address.lng ?? null}, ${deliveryOtp}, ${input.notes ?? null}, ${input.notes ?? null}
        )
      `;
      for (const line of input.lines) {
        const lineTotal = line.qty * line.unitPaise;
        await tx`
          insert into order_items (
            id, org_id, order_id, restaurant_id, menu_item_id, item_id,
            name, name_snapshot, item_name, qty, quantity, unit_paise, unit_price_paise, line_total_paise, addons_snapshot
          ) values (
            ${nid("oit")}, ${ws.ctx.orgId}, ${orderId}, ${input.restaurantId}, ${line.itemId}, ${line.itemId},
            ${line.name}, ${line.name}, ${line.name}, ${line.qty}, ${line.qty}, ${line.unitPaise}, ${line.unitPaise}, ${lineTotal}, '[]'
          )
        `;
      }
      for (let i = 0; i < priceLines.length; i++) {
        const pLine = priceLines[i]!;
        await tx`
          insert into order_price_lines (
            id, order_id, code, name, amount_paise, source, funded_by, reason, sort_order
          ) values (
            ${nid("opl")}, ${orderId}, ${pLine.code}, ${pLine.name}, ${pLine.amountPaise}, ${pLine.source}, ${pLine.fundedBy}, ${pLine.reason}, ${i}
          )
        `;
      }
      await tx`
        insert into order_events (
          id, org_id, order_id, restaurant_id, actor_employee_id, actor_user_id, actor_role, actor,
          from_status, to_status, previous_state, new_state, action, note, created_at, at
        ) values (
          ${nid("ev")}, ${ws.ctx.orgId}, ${orderId}, ${input.restaurantId}, ${ws.ctx.employeeId}, ${input.customerRef}, 'customer', 'customer',
          null, 'PENDING', null, 'PLACED', 'customer.order_created', ${JSON.stringify({ customerRef: input.customerRef, address: input.address, notes: input.notes ?? null })}, now(), now()
        )
      `;

      // Gamified Loyalty: Hook into checkout flow autonomously
      await processLoyaltyForOrder(tx, ws.ctx.orgId, customerId, orderId, input.totalPaise);

      await tx`insert into idempotency_keys (key,org_id,employee_id,action,response_json) values (${idempotencyKey},${ws.ctx.orgId},${ws.ctx.employeeId},'order.customer_create',${JSON.stringify(result)}) on conflict (key) do nothing`;
    });

    await appendAudit({ orgId: ws.ctx.orgId, employeeId: ws.ctx.employeeId, userId: ws.ctx.userId, roleKey: ws.ctx.actingRoleKey, action: "order.customer_created", targetType: "order", targetId: orderId, next: { status: "PENDING", publicId: publicCode, customerId, restaurantId: input.restaurantId, commissionBps: resolvedCommissionBps, dataMode: ws.dataMode }, reason: "Customer application order" });
    return json({ data: result });
  } catch (err) { 
    const message = err instanceof Error ? err.message : "Unexpected error"; 
    
    // Enterprise DLQ Integration
    if (request.method === "POST") {
      try {
        const body = (await request.clone().json().catch(() => ({}))) as any;
        const { enqueueToDlq } = await import("@/lib/orderking/server/dlq.server");
        
        let orgId = "system"; 
        try {
          const ws = await ensureWorkspace(serviceUserId(request));
          orgId = ws.ctx.orgId;
        } catch (_) {}

        await enqueueToDlq(orgId, "ORDER_TRANSITION", body, message);
      } catch (dlqErr) {
        console.error("Failed to enqueue DLQ:", dlqErr);
      }
    }
    
    return json({ error: message, code: message === "Unauthorized" ? "UNAUTHORIZED" : "BAD_REQUEST" }, message === "Unauthorized" ? 401 : 400); 
  }
}

export async function handleCustomerOrderCancelHttp(request: Request, orderId: string): Promise<Response> {
  try {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    const idempotencyKey = request.headers.get("Idempotency-Key")?.trim();
    if (!idempotencyKey || idempotencyKey.length < 8) return json({ error: "Idempotency-Key is required", code: "IDEMPOTENCY_REQUIRED" }, 400);
    const { ws } = await authorizeService(request);
    requirePermission(ws.ctx, "cancel_orders", { orgId: ws.ctx.orgId, cityId: ws.ctx.cityId });
    
    const cancelSchema = z.object({
      customerRef: z.string().min(1, "customerRef is required"),
      reason: z.string().optional()
    });

    let body;
    try {
      body = cancelSchema.parse(await request.json().catch(() => ({})));
    } catch (e: any) {
      return json({ error: "Invalid request payload", details: e.errors, code: "INVALID_REQUEST" }, 400);
    }
    const sql = await getSql();
    const duplicate = await sql<{ response_json: string }>`select response_json from idempotency_keys where key=${idempotencyKey} and org_id=${ws.ctx.orgId} limit 1`;
    if (duplicate[0]) return json({ data: JSON.parse(duplicate[0].response_json) });
    const rows = await sql<{ id: string; status: string; customer_ref: string }>`
      select o.id,
             upper(coalesce(o.status, o.state, 'PLACED')) as status,
             coalesce(c.display_ref, o.customer_ref, o.user_id) as customer_ref
      from orders o
      left join customers c on c.id=o.customer_id
      where o.id=${orderId}
        and o.org_id=${ws.ctx.orgId}
        ${ws.ctx.cityId ? sql`and o.city_id=${ws.ctx.cityId}` : sql``}
      limit 1
    `;
    const order = rows[0];
    if (!order) return json({ error: "Order not found", code: "ORDER_NOT_FOUND" }, 404);
    if (order.customer_ref !== body.customerRef) return json({ error: "Order does not belong to customer", code: "FORBIDDEN" }, 403);
    if (!["PENDING", "PLACED", "CONFIRMED"].includes(order.status)) return json({ error: "Order can no longer be cancelled", code: "CANCELLATION_NOT_ALLOWED", status: order.status }, 409);
    await sql`
      update orders
      set status='CANCELLED',
          state='CANCELLED',
          cancelled_at=now(),
          cancel_reason=${body.reason ?? "Customer cancellation"},
          updated_at=now()
      where id=${order.id}
        and org_id=${ws.ctx.orgId}
        and upper(coalesce(status, state, ''))=${order.status}
    `;
    await sql`insert into order_events (id,org_id,order_id,actor_employee_id,from_status,to_status,previous_state,new_state,action,note) values (${nid("ev")},${ws.ctx.orgId},${order.id},${ws.ctx.employeeId},${order.status},'CANCELLED',${order.status},'CANCELLED','customer.order_cancelled',${JSON.stringify({ customerRef: body.customerRef, reason: body.reason ?? null })})`;
    await appendAudit({ orgId: ws.ctx.orgId, employeeId: ws.ctx.employeeId, userId: ws.ctx.userId, roleKey: ws.ctx.actingRoleKey, action: "order.customer_cancelled", targetType: "order", targetId: order.id, next: { status: "CANCELLED" }, reason: body.reason ?? "Customer cancellation" });
    const result = { orderId: order.id, status: "CANCELLED", authoritative: "HDmaster" as const };
    await sql`insert into idempotency_keys (key,org_id,employee_id,action,response_json) values (${idempotencyKey},${ws.ctx.orgId},${ws.ctx.employeeId},'order.customer_cancel',${JSON.stringify(result)}) on conflict (key) do nothing`;
    return json({ data: result });
  } catch (err) { 
    const message = err instanceof Error ? err.message : "Unexpected error"; 
    
    // Enterprise DLQ Integration
    if (request.method === "POST") {
      try {
        const body = (await request.clone().json().catch(() => ({}))) as any;
        const { enqueueToDlq } = await import("@/lib/orderking/server/dlq.server");
        
        let orgId = "system"; 
        try {
          const ws = await ensureWorkspace(serviceUserId(request));
          orgId = ws.ctx.orgId;
        } catch (_) {}

        await enqueueToDlq(orgId, "ORDER_TRANSITION", body, message);
      } catch (dlqErr) {
        console.error("Failed to enqueue DLQ:", dlqErr);
      }
    }
    
    return failCustomerHttp(err); 
  }
}
export async function handleCustomerOrderListHttp(request: Request): Promise<Response> {
  try {
    if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
    const { ws } = await authorizeService(request);
    requirePermission(ws.ctx, "modify_orders", { orgId: ws.ctx.orgId, cityId: ws.ctx.cityId });
    const url = new URL(request.url);
    const customerRef = url.searchParams.get("customerRef")?.trim();
    if (!customerRef) return json({ error: "customerRef is required" }, 400);
    const sql = await getSql();

    const rows = await sql<{
      id: string, public_id: string | null, status: string, total_paise: number, placed_at: string, data_mode: string,
      restaurant_name: string, restaurant_slug: string, preview: string | null
    }>`
      select o.id,
             coalesce(o.public_id, o.order_number) as public_id,
             coalesce(o.status, o.state) as status,
             coalesce(o.total_paise, o.customer_total_paise, 0) as total_paise,
             o.placed_at::text,
             o.data_mode,
             coalesce(r.display_name, r.name) as restaurant_name,
             r.slug as restaurant_slug,
             (select string_agg(item_label, ', ') from (select coalesce(nullif(item_name, ''), nullif(name_snapshot, ''), name) as item_label from order_items where order_id=o.id limit 3) s) as preview
      from orders o
      left join customers c on c.id=o.customer_id
      join restaurants r on r.id=o.restaurant_id
      where o.org_id=${ws.ctx.orgId}
        and (c.display_ref=${customerRef} or o.customer_ref=${customerRef} or o.user_id=${customerRef})
      order by o.placed_at desc
      limit 50
    `;

    const orders = rows.map((r) => ({
      id: r.id, publicId: r.public_id, status: r.status, totalPaise: r.total_paise, placedAt: r.placed_at, dataMode: r.data_mode,
      restaurantName: r.restaurant_name, restaurantSlug: r.restaurant_slug, itemPreview: r.preview ?? ""
    }));
    return json({ data: { orders } });
  } catch (err) { return failCustomerHttp(err); }
}

export async function handleCustomerOrderDetailHttp(request: Request, orderId: string): Promise<Response> {
  try {
    if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
    const { ws } = await authorizeService(request);
    requirePermission(ws.ctx, "modify_orders", { orgId: ws.ctx.orgId, cityId: ws.ctx.cityId });
    const url = new URL(request.url);
    const customerRef = url.searchParams.get("customerRef")?.trim();
    if (!customerRef) return json({ error: "customerRef is required" }, 400);
    const sql = await getSql();

    const rows = await sql<{
      id: string, status: string, total_paise: number, placed_at: string, data_mode: string,
      restaurant_id: string, payment_method: string, payment_status: string, delivery_otp: string | null,
      delivery_address_json: string | null, notes: string | null,
      restaurant_name: string, restaurant_slug: string, customer_ref: string | null
    }>`
      select o.id,
             coalesce(o.status, o.state) as status,
             coalesce(o.total_paise, o.customer_total_paise, 0) as total_paise,
             o.placed_at::text,
             o.data_mode,
             o.restaurant_id,
             o.payment_method,
             o.payment_status,
             o.delivery_otp,
             o.delivery_address_json,
             o.notes,
             coalesce(r.display_name, r.name) as restaurant_name,
             r.slug as restaurant_slug,
             coalesce(c.display_ref, o.customer_ref, o.user_id) as customer_ref
      from orders o
      join restaurants r on r.id=o.restaurant_id
      left join customers c on c.id=o.customer_id
      where o.id=${orderId} and o.org_id=${ws.ctx.orgId}
      limit 1
    `;

    const order = rows[0];
    if (!order) return json({ error: "Order not found" }, 404);
    if (order.customer_ref !== customerRef) return json({ error: "Order does not belong to customer" }, 403);

    const items = await sql<{ menu_item_id: string | null; item_id: string | null; name: string | null; name_snapshot: string | null; item_name: string | null; qty: number | null; quantity: number | null; unit_paise: number | null; unit_price_paise: number | null }>`
      select menu_item_id, item_id, name, name_snapshot, item_name, qty, quantity, unit_paise, unit_price_paise
      from order_items where order_id=${orderId}
    `;
    const events = await sql<{ to_status: string | null; new_state: string | null; created_at: string; note: string | null; reason: string | null }>`
      select to_status, new_state, coalesce(created_at, at, now())::text as created_at, note, reason
      from order_events where order_id=${orderId} order by coalesce(created_at, at)
    `;
    let parsedAddress: unknown = order.delivery_address_json;
    try {
      if (typeof order.delivery_address_json === "string") parsedAddress = JSON.parse(order.delivery_address_json);
    } catch {}

    return json({ data: { order: {
      id: order.id, status: order.status, totalPaise: order.total_paise, placedAt: order.placed_at, dataMode: order.data_mode,
      restaurantId: order.restaurant_id, restaurantName: order.restaurant_name, restaurantSlug: order.restaurant_slug,
      paymentMethod: order.payment_method, paymentStatus: order.payment_status, deliveryOtp: order.delivery_otp,
      addressSnapshot: parsedAddress, notes: order.notes,
      items: items.map(i => {
        const q = Number(i.qty || i.quantity || 1);
        const u = Number(i.unit_paise || i.unit_price_paise || 0);
        return { itemId: i.menu_item_id || i.item_id || "", name: i.name_snapshot || i.item_name || i.name || "Item", quantity: q, lineTotalPaise: q * u };
      }),
      events: events.map(e => ({ toStatus: e.to_status || e.new_state || "", createdAt: e.created_at, note: e.note || e.reason }))
    }}});
  } catch (err) { return failCustomerHttp(err); }
}

