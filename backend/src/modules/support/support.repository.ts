import { sql } from 'drizzle-orm';
import type {
  AdminSupportTicket,
  SupportTicket,
  TicketMessage,
  TicketStatus,
} from '@taskerrr/shared-types';
import type { Db } from '../../db/client.ts';
import type { KeysetPosition } from '../../shared/cursor.ts';

type TicketRow = {
  id: string;
  user_id: string;
  ride_id: string | null;
  subject: string;
  description: string;
  status: TicketStatus;
  assigned_admin_id: string | null;
  created_at: Date;
  updated_at: Date;
  resolved_at: Date | null;
  created_at_us: string;
};
type MessageRow = {
  id: string;
  from_role: 'USER' | 'SUPPORT';
  body: string;
  created_at: Date;
};

const COLUMNS = sql`id, user_id, ride_id, subject, description, status, assigned_admin_id, created_at, updated_at,
  resolved_at, (EXTRACT(EPOCH FROM created_at) * 1000000)::bigint AS created_at_us`;
const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

const toTicket = (r: TicketRow): SupportTicket => ({
  id: r.id,
  subject: r.subject,
  description: r.description,
  rideId: r.ride_id,
  status: r.status,
  createdAt: new Date(r.created_at).toISOString(),
  updatedAt: new Date(r.updated_at).toISOString(),
  resolvedAt: iso(r.resolved_at),
});
const toAdminTicket = (r: TicketRow): AdminSupportTicket => ({
  ...toTicket(r),
  userId: r.user_id,
  assignedAdminId: r.assigned_admin_id,
});

export async function countOpenTickets(db: Db, userId: string): Promise<number> {
  const { rows } = await db.execute<{ n: number }>(sql`
    SELECT COUNT(*)::int AS n FROM support_tickets WHERE user_id = ${userId} AND status <> 'RESOLVED'`);
  return rows[0]?.n ?? 0;
}

export async function insertTicket(
  db: Db,
  t: { userId: string; rideId: string | null; subject: string; description: string },
): Promise<SupportTicket> {
  const { rows } = await db.execute<TicketRow>(sql`
    INSERT INTO support_tickets (user_id, ride_id, subject, description)
    VALUES (${t.userId}, ${t.rideId}, ${t.subject}, ${t.description})
    RETURNING ${COLUMNS}`);
  return toTicket(rows[0] as TicketRow);
}

/** `lock` row-locks the ticket so replies and status changes on it happen one at a time. */
export async function findTicket(
  db: Db,
  ticketId: string,
  lock = false,
): Promise<AdminSupportTicket | undefined> {
  const { rows } = await db.execute<TicketRow>(sql`
    SELECT ${COLUMNS} FROM support_tickets WHERE id = ${ticketId} ${lock ? sql`FOR UPDATE` : sql``}`);
  return rows[0] ? toAdminTicket(rows[0]) : undefined;
}

/** Newest first, keyset paged; `who` narrows to one person's tickets or the admin queue filters. */
export async function listTickets(
  db: Db,
  who: { userId: string } | { status?: TicketStatus | undefined; assignedTo?: string | undefined },
  page: { before: KeysetPosition | null; limit: number },
): Promise<{ items: AdminSupportTicket[]; next: KeysetPosition | null }> {
  const filters = [sql`TRUE`];
  if ('userId' in who) filters.push(sql`user_id = ${who.userId}`);
  else {
    if (who.status) filters.push(sql`status = ${who.status}`);
    if (who.assignedTo) filters.push(sql`assigned_admin_id = ${who.assignedTo}`);
  }
  if (page.before)
    filters.push(
      sql`(created_at, id) < (TIMESTAMPTZ 'epoch' + ${page.before.micros}::bigint * INTERVAL '1 microsecond', ${page.before.id}::uuid)`,
    );
  const { rows } = await db.execute<TicketRow>(sql`
    SELECT ${COLUMNS} FROM support_tickets WHERE ${sql.join(filters, sql` AND `)}
    ORDER BY created_at DESC, id DESC
    LIMIT ${page.limit + 1}`);
  const items = rows.slice(0, page.limit);
  const last = items.at(-1);
  return {
    items: items.map(toAdminTicket),
    next:
      rows.length > page.limit && last ? { micros: String(last.created_at_us), id: last.id } : null,
  };
}

/** At most `limit` messages, oldest first (the cap on a thread keeps this bounded, loop rules B7). */
export async function listMessages(
  db: Db,
  ticketId: string,
  limit: number,
): Promise<TicketMessage[]> {
  const { rows } = await db.execute<MessageRow>(sql`
    SELECT id, from_role, body, created_at FROM support_ticket_messages
    WHERE ticket_id = ${ticketId} ORDER BY created_at, id LIMIT ${limit}`);
  return rows.map((m) => ({
    id: m.id,
    from: m.from_role,
    body: m.body,
    createdAt: new Date(m.created_at).toISOString(),
  }));
}

export async function countMessages(db: Db, ticketId: string): Promise<number> {
  const { rows } = await db.execute<{ n: number }>(sql`
    SELECT COUNT(*)::int AS n FROM support_ticket_messages WHERE ticket_id = ${ticketId}`);
  return rows[0]?.n ?? 0;
}

export async function insertMessage(
  db: Db,
  m: { ticketId: string; authorId: string; from: 'USER' | 'SUPPORT'; body: string },
): Promise<TicketMessage> {
  const { rows } = await db.execute<MessageRow>(sql`
    INSERT INTO support_ticket_messages (ticket_id, author_id, from_role, body)
    VALUES (${m.ticketId}, ${m.authorId}, ${m.from}, ${m.body})
    RETURNING id, from_role, body, created_at`);
  const r = rows[0] as MessageRow;
  return {
    id: r.id,
    from: r.from_role,
    body: r.body,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

/** Status (and resolved_at with it) changes only from the status the caller saw (R-32). */
export async function setTicketStatus(
  db: Db,
  ticketId: string,
  from: TicketStatus,
  to: TicketStatus,
): Promise<boolean> {
  const { rows } = await db.execute<{ id: string }>(sql`
    UPDATE support_tickets SET status = ${to}, updated_at = NOW(),
      resolved_at = ${to === 'RESOLVED' ? sql`NOW()` : null}
    WHERE id = ${ticketId} AND status = ${from}
    RETURNING id`);
  return rows.length === 1;
}

export async function touchTicket(db: Db, ticketId: string): Promise<void> {
  await db.execute(sql`UPDATE support_tickets SET updated_at = NOW() WHERE id = ${ticketId}`);
}

export async function assignTicket(db: Db, ticketId: string, adminId: string): Promise<void> {
  await db.execute(sql`
    UPDATE support_tickets SET assigned_admin_id = ${adminId}, updated_at = NOW() WHERE id = ${ticketId}`);
}
