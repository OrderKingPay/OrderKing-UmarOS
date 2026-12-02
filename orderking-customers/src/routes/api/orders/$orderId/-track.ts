import { createAPIFileRoute } from "@/lib/createAPIFileRoute";
import { getSql } from '@/lib/db';
import { getSessionUser } from '@/lib/auth/verify.server';

export const APIRoute = createAPIFileRoute('/api/orders/$orderId/track')({
  GET: async ({ params }: any) => {
    try {
      const user = await getSessionUser();
      if (!user?.id) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const orderId = params.orderId;
      const sql = await getSql();

      // Get order and verify ownership (user_id, customer_ref, or customers.display_ref)
      const orders = await sql<{ status: string; rider_id: string | null; user_id: string; customer_ref: string | null; customer_display_ref: string | null }>`
        SELECT coalesce(o.status, o.state) as status, o.rider_id, o.user_id, o.customer_ref, c.display_ref as customer_display_ref
        FROM orders o
        LEFT JOIN customers c ON c.id = o.customer_id
        WHERE o.id = ${orderId}
      `;

      if (orders.length === 0) {
        return new Response(JSON.stringify({ error: 'Order not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const order = orders[0];
      if (order.user_id !== user.id && order.customer_ref !== user.id && order.customer_display_ref !== user.id) {
        return new Response(JSON.stringify({ error: 'Forbidden' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (!order.rider_id) {
        return new Response(
          JSON.stringify({ error: 'No rider assigned yet', status: order.status }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      // Get rider location
      const riders = await sql<{ current_location: unknown }>`
        SELECT current_location
        FROM riders
        WHERE id = ${order.rider_id}
      `;

      if (riders.length === 0) {
        return new Response(JSON.stringify({ error: 'Rider not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const rider = riders[0];

      return new Response(
        JSON.stringify({
          orderStatus: order.status,
          riderId: order.rider_id,
          location: rider.current_location || null,
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    } catch (error) {
      console.error('Order tracking error:', error);
      return new Response(JSON.stringify({ error: 'Internal server error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  },
});
