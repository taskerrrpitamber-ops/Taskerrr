import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppNotification, NotificationPage, Ride } from '@taskerrr/shared-types';
import { createDispatchService } from '../src/modules/dispatch/dispatch.service.ts';
import {
  bookRide,
  completeRide,
  createZone,
  eastOfPickup,
  goOnline,
  makeApprovedDriver,
  makeCustomer,
} from './fixtures.ts';
import { bearer, makeTestApp, waitUntil } from './helpers.ts';

const t = makeTestApp({ events: true });
const api = () => request(t.app);
beforeAll(() => createZone(t));
afterAll(() => t.close());

const fakeToken = () => `test-push-${randomUUID()}`;
const registerPhone = (token: string, app: 'CUSTOMER' | 'DRIVER', pushToken = fakeToken()) =>
  api()
    .put('/api/v1/me/devices')
    .set(bearer(token))
    .send({ fcmToken: pushToken, platform: 'ANDROID', app })
    .expect(204)
    .then(() => pushToken);

const listOf = async (token: string, query = '') =>
  (await api().get(`/api/v1/me/notifications${query}`).set(bearer(token)).expect(200))
    .body as NotificationPage;

const pushesTo = (pushToken: string) =>
  t.push.sent.filter((s) => s.tokens.includes(pushToken)).map((s) => s.message);

/** Waits for the after-commit notification of one type (they are fire-and-forget, R-31). */
const waitFor = (token: string, type: AppNotification['type'], query = '') =>
  waitUntil(async () => (await listOf(token, query)).items.find((n) => n.type === type));

describe('notifications for the key events (Phase 7)', () => {
  it('notifies offer, assigned, arrived, completed and payment once each, in-app and by push', async () => {
    const c = await makeCustomer(t);
    const d = await makeApprovedDriver(t);
    const customerPhone = await registerPhone(c.token, 'CUSTOMER');
    const driverPhone = await registerPhone(d.token, 'DRIVER');
    // The driver also has the customer app on another phone: offers must not go there.
    const driversCustomerApp = await registerPhone(d.token, 'CUSTOMER');

    const { ride } = await bookRide(t, c.token);
    await goOnline(t, d, eastOfPickup(0.05)).expect(200);
    const [offerId] = await createDispatchService({
      pool: t.pool,
      events: t.events,
    }).createOffersForRound(ride.id, 1, [{ driverId: d.driverId, pickupDistanceMeters: 50 }]);
    const offer = await waitFor(d.token, 'RIDE_OFFER', '?app=DRIVER');
    expect(offer).toMatchObject({ rideId: ride.id, title: 'New ride request', isRead: false });
    expect(pushesTo(driverPhone)).toEqual([
      {
        title: 'New ride request',
        body: offer.message,
        data: { notificationId: offer.id, type: 'RIDE_OFFER', rideId: ride.id },
      },
    ]);
    expect(pushesTo(driversCustomerApp)).toEqual([]);

    const step = (path: string, body: object = {}) =>
      api().post(path).set(bearer(d.token)).send(body);
    await step(`/api/v1/drivers/me/offers/${offerId}/accept`).expect(200);
    const assigned = await waitFor(c.token, 'DRIVER_ASSIGNED');
    expect(assigned.message).toContain('Black TestBrand T1');
    await step(`/api/v1/rides/${ride.id}/start-pickup`).expect(200);
    await step(`/api/v1/rides/${ride.id}/arrived`).expect(200);
    await waitFor(c.token, 'DRIVER_ARRIVED');
    const { otp } = (await api().get(`/api/v1/rides/${ride.id}/otp`).set(bearer(c.token))).body;
    await step(`/api/v1/rides/${ride.id}/verify-otp`, { otp }).expect(200);
    const done = (await step(`/api/v1/rides/${ride.id}/complete`).expect(200)).body as Ride;
    const completed = await waitFor(c.token, 'RIDE_COMPLETED');
    expect(completed.message).toContain(`₹${done.totalPaise / 100}`);
    await step(`/api/v1/rides/${ride.id}/cash-collected`).expect(200);
    const paid = await waitFor(c.token, 'PAYMENT_RECEIVED');
    expect(paid.message).toContain('in cash');

    const customerList = await listOf(c.token);
    // Start pickup (DRIVER_ARRIVING) and the OTP step aren't key events, so nothing was sent for them.
    expect(customerList.items.map((n) => n.type)).toEqual([
      'PAYMENT_RECEIVED',
      'RIDE_COMPLETED',
      'DRIVER_ARRIVED',
      'DRIVER_ASSIGNED',
    ]);
    expect(customerList.unreadCount).toBe(4);
    expect(pushesTo(customerPhone).map((m) => m.data.type)).toEqual([
      'DRIVER_ASSIGNED',
      'DRIVER_ARRIVED',
      'RIDE_COMPLETED',
      'PAYMENT_RECEIVED',
    ]);
    // Each app lists only its own: the driver's customer list is empty.
    expect((await listOf(d.token)).items).toEqual([]);
    expect((await listOf(d.token, '?app=DRIVER')).items.map((n) => n.type)).toEqual(['RIDE_OFFER']);
  });

  it('records a repeated event once and never pushes it twice', async () => {
    const { c, ride } = await completeRide(t);
    await waitFor(c.token, 'RIDE_COMPLETED');
    const phone = await registerPhone(c.token, 'CUSTOMER');
    // The same COMPLETED event delivered again, five times at once (retries, duplicate relays).
    const repeats = await Promise.all(
      Array.from({ length: 5 }, () => t.notifications.rideChanged(ride, c.userId)),
    );
    expect(repeats).toEqual([null, null, null, null, null]);
    const { rows } = await t.pool.query(
      `SELECT COUNT(*)::int AS n FROM notifications WHERE ride_id = $1 AND type = 'RIDE_COMPLETED'`,
      [ride.id],
    );
    expect(rows[0].n).toBe(1);
    expect(pushesTo(phone)).toEqual([]);
  });

  it('forgets push tokens the provider reports as gone', async () => {
    const c = await makeCustomer(t);
    const gone = await registerPhone(c.token, 'CUSTOMER');
    const kept = await registerPhone(c.token, 'CUSTOMER');
    t.push.unregistered.add(gone);
    await t.notifications.notify({
      userId: c.userId,
      app: 'CUSTOMER',
      type: 'PAYMENT_RECEIVED',
      title: 'Test',
      message: 'Test message',
      rideId: null,
      dedupeKey: `test:${randomUUID()}`,
    });
    const { rows } = await t.pool.query('SELECT fcm_token FROM user_devices WHERE user_id = $1', [
      c.userId,
    ]);
    expect(rows.map((r) => r.fcm_token)).toEqual([kept]);
  });
});

describe('notification list and read state (APP_PERMISSIONS.md §10)', () => {
  const seed = async (userId: string, count: number) => {
    const made: AppNotification[] = [];
    for (let i = 0; i < count; i++) {
      const n = await t.notifications.notify({
        userId,
        app: 'CUSTOMER',
        type: 'PAYMENT_RECEIVED',
        title: `Note ${i}`,
        message: `Message ${i}`,
        rideId: null,
        dedupeKey: `test:${randomUUID()}`,
      });
      if (n) made.push(n);
    }
    return made;
  };

  it('pages newest first with a cursor and counts unread', async () => {
    const c = await makeCustomer(t);
    await seed(c.userId, 5);
    const first = await listOf(c.token, '?limit=2');
    expect(first.items.map((n) => n.title)).toEqual(['Note 4', 'Note 3']);
    expect(first.unreadCount).toBe(5);
    const second = await listOf(c.token, `?limit=2&cursor=${first.nextCursor}`);
    expect(second.items.map((n) => n.title)).toEqual(['Note 2', 'Note 1']);
    const last = await listOf(c.token, `?limit=2&cursor=${second.nextCursor}`);
    expect(last.items.map((n) => n.title)).toEqual(['Note 0']);
    expect(last.nextCursor).toBeNull();
  });

  it('marks only the caller’s own notifications read', async () => {
    const c = await makeCustomer(t);
    const other = await makeCustomer(t);
    const mine = await seed(c.userId, 3);
    const theirs = await seed(other.userId, 2);
    const res = await api()
      .post('/api/v1/me/notifications/read')
      .set(bearer(c.token))
      .send({ ids: [mine[0]?.id, theirs[0]?.id] })
      .expect(200);
    expect(res.body).toEqual({ unreadCount: 2 });
    expect((await listOf(other.token)).unreadCount).toBe(2);
    await api().post('/api/v1/me/notifications/read').set(bearer(c.token)).send({}).expect(200);
    const list = await listOf(c.token);
    expect(list.unreadCount).toBe(0);
    expect(list.items.every((n) => n.isRead)).toBe(true);
  });

  it('refuses no token (401) and bad input (400)', async () => {
    const c = await makeCustomer(t);
    await api().get('/api/v1/me/notifications').expect(401);
    await api().post('/api/v1/me/notifications/read').send({}).expect(401);
    for (const query of ['?app=ADMIN', '?limit=0', '?limit=51', '?cursor=bad'])
      await api().get(`/api/v1/me/notifications${query}`).set(bearer(c.token)).expect(400);
    for (const body of [{ ids: [] }, { ids: ['not-a-uuid'] }, { app: 'ADMIN' }])
      await api().post('/api/v1/me/notifications/read').set(bearer(c.token)).send(body).expect(400);
  });

  it('lets only the read flag change on a stored notification', async () => {
    const c = await makeCustomer(t);
    const [n] = await seed(c.userId, 1);
    await expect(
      t.pool.query(`UPDATE notifications SET title = 'changed' WHERE id = $1`, [n?.id]),
    ).rejects.toThrow(/only is_read and read_at may change/);
    await expect(
      t.pool.query(`UPDATE notifications SET is_read = true WHERE id = $1`, [n?.id]),
    ).rejects.toThrow(/notifications_read_has_time/);
  });
});
