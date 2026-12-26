import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDispatchService } from '../src/modules/dispatch/dispatch.service.ts';
import { createDispatcher } from '../src/modules/dispatch/dispatcher.ts';
import { activeRideKey, locationKey } from '../src/modules/presence/keys.ts';
import { finalFare, pathDistanceMeters } from '../src/modules/rides/trip.service.ts';
import {
  bookRide,
  createZone,
  eastOfPickup,
  goOnline,
  makeApprovedDriver,
  makeCustomer,
} from './fixtures.ts';
import { bearer, makeTestApp, waitUntil } from './helpers.ts';

const t = makeTestApp({ events: true });
const api = () => request(t.app);
const dispatch = createDispatchService({ pool: t.pool });
beforeAll(() => createZone(t));
afterAll(() => t.close());

/** A booked ride accepted by an online driver standing about `kmFromPickup` from the pickup. */
async function acceptedRide(kmFromPickup = 0.05) {
  const c = await makeCustomer(t);
  const { ride } = await bookRide(t, c.token);
  const d = await makeApprovedDriver(t);
  await goOnline(t, d, eastOfPickup(kmFromPickup)).expect(200);
  const [offerId] = await dispatch.createOffersForRound(ride.id, 1, [
    { driverId: d.driverId, pickupDistanceMeters: 50 },
  ]);
  await api().post(`/api/v1/drivers/me/offers/${offerId}/accept`).set(bearer(d.token)).expect(200);
  return { c, d, rideId: ride.id };
}

const drive = (token: string, rideId: string, step: string, body: object = {}) =>
  api().post(`/api/v1/rides/${rideId}/${step}`).set(bearer(token)).send(body);

async function toInProgress() {
  const r = await acceptedRide();
  await drive(r.d.token, r.rideId, 'start-pickup').expect(200);
  await drive(r.d.token, r.rideId, 'arrived').expect(200);
  const { otp } = (
    await api().get(`/api/v1/rides/${r.rideId}/otp`).set(bearer(r.c.token)).expect(200)
  ).body;
  await drive(r.d.token, r.rideId, 'verify-otp', { otp }).expect(200);
  return r;
}

async function statuses(rideId: string) {
  const { rows } = await t.pool.query(
    'SELECT new_status FROM ride_status_history WHERE ride_id = $1 ORDER BY status_version',
    [rideId],
  );
  return rows.map((row) => row.new_status);
}

describe('a full trip (plan §5.1, Phase 5)', () => {
  it('goes from accepted to completed, with the OTP, the GPS path and the final fare', async () => {
    const { c, d, rideId } = await acceptedRide();
    expect((await drive(d.token, rideId, 'start-pickup').expect(200)).body.status).toBe(
      'DRIVER_ARRIVING',
    );
    expect((await drive(d.token, rideId, 'arrived').expect(200)).body).toMatchObject({
      status: 'DRIVER_ARRIVED',
    });

    const otp = (await api().get(`/api/v1/rides/${rideId}/otp`).set(bearer(c.token)).expect(200))
      .body.otp as string;
    expect(otp).toMatch(/^\d{4}$/);
    // Drivers never see it: as customers they hold the permission, but it isn't their ride → 404 (R-41).
    await api().get(`/api/v1/rides/${rideId}/otp`).set(bearer(d.token)).expect(404);
    const wrong = otp === '0000' ? '1111' : '0000';
    expect(
      (await drive(d.token, rideId, 'verify-otp', { otp: wrong }).expect(400)).body.error.details,
    ).toEqual({ attemptsLeft: 4 });
    const started = (await drive(d.token, rideId, 'verify-otp', { otp }).expect(200)).body;
    expect(started.status).toBe('IN_PROGRESS');
    expect(started.startedAt).toBeTruthy();

    // The trip path is recorded once the driver's Redis state knows the trip has started.
    await waitUntil(async () =>
      (await t.redis.get(activeRideKey(d.driverId)))?.includes('IN_PROGRESS'),
    );
    const t0 = Date.now() + 1000;
    for (let i = 1; i <= 4; i++) {
      const ack = await api()
        .post('/api/v1/drivers/me/location')
        .set(bearer(d.token))
        .send({ ...eastOfPickup(0.05 + i * 0.3), ts: t0 + i * 60_000 })
        .expect(200);
      expect(ack.body).toEqual({ accepted: true });
    }

    const done = (await drive(d.token, rideId, 'complete').expect(200)).body;
    expect(done.status).toBe('COMPLETED');
    expect(done.actualDistanceMeters).toBeGreaterThan(800);
    expect(done.actualDistanceMeters).toBeLessThan(1000);
    expect(done.finalFare).toEqual(done.fare); // well within the estimate: the upfront price stands (Q11)
    expect(done.totalPaise).toBe(done.fare.farePaise - done.discountPaise);

    expect(await statuses(rideId)).toEqual([
      'REQUESTED',
      'SEARCHING',
      'ACCEPTED',
      'DRIVER_ARRIVING',
      'DRIVER_ARRIVED',
      'OTP_VERIFIED',
      'IN_PROGRESS',
      'COMPLETED',
    ]);
    const { rows } = await t.pool.query(
      'SELECT availability_status, total_rides FROM drivers WHERE id = $1',
      [d.driverId],
    );
    expect(rows[0]).toEqual({ availability_status: 'AVAILABLE', total_rides: 1 });
    expect(
      (await api().get(`/api/v1/rides/${rideId}`).set(bearer(c.token)).expect(200)).body.status,
    ).toBe('COMPLETED');
    await api().get(`/api/v1/rides/${rideId}/otp`).set(bearer(c.token)).expect(409); // no code after the trip starts
  });

  it('refuses arrival far from the pickup or without a known location', async () => {
    const { d, rideId } = await acceptedRide(0.6);
    await drive(d.token, rideId, 'start-pickup').expect(200);
    const far = await drive(d.token, rideId, 'arrived').expect(409);
    expect(far.body.error.details.meters).toBeGreaterThan(200);
    await t.redis.del(locationKey(d.driverId));
    expect((await drive(d.token, rideId, 'arrived').expect(409)).body.error.message).toMatch(
      /location/,
    );
  });

  it('locks the ride OTP after 5 wrong codes (loop rules B4)', async () => {
    const { c, d, rideId } = await acceptedRide();
    await drive(d.token, rideId, 'start-pickup').expect(200);
    await drive(d.token, rideId, 'arrived').expect(200);
    const otp = (await api().get(`/api/v1/rides/${rideId}/otp`).set(bearer(c.token))).body
      .otp as string;
    const wrong = otp === '0000' ? '1111' : '0000';
    for (let i = 0; i < 5; i++)
      await drive(d.token, rideId, 'verify-otp', { otp: wrong }).expect(400);
    expect((await drive(d.token, rideId, 'verify-otp', { otp }).expect(429)).body.error.code).toBe(
      'OTP_LOCKED',
    );
  });

  it('re-prices a trip that runs more than 20% over the estimate', async () => {
    const { d, rideId } = await toInProgress();
    await t.pool.query("UPDATE rides SET started_at = NOW() - INTERVAL '2 hours' WHERE id = $1", [
      rideId,
    ]);
    const done = (await drive(d.token, rideId, 'complete').expect(200)).body;
    expect(done.actualDurationSeconds).toBeGreaterThanOrEqual(7200);
    expect(done.finalFare.farePaise).toBeGreaterThan(done.fare.farePaise);
    expect(done.totalPaise).toBe(done.finalFare.farePaise - done.discountPaise);
  });

  it("only the assigned driver can drive the trip; customers can't", async () => {
    const { c, rideId } = await acceptedRide();
    const other = await makeApprovedDriver(t);
    await drive(other.token, rideId, 'start-pickup').expect(404);
    await drive(c.token, rideId, 'start-pickup').expect(403);
  });
});

describe('driver cancellations (plan §5.1, Q16 default)', () => {
  it('re-searches in a new cycle at most twice, ignores stale timers, then cancels', async () => {
    const { c, d, rideId } = await acceptedRide();
    const dispatcher = createDispatcher({
      pool: t.pool,
      redis: t.redis,
      dispatch,
      scheduler: {
        startRound: async () => {},
        scheduleRoundTimeout: async () => {},
        fireRoundTimeoutNow: async () => {},
      },
    });

    const first = (
      await drive(d.token, rideId, 'driver-cancel', { reason: 'Vehicle problem' }).expect(200)
    ).body;
    expect(first).toMatchObject({ status: 'SEARCHING', driver: null, searchRound: 1 });
    expect(t.scheduled).toContain(`start:${rideId}:1:1`);
    const freed = await t.pool.query('SELECT availability_status FROM drivers WHERE id = $1', [
      d.driverId,
    ]);
    expect(freed.rows[0].availability_status).toBe('AVAILABLE');
    // A timer left over from the first search does nothing; the new cycle works.
    expect(await dispatcher.roundTimeout(rideId, 1, 0)).toBe('stale');
    expect(await dispatcher.dispatchRound(rideId, 1, 0)).toMatchObject({ skipped: true });
    // The driver who cancelled is never asked again.
    expect(
      await dispatch.createOffersForRound(rideId, 1, [
        { driverId: d.driverId, pickupDistanceMeters: 10 },
      ]),
    ).toEqual([]);

    for (const expected of ['SEARCHING', 'CANCELLED']) {
      const next = await makeApprovedDriver(t);
      await goOnline(t, next, eastOfPickup(0.05)).expect(200);
      const [offerId] = await dispatch.createOffersForRound(rideId, 1, [
        { driverId: next.driverId, pickupDistanceMeters: 50 },
      ]);
      await api()
        .post(`/api/v1/drivers/me/offers/${offerId}/accept`)
        .set(bearer(next.token))
        .expect(200);
      const res = (
        await drive(next.token, rideId, 'driver-cancel', { reason: 'Cannot reach pickup' }).expect(
          200,
        )
      ).body;
      expect(res.status).toBe(expected);
    }
    const final = (await api().get(`/api/v1/rides/${rideId}`).set(bearer(c.token)).expect(200))
      .body;
    expect(final.cancellationReason).toMatch(/book again/);
    const { rows } = await t.pool.query('SELECT reassignment_count FROM rides WHERE id = $1', [
      rideId,
    ]);
    expect(rows[0].reassignment_count).toBe(2);
  });

  it('allows "customer did not come" only after 5 minutes at the pickup', async () => {
    const { d, rideId } = await acceptedRide();
    await drive(d.token, rideId, 'start-pickup').expect(200);
    await drive(d.token, rideId, 'arrived').expect(200);
    await drive(d.token, rideId, 'driver-cancel', {
      reason: 'Waited',
      customerNoShow: true,
    }).expect(409);
    await t.pool.query("UPDATE rides SET arrived_at = NOW() - INTERVAL '6 minutes' WHERE id = $1", [
      rideId,
    ]);
    const res = (
      await drive(d.token, rideId, 'driver-cancel', {
        reason: 'Waited',
        customerNoShow: true,
      }).expect(200)
    ).body;
    expect(res).toMatchObject({
      status: 'CANCELLED',
      cancellationReason: 'The customer did not come to the pickup',
    });
  });
});

describe('trip maths', () => {
  it('measures the GPS path and ignores impossible jumps', () => {
    const base = Date.now();
    const p = (km: number, s: number) => `${72.83 + km / 105.2},19.02,${base + s * 1000}`;
    expect(pathDistanceMeters([p(0, 0)])).toBeNull();
    const measured = pathDistanceMeters([p(0, 0), p(0.5, 120), p(1, 240)]) as number;
    expect(measured).toBeGreaterThan(950);
    expect(measured).toBeLessThan(1050);
    // A 20 km jump in 1 s is GPS noise.
    expect(pathDistanceMeters([p(0, 0), p(20, 1), p(0.5, 120)])).toBeLessThan(1050);
  });

  it('keeps the upfront price unless distance or time runs over by more than 20%', () => {
    const rule = { baseFarePaise: 2000, perKmPaise: 700, perMinutePaise: 100, minimumFarePaise: 0 };
    const quoted = {
      baseFarePaise: 2000,
      distancePaise: 7000,
      timePaise: 2000,
      subtotalPaise: 11000,
      surgeBps: 10000,
      minimumFarePaise: 0,
      farePaise: 11000,
    };
    const estimate = { distanceMeters: 10_000, durationSeconds: 1200 };
    expect(
      finalFare(quoted, rule, estimate, { distanceMeters: 11_900, durationSeconds: 1400 }),
    ).toBe(quoted);
    expect(
      finalFare(quoted, rule, estimate, { distanceMeters: 12_100, durationSeconds: 1200 })
        .farePaise,
    ).toBe(12_500);
  });
});
