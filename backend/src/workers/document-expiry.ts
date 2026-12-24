import { sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { LIMITS } from '../config/limits.ts';
import { dbOf } from '../db/client.ts';
import { withTransaction } from '../shared/transaction.ts';

/**
 * Daily: approved documents whose expiry date has passed (India date) become EXPIRED, which blocks going
 * online (plan §4.2 #15). Bounded batches with SKIP LOCKED, so it never waits on an admin review and never
 * loops without end (loop rules B1, B7). Each change is audited with actor = system (NULL).
 */
export async function expireDocuments(pool: Pool): Promise<number> {
  const { batchSize, maxBatches } = LIMITS.documentExpiry;
  let total = 0;
  for (let batch = 0; batch < maxBatches; batch++) {
    const expired = await withTransaction(pool, async (client) => {
      const { rows } = await dbOf(client).execute<{ id: string }>(sql`
        WITH due AS (
          SELECT id FROM driver_documents
          WHERE verification_status = 'APPROVED'
            AND expiry_date < (NOW() AT TIME ZONE 'Asia/Kolkata')::date
          ORDER BY id
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED
        ), changed AS (
          UPDATE driver_documents d SET verification_status = 'EXPIRED'
          FROM due WHERE d.id = due.id
          RETURNING d.id
        ), audited AS (
          INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, before, after)
          SELECT NULL, 'DOCUMENT_EXPIRED', 'driver_document', id,
                 '{"verificationStatus":"APPROVED"}'::jsonb, '{"verificationStatus":"EXPIRED"}'::jsonb
          FROM changed
        )
        SELECT id FROM changed`);
      return rows.length;
    });
    total += expired;
    if (expired < batchSize) break;
  }
  return total;
}
