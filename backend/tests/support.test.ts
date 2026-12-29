import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SupportTicket, SupportTicketDetail } from '@taskerrr/shared-types';
import { dbOf } from '../src/db/client.ts';
import { grantRole } from '../src/modules/auth/roles.repository.ts';
import { createSupportService } from '../src/modules/support/support.service.ts';
import { completeRide, createZone, makeCustomer } from './fixtures.ts';
import { bearer, login, makeTestApp } from './helpers.ts';

const t = makeTestApp();
const api = () => request(t.app);
let admin: { token: string; userId: string };
beforeAll(async () => {
  await createZone(t);
  const first = await login(t);
  await grantRole(dbOf(t.pool), first.user.id, 'ADMIN');
  admin = { token: (await login(t, first.user.phone)).accessToken, userId: first.user.id };
});
afterAll(() => t.close());

const newTicket = (token: string, body: object = {}) =>
  api()
    .post('/api/v1/support/tickets')
    .set(bearer(token))
    .send({
      subject: 'Charged twice',
      description: 'I was charged two times for one ride.',
      ...body,
    });
const reply = (token: string, ticketId: string, body: string, asAdmin = false) =>
  api()
    .post(`/api/v1/${asAdmin ? 'admin/' : ''}support/tickets/${ticketId}/messages`)
    .set(bearer(token))
    .send({ body });
const setStatus = (ticketId: string, status: string) =>
  api()
    .post(`/api/v1/admin/support/tickets/${ticketId}/status`)
    .set(bearer(admin.token))
    .send({ status });

describe('support tickets: own tickets (APP_PERMISSIONS.md §8)', () => {
  it('links a ticket to a ride either side took part in, never to someone else’s', async () => {
    const { c, d, rideId } = await completeRide(t);
    const mine = (await newTicket(c.token, { rideId }).expect(201)).body as SupportTicket;
    expect(mine).toMatchObject({ rideId, status: 'OPEN', resolvedAt: null });
    await newTicket(d.token, { rideId }).expect(201);
    const stranger = await makeCustomer(t);
    await newTicket(stranger.token, { rideId }).expect(404);
    await newTicket(stranger.token, { rideId: randomUUID() }).expect(404);

    // Someone else's ticket is "not found", for reading and for replying (R-41).
    await api().get(`/api/v1/support/tickets/${mine.id}`).set(bearer(stranger.token)).expect(404);
    await reply(stranger.token, mine.id, 'hello').expect(404);

    await reply(c.token, mine.id, '  Any update?  ').expect(201);
    const detail = (
      await api().get(`/api/v1/support/tickets/${mine.id}`).set(bearer(c.token)).expect(200)
    ).body as SupportTicketDetail;
    expect(detail.messages).toEqual([
      expect.objectContaining({ from: 'USER', body: 'Any update?' }),
    ]);
    expect(detail).not.toHaveProperty('assignedAdminId');
  });

  it('lists own tickets newest first, a page at a time', async () => {
    const c = await makeCustomer(t);
    for (const subject of ['First one', 'Second one', 'Third one'])
      await newTicket(c.token, { subject }).expect(201);
    const first = (
      await api().get('/api/v1/support/tickets?limit=2').set(bearer(c.token)).expect(200)
    ).body;
    expect(first.items.map((x: SupportTicket) => x.subject)).toEqual(['Third one', 'Second one']);
    const rest = (
      await api()
        .get(`/api/v1/support/tickets?limit=2&cursor=${first.nextCursor}`)
        .set(bearer(c.token))
        .expect(200)
    ).body;
    expect(rest.items.map((x: SupportTicket) => x.subject)).toEqual(['First one']);
    expect(rest.nextCursor).toBeNull();
  });

  it('caps open tickets at 5 per person, even when 8 are sent at once (Q81 default)', async () => {
    const c = await makeCustomer(t);
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => newTicket(c.token, { subject: `Ticket ${i}` })),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(5);
    const refused = results.filter((r) => r.status !== 201);
    expect(refused.map((r) => r.body.error.code)).toEqual(Array(3).fill('LIMIT_REACHED'));
  });

  it('lets a blocked user open and follow up a ticket (APP_PERMISSIONS.md rule 5)', async () => {
    const c = await makeCustomer(t);
    await t.pool.query('UPDATE users SET is_blocked = true WHERE id = $1', [c.userId]);
    const ticket = (await newTicket(c.token, { subject: 'Why am I blocked?' }).expect(201)).body;
    await reply(c.token, ticket.id, 'Please check my account').expect(201);
  });

  it('refuses no token (401) and bad input (400)', async () => {
    const c = await makeCustomer(t);
    await api().post('/api/v1/support/tickets').send({}).expect(401);
    await api().get('/api/v1/support/tickets').expect(401);
    for (const body of [
      { subject: 'ab' },
      { description: 'too short' },
      { subject: 'x'.repeat(121) },
      { description: 'x'.repeat(2001) },
      { rideId: 'not-a-uuid' },
    ])
      await newTicket(c.token, body).expect(400);
    const ticket = (await newTicket(c.token).expect(201)).body;
    await reply(c.token, ticket.id, '   ').expect(400);
    await reply(c.token, ticket.id, 'x'.repeat(2001)).expect(400);
  });
});

describe('support tickets: admin queue', () => {
  it('replies, assigns and resolves, audited; a resolved ticket takes no user replies', async () => {
    const c = await makeCustomer(t);
    const ticket = (await newTicket(c.token).expect(201)).body as SupportTicket;
    const queue = (
      await api()
        .get('/api/v1/admin/support/tickets?status=OPEN&limit=50')
        .set(bearer(admin.token))
        .expect(200)
    ).body;
    expect(queue.items.some((x: { id: string }) => x.id === ticket.id)).toBe(true);

    await reply(admin.token, ticket.id, 'We are looking into it.', true).expect(201);
    const seen = (
      await api().get(`/api/v1/support/tickets/${ticket.id}`).set(bearer(c.token)).expect(200)
    ).body as SupportTicketDetail;
    expect(seen.status).toBe('IN_PROGRESS');
    expect(seen.messages).toEqual([
      expect.objectContaining({ from: 'SUPPORT', body: 'We are looking into it.' }),
    ]);

    const assigned = await api()
      .post(`/api/v1/admin/support/tickets/${ticket.id}/assign`)
      .set(bearer(admin.token))
      .send({})
      .expect(200);
    expect(assigned.body.assignedAdminId).toBe(admin.userId);
    await api()
      .post(`/api/v1/admin/support/tickets/${ticket.id}/assign`)
      .set(bearer(admin.token))
      .send({ adminId: c.userId })
      .expect(400);
    const mine = (
      await api().get('/api/v1/admin/support/tickets?mine=true').set(bearer(admin.token))
    ).body;
    expect(mine.items.map((x: { id: string }) => x.id)).toContain(ticket.id);

    const resolved = (await setStatus(ticket.id, 'RESOLVED').expect(200)).body;
    expect(resolved.resolvedAt).not.toBeNull();
    await setStatus(ticket.id, 'RESOLVED').expect(200); // repeat: no change, no extra audit row
    const closed = await reply(c.token, ticket.id, 'Still broken');
    expect(closed.status).toBe(409);
    expect(closed.body.error.code).toBe('INVALID_STATE');
    // An admin can reopen it, and then the conversation continues.
    expect((await setStatus(ticket.id, 'OPEN').expect(200)).body.resolvedAt).toBeNull();
    await reply(c.token, ticket.id, 'Still broken').expect(201);

    const { rows } = await t.pool.query(
      `SELECT action FROM audit_logs WHERE entity_type = 'support_ticket' AND entity_id = $1 ORDER BY created_at`,
      [ticket.id],
    );
    expect(rows.map((r) => r.action)).toEqual([
      'SUPPORT_TICKET_REPLIED',
      'SUPPORT_TICKET_ASSIGNED',
      'SUPPORT_TICKET_STATUS_CHANGED',
      'SUPPORT_TICKET_STATUS_CHANGED',
    ]);
  });

  it('keeps the admin queue admin-only (403) and 404s unknown tickets', async () => {
    const c = await makeCustomer(t);
    const ticket = (await newTicket(c.token).expect(201)).body;
    await api().get('/api/v1/admin/support/tickets').set(bearer(c.token)).expect(403);
    await reply(c.token, ticket.id, 'I am support now', true).expect(403);
    await api()
      .post(`/api/v1/admin/support/tickets/${ticket.id}/status`)
      .set(bearer(c.token))
      .send({ status: 'RESOLVED' })
      .expect(403);
    await api()
      .get(`/api/v1/admin/support/tickets/${randomUUID()}`)
      .set(bearer(admin.token))
      .expect(404);
    await setStatus(ticket.id, 'CLOSED').expect(400);
  });

  it('caps a thread and never lets a message change', async () => {
    const support = createSupportService({
      pool: t.pool,
      limits: { maxOpenTicketsPerUser: 5, maxMessagesPerTicket: 2 },
    });
    const c = await makeCustomer(t);
    const ticket = await support.create(c.userId, {
      subject: 'Thread cap',
      description: 'Checking the message cap.',
    });
    await support.replyAsUser(c.userId, ticket.id, 'one');
    const second = await support.replyAsSupport(admin.userId, ticket.id, 'two');
    await expect(support.replyAsUser(c.userId, ticket.id, 'three')).rejects.toMatchObject({
      code: 'LIMIT_REACHED',
    });
    await expect(
      t.pool.query(`UPDATE support_ticket_messages SET body = 'edited' WHERE id = $1`, [second.id]),
    ).rejects.toThrow(/append-only/);
    await expect(
      t.pool.query('DELETE FROM support_ticket_messages WHERE id = $1', [second.id]),
    ).rejects.toThrow(/append-only/);
  });
});
