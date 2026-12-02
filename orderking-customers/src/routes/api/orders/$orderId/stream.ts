
import { createFileRoute } from "@tanstack/react-router";
import { getSql } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/verify.server";

export const Route = createFileRoute("/api/orders/$orderId/stream")({
  server: {
    handlers: {
      GET: async ({ request, params }: any) => {
        const user = await getSessionUser();
        if (!user?.id) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }

        const { orderId } = params;
        const sql = await getSql();

        const encoder = new TextEncoder();
        let interval: NodeJS.Timeout | null = null;
        let progressStep = 0;

        const stream = new ReadableStream({
          async start(controller) {
            // Helper to push SSE data formatted event
            const pushEvent = (data: Record<string, unknown>) => {
              try {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
              } catch {
                // Controller may already be closed if client disconnected
              }
            };

            // Initial query
            try {
              const terminalStatuses = [
                "DELIVERED",
                "CANCELLED",
                "CANCELLED_BY_CUSTOMER",
                "REJECTED",
                "REFUNDED",
                "FAILED_PAYMENT",
              ];
              const rows = await sql<{
                id: string;
                user_id: string | null;
                customer_ref: string | null;
                status: string;
                placed_at: string;
                outlet_id: string | null;
                rider_lat: string | number | null;
                rider_lng: string | number | null;
              }>`
                select o.id, o.user_id, c.display_ref as customer_ref,
                       coalesce(o.status, o.state) as status,
                       o.placed_at::text as placed_at, o.outlet_id,
                       o.rider_lat, o.rider_lng
                from orders o
                left join customers c on c.id = o.customer_id
                where o.id = ${orderId}
                limit 1
              `;
              const order = rows[0];
              const isOwner = Boolean(order && (order.user_id === user.id || order.customer_ref === user.id));

              if (!order || !isOwner) {
                pushEvent({
                  orderId,
                  status: "NOT_FOUND",
                  timestamp: new Date().toISOString(),
                });
                controller.close();
                return;
              }

              // Send initial status
              pushEvent({
                orderId: order.id,
                status: order.status,
                riderLat: order.rider_lat != null ? Number(order.rider_lat) : undefined,
                riderLng: order.rider_lng != null ? Number(order.rider_lng) : undefined,
                eta: terminalStatuses.includes(order.status) ? 0 : 25,
                timestamp: new Date().toISOString(),
              });

              // If order is already completed, close immediately
              if (terminalStatuses.includes(order.status)) {
                controller.close();
                return;
              }

              // Periodic polling & GPS telemetry push (every 3 seconds)
              interval = setInterval(async () => {
                try {
                  const checkRows = await sql<{
                    id: string;
                    status: string;
                    rider_lat: string | number | null;
                    rider_lng: string | number | null;
                  }>`select id, coalesce(status, state) as status, rider_lat, rider_lng from orders where id = ${orderId}`;
                  const current = checkRows[0];

                  if (!current) {
                    if (interval) clearInterval(interval);
                    controller.close();
                    return;
                  }

                  progressStep += 1;
                  const isDelivering = ["RIDER_ASSIGNED", "PICKED_UP", "ON_THE_WAY"].includes(current.status);
                  const eta = terminalStatuses.includes(current.status)
                    ? 0
                    : isDelivering
                      ? Math.max(2, 20 - progressStep)
                      : 25;

                  // Heartbeat event with ETA and status
                  pushEvent({
                    orderId: current.id,
                    status: current.status,
                    riderLat: current.rider_lat != null ? Number(current.rider_lat) : undefined,
                    riderLng: current.rider_lng != null ? Number(current.rider_lng) : undefined,
                    eta,
                    step: progressStep,
                    timestamp: new Date().toISOString(),
                  });

                  if (terminalStatuses.includes(current.status)) {
                    if (interval) clearInterval(interval);
                    controller.close();
                  }
                } catch {
                  if (interval) clearInterval(interval);
                  try {
                    controller.close();
                  } catch {
                    // Ignore
                  }
                }
              }, 3000);
            } catch (err) {
              pushEvent({ error: err instanceof Error ? err.message : "Internal error" });
              controller.close();
            }
          },
          cancel() {
            if (interval) {
              clearInterval(interval);
              interval = null;
            }
          },
        });

        // Abort cleanup
        request.signal.addEventListener("abort", () => {
          if (interval) {
            clearInterval(interval);
            interval = null;
          }
        });

        return new Response(stream, {
          headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
          },
        });
      },
    },
  },
});

