import { getSql } from "@/lib/db";
import { nid } from "./workspace.server";

export type DlqSystem = "RIDER_DISPATCH" | "PAYMENT_WEBHOOK" | "ORDER_TRANSITION";

export async function enqueueToDlq(
  orgId: string,
  targetSystem: DlqSystem,
  payload: Record<string, unknown>,
  errorMessage: string
) {
  const sql = await getSql();
  const id = nid("dlq");
  
  await sql.query(
    `INSERT INTO dead_letter_queue (id, org_id, target_system, payload_json, error_message)
     VALUES ($1, $2, $3, $4, $5)`,
    [id, orgId, targetSystem, JSON.stringify(payload), errorMessage]
  );
  
  return id;
}

export async function processDlqBatch() {
  const sql = await getSql();
  
  // Find pending or retried items that are due
  const pending = await sql.query<{
    id: string;
    org_id: string;
    target_system: DlqSystem;
    payload_json: string;
    retry_count: number;
  }>(
    `SELECT id, org_id, target_system, payload_json, retry_count
     FROM dead_letter_queue
     WHERE status IN ('PENDING', 'RETRIED') 
       AND next_retry_at <= now()
     ORDER BY next_retry_at ASC
     LIMIT 50`
  );
  
  if (pending.length === 0) return { processed: 0, escalated: 0, retried: 0 };

  const deadIds: string[] = [];
  const retryIds: string[] = [];
  const retryCounts: number[] = [];
  const retryReasons: string[] = [];
  const retryMinutes: number[] = [];

  for (const item of pending) {
    const nextRetryCount = Number(item.retry_count || 0) + 1;
    const reason = `DLQ handler requires manual replay for ${item.target_system}`;
    console.warn(`[DLQ] Escalating ${item.target_system} (${item.id}) for org ${item.org_id}, attempt ${nextRetryCount}`);
    if (nextRetryCount >= 5) {
      deadIds.push(item.id);
    } else {
      retryIds.push(item.id);
      retryCounts.push(nextRetryCount);
      retryReasons.push(reason);
      retryMinutes.push(Math.pow(2, nextRetryCount));
    }
  }

  if (deadIds.length > 0) {
    await sql.query(
      `UPDATE dead_letter_queue
       SET status = 'DEAD', retry_count = retry_count + 1,
           error_message = 'Max retries (5) exceeded; requires operator intervention',
           updated_at = now()
       WHERE id = ANY($1::text[])`,
      [deadIds]
    );
  }

  if (retryIds.length > 0) {
    await sql.query(
      `UPDATE dead_letter_queue AS dlq
       SET status = 'RETRIED',
           retry_count = v.retry_count,
           error_message = v.error_message,
           next_retry_at = now() + make_interval(mins => v.backoff_mins),
           updated_at = now()
       FROM UNNEST($1::text[], $2::int[], $3::text[], $4::int[]) AS v(id, retry_count, error_message, backoff_mins)
       WHERE dlq.id = v.id`,
      [retryIds, retryCounts, retryReasons, retryMinutes]
    );
  }

  return { processed: pending.length, escalated: deadIds.length, retried: retryIds.length };
}
