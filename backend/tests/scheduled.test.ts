import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Ride } from '@taskerrr/shared-types';
import { createDispatchService } from '../src/modules/dispatch/dispatch.service.ts';
import { createScheduledRidesStarter } from '../src/modules/rides/scheduled.service.ts';
import {
  bookRide,
  createZone,
  eastOfPickup,
  goOnline,
  makeApprovedDriver,
  makeCustomer,
  quoteFor,
} from './fixtures.ts';
import { bearer, makeTestApp } from './helpers.ts';

const t = makeTestApp({ events: true });
const api = () => request(t.app);
beforeAll(() => createZone(t));
afterAll(() => t.close());

const minutesFromNow = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

async function bookFor(token: string, scheduledAt: string) {
  const quote = await quoteFor(t, token);
  const option = quote.options.find((o) => o.vehicleType.code === 'BIKE');
  if (!option) throw new Error('BIKE not quoted');
  return api()
    .post('/api/v1/rides')
    .set(bearer(token))
    .set('Idempotency-Key', `test-${randomUUID()}`)
    .send({
      quoteId: quote.quoteId,
      vehicleTypeId: option.vehicleType.id,
      paymentMethod: 'CASH',
      scheduledAt,
    });
}

const statusOf = async (rideId: string) =>
  (await t.pool.query('SELECT ride_status FROM rides WHERE id = $1', [rideId])).rows[0]
    .ride_status as string;

/** Moves a booking's time (tests only): the worker decides by scheduled_at. */
const setScheduledAt = (rideId: string, minutes: number) =>
  t.pool.query(
    'UPDATE rides SET scheduled_at = NOW() + make_interval(secs => $2::int) WHERE id = $1',
    [rideId, Math.round(minutes * 60)],
  );

function starter() {
  const searching: string[] = [];
  const changed: string[] = [];
  const s = createScheduledRidesStarter({
    pool: t.pool,
    events: {
      rideSearching: (id) => void searching.push(id),
      rideChanged: ({ ride }) => void changed.push(`${ride.id}:${ride.status}`),
    },
  });
  return { s, searching, changed };
}

describe('booking for later (Q55 default)', () => {
  it('stores a SCHEDULED ride that is not active, is listed as upcoming, and allows a ride now', async () => {
    const c = await makeCustomer(t);
    const at = minutesFromNow(60);
    const res = await bookFor(c.token, at);
    expect(res.status).toBe(201);
    const ride = res.body as Ride;
    expect(ride.status).toBe('SCHEDULED');
    expect(new Date(ride.scheduledAt ?? 0).getTime()).toBe(new Date(at).getTime());
    expect(t.scheduled.some((s) => s.includes(ride.id))).toBe(false); // no search yet

    const active = await api().get('/api/v1/rides/active').set(bearer(c.token)).expect(200);
    expect(active.body.ride).toBeNull();
    const upcoming = await api().get('/api/v1/rides/scheduled').set(bearer(c.token)).expect(200);
    expect(upcoming.body.items.map((r: Ride) => r.id)).toEqual([ride.id]);

    const now = await bookRide(t, c.token);
    expect(now.res.status).toBe(201);
    expect(now.ride.status).toBe('SEARCHING');
    expect(t.scheduled).toContain(`start:${now.ride.id}:1:0`);
  });

  it('accepts only times from 30 minutes to 7 days ahead', async () => {
    const c = await makeCustomer(t);
    for (const at of [minutesFromNow(10), minutesFromNow(8 * 24 * 60), minutesFromNow(-5)]) {
      const res = await bookFor(c.token, at);
      expect(res.status).toBe(400);
      expect(res.body.error.message).toMatch(/30 minutes and 7 days/);
    }
    const bad = await bookFor(c.token, 'tomorrow at ten');
    expect(bad.status).toBe(400);
  });

  it('allows at most 3 upcoming bookings, also when they are sent at the same moment', async () => {
    const c = await makeCustomer(t);
    const results = await Promise.all(
      [40, 50, 60, 70, 80].map((m) => bookFor(c.token, minutesFromNow(m))),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    const refused = results.filter((r) => r.status !== 201);
    expect(refused).toHaveLength(2);
    for (const r of refused) expect(r.body.error.code).toBe('LIMIT_REACHED');
  });

  it('lets the customer cancel an upcoming booking, and nobody else', async () => {
    const c = await makeCustomer(t);
    const other = await makeCustomer(t);
    const ride = (await bookFor(c.token, minutesFromNow(90))).body as Ride;
    await api()
      .post(`/api/v1/rides/${ride.id}/cancel`)
      .set(bearer(other.token))
      .send({ reason: 'Not mine' })
      .expect(404);
    const res = await api()
      .post(`/api/v1/rides/${ride.id}/cancel`)
      .set(bearer(c.token))
      .send({ reason: 'Plans changed' })
      .expect(200);
    expect(res.body.status).toBe('CANCELLED');
    const upcoming = await api().get('/api/v1/rides/scheduled').set(bearer(c.token)).expect(200);
    expect(upcoming.body.items).toEqual([]);
  });
});

describe('starting scheduled bookings (worker, every minute)', () => {
  it('starts the search 15 minutes before the booked time, once', async () => {
    const c = await makeCustomer(t);
    const ride = (await bookFor(c.token, minutesFromNow(40))).body as Ride;
    const first = starter();
    await first.s.startDue();
    expect(first.searching).not.toContain(ride.id); // 40 minutes away: not yet
    expect(await statusOf(ride.id)).toBe('SCHEDULED');

    await setScheduledAt(ride.id, 14);
    await first.s.startDue();
    expect(first.searching).toContain(ride.id);
    expect(first.changed).toContain(`${ride.id}:SEARCHING`);
    const { rows } = await t.pool.query(
      'SELECT ride_status, search_round FROM rides WHERE id = $1',
      [ride.id],
    );
    expect(rows[0]).toEqual({ ride_status: 'SEARCHING', search_round: 1 });

    const again = starter();
    await again.s.startDue();
    expect(again.searching).not.toContain(ride.id);
  });

  it('waits while the customer is on another ride, then cancels 10 minutes after the booked time', async () => {
    const c = await makeCustomer(t);
    const ride = (await bookFor(c.token, minutesFromNow(45))).body as Ride;
    expect((await bookRide(t, c.token)).res.status).toBe(201); // a ride now, still going
    await setScheduledAt(ride.id, 10);

    const run = starter();
    const waited = await run.s.startDue();
    expect(waited.waiting).toBeGreaterThanOrEqual(1);
    expect(run.searching).not.toContain(ride.id);
    expect(await statusOf(ride.id)).toBe('SCHEDULED');

    await setScheduledAt(ride.id, -11);
    const ended = await run.s.startDue();
    expect(ended.cancelled).toBeGreaterThanOrEqual(1);
    expect(run.changed).toContain(`${ride.id}:CANCELLED`);
    const after = await api().get(`/api/v1/rides/${ride.id}`).set(bearer(c.token)).expect(200);
    expect(after.body.cancellationReason).toMatch(/could not start this booking on time/);
  });

  it('lets a driver who came early mark a no-show only 5 minutes after the booked time', async () => {
    const c = await makeCustomer(t);
    const ride = (await bookFor(c.token, minutesFromNow(40))).body as Ride;
    await setScheduledAt(ride.id, 14);
    await starter().s.startDue();
    expect(await statusOf(ride.id)).toBe('SEARCHING');

    const d = await makeApprovedDriver(t);
    await goOnline(t, d, eastOfPickup(0.05)).expect(200);
    const [offerId] = await createDispatchService({ pool: t.pool }).createOffersForRound(
      ride.id,
      1,
      [{ driverId: d.driverId, pickupDistanceMeters: 50 }],
    );
    const drive = (path: string, body: object = {}) =>
      api().post(path).set(bearer(d.token)).send(body);
    await drive(`/api/v1/drivers/me/offers/${offerId}/accept`).expect(200);
    await drive(`/api/v1/rides/${ride.id}/start-pickup`).expect(200);
    await drive(`/api/v1/rides/${ride.id}/arrived`).expect(200);

    // Arrived 6 minutes ago, but the booking is for 2 minutes from now.
    await t.pool.query("UPDATE rides SET arrived_at = NOW() - INTERVAL '6 minutes' WHERE id = $1", [
      ride.id,
    ]);
    await setScheduledAt(ride.id, 2);
    const early = await drive(`/api/v1/rides/${ride.id}/driver-cancel`, {
      reason: 'Waited',
      customerNoShow: true,
    });
    expect(early.status).toBe(409);
    expect(early.body.error.message).toMatch(/after the booked time/);

    await setScheduledAt(ride.id, -6);
    const res = await drive(`/api/v1/rides/${ride.id}/driver-cancel`, {
      reason: 'Waited',
      customerNoShow: true,
    }).expect(200);
    expect(res.body.status).toBe('CANCELLED');
  });
});
