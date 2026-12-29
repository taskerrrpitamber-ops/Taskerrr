import { sql } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';

export type ChatRow = {
  id: string;
  ride_id: string;
  driver_id: string;
  sender_id: string;
  sender_role: 'CUSTOMER' | 'DRIVER';
  body: string | null;
  image_storage_key: string | null;
  created_at: Date;
  removed_reason: string | null;
};

const SELECT_MESSAGES = sql`
  SELECT m.id, m.ride_id, m.driver_id, m.sender_id, m.sender_role, m.body, m.image_storage_key, m.created_at,
         x.reason AS removed_reason
  FROM chat_messages m LEFT JOIN chat_message_removals x ON x.message_id = m.id`;

/** One conversation (ride + driver), oldest first; `limit` keeps the read bounded (loop rules B7). */
export async function listConversation(
  db: Db,
  rideId: string,
  driverId: string,
  limit: number,
): Promise<ChatRow[]> {
  const { rows } = await db.execute<ChatRow>(sql`
    ${SELECT_MESSAGES} WHERE m.ride_id = ${rideId} AND m.driver_id = ${driverId}
    ORDER BY m.created_at, m.id LIMIT ${limit}`);
  return rows;
}

/** Every conversation of a ride, for admin disputes. */
export async function listRideMessages(db: Db, rideId: string, limit: number): Promise<ChatRow[]> {
  const { rows } = await db.execute<ChatRow>(sql`
    ${SELECT_MESSAGES} WHERE m.ride_id = ${rideId} ORDER BY m.created_at, m.id LIMIT ${limit}`);
  return rows;
}

export async function countConversation(db: Db, rideId: string, driverId: string): Promise<number> {
  const { rows } = await db.execute<{ n: number }>(sql`
    SELECT COUNT(*)::int AS n FROM chat_messages WHERE ride_id = ${rideId} AND driver_id = ${driverId}`);
  return rows[0]?.n ?? 0;
}

/** Returns null when this photo was already sent (one message per uploaded photo). */
export async function insertMessage(
  db: Db,
  m: {
    rideId: string;
    driverId: string;
    senderId: string;
    senderRole: 'CUSTOMER' | 'DRIVER';
    body: string | null;
    photoKey: string | null;
  },
): Promise<ChatRow | null> {
  const { rows } = await db.execute<ChatRow>(sql`
    INSERT INTO chat_messages (ride_id, driver_id, sender_id, sender_role, body, image_storage_key)
    VALUES (${m.rideId}, ${m.driverId}, ${m.senderId}, ${m.senderRole}, ${m.body}, ${m.photoKey})
    ON CONFLICT (image_storage_key) WHERE image_storage_key IS NOT NULL DO NOTHING
    RETURNING id, ride_id, driver_id, sender_id, sender_role, body, image_storage_key, created_at,
      NULL::varchar AS removed_reason`);
  return rows[0] ?? null;
}

export async function findMessage(db: Db, messageId: string): Promise<ChatRow | undefined> {
  const { rows } = await db.execute<ChatRow>(sql`${SELECT_MESSAGES} WHERE m.id = ${messageId}`);
  return rows[0];
}

/** Returns false when the message was already removed (repeat calls change nothing). */
export async function insertRemoval(
  db: Db,
  messageId: string,
  adminId: string,
  reason: string,
): Promise<boolean> {
  const { rows } = await db.execute<{ message_id: string }>(sql`
    INSERT INTO chat_message_removals (message_id, removed_by, reason)
    VALUES (${messageId}, ${adminId}, ${reason})
    ON CONFLICT (message_id) DO NOTHING
    RETURNING message_id`);
  return rows.length === 1;
}
