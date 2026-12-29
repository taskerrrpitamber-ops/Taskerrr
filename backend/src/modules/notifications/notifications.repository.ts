import { sql } from 'drizzle-orm';
import type { AppNotification, NotificationApp, NotificationType } from '@taskerrr/shared-types';
import type { Db } from '../../db/client.ts';
import type { KeysetPosition } from '../../shared/cursor.ts';

type NotificationRow = {
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  ride_id: string | null;
  is_read: boolean;
  created_at: Date;
  created_at_us: string;
};

const COLUMNS = sql`id, type, title, message, ride_id, is_read, created_at,
  (EXTRACT(EPOCH FROM created_at) * 1000000)::bigint AS created_at_us`;

const toNotification = (r: NotificationRow): AppNotification => ({
  id: r.id,
  type: r.type,
  title: r.title,
  message: r.message,
  rideId: r.ride_id,
  isRead: r.is_read,
  createdAt: new Date(r.created_at).toISOString(),
});

export interface NewNotification {
  userId: string;
  app: NotificationApp;
  type: NotificationType;
  title: string;
  message: string;
  rideId: string | null;
  dedupeKey: string;
}

/** Returns null when this event was already recorded (the repeat must not push again, loop rules B5). */
export async function insertNotification(
  db: Db,
  n: NewNotification,
): Promise<AppNotification | null> {
  const { rows } = await db.execute<NotificationRow>(sql`
    INSERT INTO notifications (user_id, app, type, title, message, ride_id, dedupe_key)
    VALUES (${n.userId}, ${n.app}, ${n.type}, ${n.title}, ${n.message}, ${n.rideId}, ${n.dedupeKey})
    ON CONFLICT ON CONSTRAINT notifications_one_per_event DO NOTHING
    RETURNING ${COLUMNS}`);
  return rows[0] ? toNotification(rows[0]) : null;
}

/** Newest first, keyset paged on (created_at, id); fetches one extra row to know if there is a next page. */
export async function listNotifications(
  db: Db,
  userId: string,
  app: NotificationApp,
  opts: { before: KeysetPosition | null; limit: number },
): Promise<{ items: AppNotification[]; next: KeysetPosition | null }> {
  const before = opts.before
    ? sql`AND (created_at, id) < (TIMESTAMPTZ 'epoch' + ${opts.before.micros}::bigint * INTERVAL '1 microsecond', ${opts.before.id}::uuid)`
    : sql``;
  const { rows } = await db.execute<NotificationRow>(sql`
    SELECT ${COLUMNS} FROM notifications
    WHERE user_id = ${userId} AND app = ${app} ${before}
    ORDER BY created_at DESC, id DESC
    LIMIT ${opts.limit + 1}`);
  const page = rows.slice(0, opts.limit);
  const last = page.at(-1);
  return {
    items: page.map(toNotification),
    next:
      rows.length > opts.limit && last ? { micros: String(last.created_at_us), id: last.id } : null,
  };
}

export async function unreadCount(db: Db, userId: string, app: NotificationApp): Promise<number> {
  const { rows } = await db.execute<{ count: number }>(sql`
    SELECT COUNT(*)::int AS count FROM notifications WHERE user_id = ${userId} AND app = ${app} AND NOT is_read`);
  return rows[0]?.count ?? 0;
}

/** Marks the caller's own notifications read; ids that aren't theirs are simply not matched (R-41). */
export async function markRead(
  db: Db,
  userId: string,
  app: NotificationApp,
  ids: string[] | undefined,
): Promise<number> {
  const only = ids
    ? sql`AND id IN (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`
    : sql``;
  const { rows } = await db.execute<{ id: string }>(sql`
    UPDATE notifications SET is_read = true, read_at = NOW()
    WHERE user_id = ${userId} AND app = ${app} AND NOT is_read ${only}
    RETURNING id`);
  return rows.length;
}
