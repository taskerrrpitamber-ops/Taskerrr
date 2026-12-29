import type { Pool } from 'pg';
import type {
  AdminSupportTicket,
  SupportTicket,
  SupportTicketDetail,
  SupportTicketPage,
  TicketMessage,
  TicketStatus,
} from '@taskerrr/shared-types';
import { LIMITS } from '../../config/limits.ts';
import { dbOf, type Db } from '../../db/client.ts';
import { decodeCursor, encodeCursor } from '../../shared/cursor.ts';
import { AppError } from '../../shared/errors.ts';
import { withTransaction } from '../../shared/transaction.ts';
import { recordAudit } from '../audit/audit.repository.ts';
import { rolesOf } from '../auth/roles.repository.ts';
import { findRide } from '../rides/rides.repository.ts';
import { lockActiveUser } from '../users/users.repository.ts';
import * as repo from './support.repository.ts';

type PageQuery = { cursor?: string | undefined; limit: number };
const notFound = () => new AppError('NOT_FOUND', 'Not found');
const strip = ({ userId: _u, assignedAdminId: _a, ...ticket }: AdminSupportTicket): SupportTicket =>
  ticket;

/**
 * Support tickets (APP_PERMISSIONS.md §8): everyone, blocked users included, creates, views and replies to their
 * own; admins view all, assign, reply and change status (each admin write is audited).
 */
export function createSupportService(deps: {
  pool: Pool;
  limits?: { maxOpenTicketsPerUser: number; maxMessagesPerTicket: number };
}) {
  const { pool, limits = LIMITS.support } = deps;
  const db = dbOf(pool);

  async function withMessages(ticket: SupportTicket): Promise<SupportTicketDetail> {
    return {
      ...ticket,
      messages: await repo.listMessages(db, ticket.id, limits.maxMessagesPerTicket),
    };
  }

  /** Locks the ticket and checks a reply can be added; a resolved ticket takes no replies (Q81 default). */
  async function lockForReply(tx: Db, ticketId: string): Promise<AdminSupportTicket> {
    const ticket = await repo.findTicket(tx, ticketId, true);
    if (!ticket) throw notFound();
    if (ticket.status === 'RESOLVED')
      throw new AppError('INVALID_STATE', 'This ticket is resolved. Please open a new one.');
    if ((await repo.countMessages(tx, ticketId)) >= limits.maxMessagesPerTicket)
      throw new AppError('LIMIT_REACHED', 'This conversation is full. Please open a new ticket.');
    return ticket;
  }

  async function page(
    who: Parameters<typeof repo.listTickets>[1],
    query: PageQuery,
  ): Promise<{ items: AdminSupportTicket[]; nextCursor: string | null }> {
    const { items, next } = await repo.listTickets(db, who, {
      before: decodeCursor(query.cursor),
      limit: query.limit,
    });
    return { items, nextCursor: next ? encodeCursor(next) : null };
  }

  return {
    async create(
      userId: string,
      input: { subject: string; description: string; rideId?: string | undefined },
    ): Promise<SupportTicket> {
      return withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        // users is first in the lock order (B1): it serialises one person's tickets so the cap holds.
        if (!(await lockActiveUser(tx, userId))) throw notFound();
        if (input.rideId) {
          const ride = await findRide(tx, input.rideId);
          if (!ride || (ride.customerId !== userId && ride.driverUserId !== userId))
            throw notFound();
        }
        if ((await repo.countOpenTickets(tx, userId)) >= limits.maxOpenTicketsPerUser)
          throw new AppError(
            'LIMIT_REACHED',
            `You can have ${limits.maxOpenTicketsPerUser} open tickets at a time. Please wait for a reply.`,
          );
        return repo.insertTicket(tx, {
          userId,
          rideId: input.rideId ?? null,
          subject: input.subject,
          description: input.description,
        });
      });
    },

    async listMine(userId: string, query: PageQuery): Promise<SupportTicketPage> {
      const { items, nextCursor } = await page({ userId }, query);
      return { items: items.map(strip), nextCursor };
    },

    async getMine(userId: string, ticketId: string): Promise<SupportTicketDetail> {
      const ticket = await repo.findTicket(db, ticketId);
      if (!ticket || ticket.userId !== userId) throw notFound();
      return withMessages(strip(ticket));
    },

    async replyAsUser(userId: string, ticketId: string, body: string): Promise<TicketMessage> {
      return withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const owned = await repo.findTicket(tx, ticketId);
        // Someone else's ticket looks the same as no ticket (R-41).
        if (!owned || owned.userId !== userId) throw notFound();
        await lockForReply(tx, ticketId);
        const message = await repo.insertMessage(tx, {
          ticketId,
          authorId: userId,
          from: 'USER',
          body,
        });
        await repo.touchTicket(tx, ticketId);
        return message;
      });
    },

    // ---- admin ----

    list: (
      adminId: string,
      query: PageQuery & { status?: TicketStatus | undefined; mine?: 'true' | 'false' | undefined },
    ) =>
      page(
        { status: query.status, assignedTo: query.mine === 'true' ? adminId : undefined },
        query,
      ),

    async get(ticketId: string): Promise<AdminSupportTicket & { messages: TicketMessage[] }> {
      const ticket = await repo.findTicket(db, ticketId);
      if (!ticket) throw notFound();
      return {
        ...ticket,
        messages: await repo.listMessages(db, ticketId, limits.maxMessagesPerTicket),
      };
    },

    /** A support reply to an OPEN ticket also moves it to IN_PROGRESS. */
    async replyAsSupport(
      adminId: string,
      ticketId: string,
      body: string,
      requestId?: string,
    ): Promise<TicketMessage> {
      return withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const ticket = await lockForReply(tx, ticketId);
        const message = await repo.insertMessage(tx, {
          ticketId,
          authorId: adminId,
          from: 'SUPPORT',
          body,
        });
        if (ticket.status === 'OPEN')
          await repo.setTicketStatus(tx, ticketId, 'OPEN', 'IN_PROGRESS');
        else await repo.touchTicket(tx, ticketId);
        await recordAudit(tx, {
          actorId: adminId,
          action: 'SUPPORT_TICKET_REPLIED',
          entityType: 'support_ticket',
          entityId: ticketId,
          after: { messageId: message.id },
          requestId: requestId ?? null,
        });
        return message;
      });
    },

    /** Idempotent: asking for the status it already has changes nothing and writes no audit row. */
    async setStatus(
      adminId: string,
      ticketId: string,
      status: TicketStatus,
      requestId?: string,
    ): Promise<AdminSupportTicket> {
      return withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const ticket = await repo.findTicket(tx, ticketId, true);
        if (!ticket) throw notFound();
        if (ticket.status === status) return ticket;
        await repo.setTicketStatus(tx, ticketId, ticket.status, status);
        await recordAudit(tx, {
          actorId: adminId,
          action: 'SUPPORT_TICKET_STATUS_CHANGED',
          entityType: 'support_ticket',
          entityId: ticketId,
          before: { status: ticket.status },
          after: { status },
          requestId: requestId ?? null,
        });
        return (await repo.findTicket(tx, ticketId)) as AdminSupportTicket;
      });
    },

    async assign(
      adminId: string,
      ticketId: string,
      toAdminId: string | undefined,
      requestId?: string,
    ): Promise<AdminSupportTicket> {
      const target = toAdminId ?? adminId;
      if (!(await rolesOf(db, target)).includes('ADMIN'))
        throw new AppError('VALIDATION_FAILED', 'Tickets can only be assigned to an admin');
      return withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const ticket = await repo.findTicket(tx, ticketId, true);
        if (!ticket) throw notFound();
        if (ticket.assignedAdminId === target) return ticket;
        await repo.assignTicket(tx, ticketId, target);
        await recordAudit(tx, {
          actorId: adminId,
          action: 'SUPPORT_TICKET_ASSIGNED',
          entityType: 'support_ticket',
          entityId: ticketId,
          before: { assignedAdminId: ticket.assignedAdminId },
          after: { assignedAdminId: target },
          requestId: requestId ?? null,
        });
        return (await repo.findTicket(tx, ticketId)) as AdminSupportTicket;
      });
    },
  };
}

export type SupportService = ReturnType<typeof createSupportService>;
