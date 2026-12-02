import type { DispatchPort, ReadyOrderEvent, EligibleRider } from "./dispatch.ts";

// In a real implementation, this would connect to Postgres
import { sql } from "../database/db.ts";

export class LiveDispatchAdapter implements DispatchPort {
  async enqueueReady(event: ReadyOrderEvent): Promise<{ jobId: string }> {
    const res = await sql`
      INSERT INTO rider_dispatch_queue (
        order_id,
        pickup_lat, pickup_lng,
        pickup_address,
        status,
        queued_at
      ) VALUES (
        ${event.orderId},
        ${event.pickupLocation.lat}, ${event.pickupLocation.lng},
        '',
        'queued',
        NOW()
      )
      ON CONFLICT (order_id) DO UPDATE SET status = 'queued', queued_at = NOW()
      RETURNING order_id AS id
    `;
    return { jobId: res[0].id };
  }

  async findEligibleRiders(jobId: string): Promise<EligibleRider[]> {
    const jobRes = await sql`SELECT * FROM rider_dispatch_queue WHERE order_id = ${jobId}`;
    if (!jobRes.length) return [];

    const job = jobRes[0];

    try {
      const nearestRiders = await sql`
        SELECT rider_id, user_id, distance_meters, lat, lng, status, kyc_status
        FROM match_nearest_riders(${job.pickup_lat}, ${job.pickup_lng}, 5000, 10)
      `;
      if (nearestRiders.length > 0) {
        return nearestRiders.map((r: any) => ({
          riderId: r.rider_id,
          userId: r.user_id,
          status: r.status,
          kycStatus: r.kyc_status,
          preferredZones: [],
          lastPoint: { lat: Number(r.lat), lng: Number(r.lng) }
        }));
      }
    } catch (e) {
      console.warn("[LiveDispatchAdapter] match_nearest_riders query fallback:", e);
    }

    const riders = await sql`
      SELECT r.id AS rider_id, r.user_id, r.status, r.kyc_status, r.lat, r.lng
      FROM riders r
      WHERE upper(coalesce(r.status, '')) = 'ONLINE'
        AND upper(coalesce(r.kyc_status, '')) IN ('VERIFIED', 'APPROVED')
        AND r.lat IS NOT NULL
        AND r.lng IS NOT NULL
      ORDER BY ((r.lat - ${job.pickup_lat}) * (r.lat - ${job.pickup_lat}) + (r.lng - ${job.pickup_lng}) * (r.lng - ${job.pickup_lng})) ASC
      LIMIT 10
    `;

    return riders.map((r: any) => ({
      riderId: r.rider_id,
      userId: r.user_id,
      status: r.status,
      kycStatus: r.kyc_status,
      preferredZones: [],
      lastPoint: { lat: Number(r.lat), lng: Number(r.lng) }
    }));
  }

  async offerToRider(jobId: string, riderId: string, timeoutSeconds: number): Promise<any> {
    const assignId = `da_${jobId}_${riderId}`;
    const res = await sql`
      INSERT INTO dispatch_assignments (
        id, org_id, order_id, rider_id, status, offered_at
      ) VALUES (
        ${assignId}, 'org_orderking', ${jobId}, ${riderId}, 'OFFERED', NOW()
      )
      RETURNING id, order_id, rider_id, status
    `;
    return {
      offerId: res[0].id,
      jobId: res[0].order_id,
      riderId: res[0].rider_id,
      status: res[0].status,
      expiresAt: new Date(Date.now() + timeoutSeconds * 1000).toISOString(),
    };
  }

  async exclusiveAccept(offerId: string, riderId: string): Promise<boolean> {
    const res = await sql`
      UPDATE dispatch_assignments
      SET status = 'ACCEPTED', responded_at = NOW()
      WHERE id = ${offerId}
        AND rider_id = ${riderId}
        AND upper(coalesce(status, '')) = 'OFFERED'
      RETURNING id, order_id
    `;

    if (res.length > 0) {
      await sql`
        UPDATE rider_dispatch_queue
        SET status = 'assigned'
        WHERE order_id = ${res[0].order_id}
      `;
      return true;
    }
    return false;
  }
}
