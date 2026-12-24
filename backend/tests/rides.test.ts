import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDispatchService } from '../src/modules/dispatch/dispatch.service.ts';
import { bookRide, createZone, makeApprovedDriver, makeCustomer, quoteFor } from './fixtures.ts';
import { bearer, makeTestApp } from './helpers.ts';

const t = makeTestApp();
const api = () => request(t.app);
const dispatch = createDispatchService({ pool: t.pool });
beforeAll(() => createZone(t));
afterAll(() => t.close());

async function history(rideId: string) {
  const { rows } = await t.pool.query(
    'SELECT new_status FROM ride_status_history WHERE ride_id = $1 ORDER BY status_version',
    [rideId],
  );
  return rows.map((r) => r.new_status);
}

describe('booking (plan §5.2)', () => {
  it('books from a stored quote and starts searching in round 1', async () => {
    const c = await makeCustomer(t);
    const { res, option, quote } = await bookRide(t, c.token);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'SEARCHING',
      searchRound: 1,
      statusVersion: 2,
      totalPaise: option.totalPaise,
      driver: null,
    });
    expect(await history(res.body.id)).toEqual(['REQUESTED', 'SEARCHING']);
    // One quote → one booking.
    await api().get(`/api/v1/quotes/${quote.quoteId}`).set(bearer(c.token)).expect(404);
    const active = await api().get('/api/v1/rides/active').set(bearer(c.token)).expect(200);
    expect(active.body.ride.id).toBe(res.body.id);
  });

  it('returns the same ride when the same Idempotency-Key is replayed (loop rules B5)', async () => {
    const c = await makeCustomer(t);
    const key = `test-${randomUUID()}`;
    const first = await bookRide(t, c.token, { key });
    const replay = await bookRide(t, c.token, { key });
    expect(first.res.status).toBe(201);
    expect(replay.res.status).toBe(200);
    expect(replay.ride.id).toBe(first.ride.id);
  });

  it('allows one active ride per customer, even when two bookings race', async () => {
    const c = await makeCustomer(t);
    const [q1, q2] = [await quoteFor(t, c.token), await quoteFor(t, c.token)];
    const book = (q: typeof q1) =>
      api()
        .post('/api/v1/rides')
        .set(bearer(c.token))
        .set('Idempotency-Key', `test-${randomUUID()}`)
        .send({
          quoteId: q.quoteId,
          vehicleTypeId: q.options[0]?.vehicleType.id,
          paymentMethod: 'CASH',
        });
    const results = await Promise.all([book(q1), book(q2)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)?.body.error.code).toBe('ACTIVE_RIDE_EXISTS');
  });

  it('requires a name, an unblocked account and an Idempotency-Key', async () => {
    const nameless = await makeCustomer(t, null);
    expect((await bookRide(t, nameless.token)).res.body.error.code).toBe('PROFILE_INCOMPLETE');
    const blocked = await makeCustomer(t);
    await t.pool.query('UPDATE users SET is_blocked = true WHERE id = $1', [blocked.userId]);
    expect((await bookRide(t, blocked.token)).res.status).toBe(403);
    const c = await makeCustomer(t);
    const q = await quoteFor(t, c.token);
    await api()
      .post('/api/v1/rides')
      .set(bearer(c.token))
      .send({
        quoteId: q.quoteId,
        vehicleTypeId: q.options[0]?.vehicleType.id,
        paymentMethod: 'CASH',
      })
      .expect(400);
  });

  it("refuses someone else's quote and a vehicle type the quote didn't price", async () => {
    const owner = await makeCustomer(t);
    const q = await quoteFor(t, owner.token);
    const other = await makeCustomer(t);
    const steal = await api()
      .post('/api/v1/rides')
      .set(bearer(other.token))
      .set('Idempotency-Key', `test-${randomUUID()}`)
      .send({
        quoteId: q.quoteId,
        vehicleTypeId: q.options[0]?.vehicleType.id,
        paymentMethod: 'CASH',
      });
    expect(steal.status).toBe(404);
    const wrongType = await api()
      .post('/api/v1/rides')
      .set(bearer(owner.token))
      .set('Idempotency-Key', `test-${randomUUID()}`)
      .send({ quoteId: q.quoteId, vehicleTypeId: randomUUID(), paymentMethod: 'CASH' });
    expect(wrongType.status).toBe(400);
  });

  it('uses the coupon at booking and gives it back when the customer cancels', async () => {
    const code = `T${randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
    await t.pool.query(
      `INSERT INTO coupons (code, discount_type, discount_value, usage_limit, valid_from, valid_until)
       VALUES ($1, 'FLAT', 2000, 10, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '1 day')`,
      [code],
    );
    const c = await makeCustomer(t);
    const { ride } = await bookRide(t, c.token, { couponCode: code });
    expect(ride.discountPaise).toBe(2000);
    const used = async () =>
      (await t.pool.query('SELECT used_count FROM coupons WHERE code = $1', [code])).rows[0]
        .used_count;
    expect(await used()).toBe(1);
    await api()
      .post(`/api/v1/rides/${ride.id}/cancel`)
      .set(bearer(c.token))
      .send({ reason: 'Plans changed' })
      .expect(200);
    expect(await used()).toBe(0);
  });
});

describe('customer cancel', () => {
  it('cancels while searching, withdraws offers, and refuses a second cancel', async () => {
    const c = await makeCustomer(t);
    const { ride } = await bookRide(t, c.token);
    const d = await makeApprovedDriver(t);
    await dispatch.createOffersForRound(ride.id, 1, [
      { driverId: d.driverId, pickupDistanceMeters: 800 },
    ]);
    const res = await api()
      .post(`/api/v1/rides/${ride.id}/cancel`)
      .set(bearer(c.token))
      .send({ reason: 'Plans changed' })
      .expect(200);
    expect(res.body).toMatchObject({ status: 'CANCELLED', cancellationReason: 'Plans changed' });
    const offers = await api().get('/api/v1/drivers/me/offers').set(bearer(d.token)).expect(200);
    expect(offers.body.items).toEqual([]);
    await api()
      .post(`/api/v1/rides/${ride.id}/cancel`)
      .set(bearer(c.token))
      .send({ reason: 'Again' })
      .expect(409);
  });

  it("returns 404 for another customer's ride (AI rule R-41)", async () => {
    const owner = await makeCustomer(t);
    const { ride } = await bookRide(t, owner.token);
    const other = await makeCustomer(t);
    await api()
      .post(`/api/v1/rides/${ride.id}/cancel`)
      .set(bearer(other.token))
      .send({ reason: 'Not mine' })
      .expect(404);
    await api().get(`/api/v1/rides/${ride.id}`).set(bearer(other.token)).expect(404);
  });
});

describe('offers', () => {
  it('shows only an approximate pickup before accepting (APP_PERMISSIONS.md §6)', async () => {
    const c = await makeCustomer(t);
    const { ride } = await bookRide(t, c.token);
    const d = await makeApprovedDriver(t);
    await dispatch.createOffersForRound(ride.id, 1, [
      { driverId: d.driverId, pickupDistanceMeters: 1234 },
    ]);
    const res = await api().get('/api/v1/drivers/me/offers').set(bearer(d.token)).expect(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({
      rideId: ride.id,
      pickupDistanceMeters: 1234,
      approxPickup: { lng: 72.83, lat: 19.02 },
    });
    expect(res.body.items[0]).not.toHaveProperty('pickup');
  });

  it('never offers a ride to its own customer, ignores stale rounds, and never re-offers a driver', async () => {
    const d = await makeApprovedDriver(t);
    const { ride } = await bookRide(t, d.token); // a driver booking for themselves (offline)
    expect(
      await dispatch.createOffersForRound(ride.id, 1, [
        { driverId: d.driverId, pickupDistanceMeters: 10 },
      ]),
    ).toEqual([]);
    const other = await makeApprovedDriver(t);
    expect(
      await dispatch.createOffersForRound(ride.id, 2, [
        { driverId: other.driverId, pickupDistanceMeters: 10 },
      ]),
    ).toEqual([]);
    expect(
      await dispatch.createOffersForRound(ride.id, 1, [
        { driverId: other.driverId, pickupDistanceMeters: 10 },
      ]),
    ).toHaveLength(1);
    await api()
      .post(
        `/api/v1/drivers/me/offers/${(await api().get('/api/v1/drivers/me/offers').set(bearer(other.token))).body.items[0].offerId}/decline`,
      )
      .set(bearer(other.token))
      .expect(204);
    expect(
      await dispatch.createOffersForRound(ride.id, 1, [
        { driverId: other.driverId, pickupDistanceMeters: 10 },
      ]),
    ).toEqual([]);
  });

  it('accepting twice is harmless; an expired offer and a busy driver are refused', async () => {
    const c1 = await makeCustomer(t);
    const { ride } = await bookRide(t, c1.token);
    const d = await makeApprovedDriver(t);
    const [offerId] = await dispatch.createOffersForRound(ride.id, 1, [
      { driverId: d.driverId, pickupDistanceMeters: 500 },
    ]);
    const accepted = await api()
      .post(`/api/v1/drivers/me/offers/${offerId}/accept`)
      .set(bearer(d.token))
      .expect(200);
    expect(accepted.body).toMatchObject({ status: 'ACCEPTED', statusVersion: 3 });
    expect(accepted.body.driver.vehicle.registrationNumber).toBeTruthy();
    await api()
      .post(`/api/v1/drivers/me/offers/${offerId}/accept`)
      .set(bearer(d.token))
      .expect(200);

    // Busy driver: a second ride's offer can't be accepted.
    const c2 = await makeCustomer(t);
    const second = await bookRide(t, c2.token);
    await t.pool.query(
      `INSERT INTO ride_requests (ride_id, driver_id, round_no, pickup_distance_m, offered_fare_paise, expires_at)
                        VALUES ($1, $2, 1, 100, 5000, NOW() + INTERVAL '20 seconds')`,
      [second.ride.id, d.driverId],
    );
    const { rows } = await t.pool.query(
      'SELECT id FROM ride_requests WHERE ride_id = $1 AND driver_id = $2',
      [second.ride.id, d.driverId],
    );
    const busy = await api()
      .post(`/api/v1/drivers/me/offers/${rows[0].id}/accept`)
      .set(bearer(d.token))
      .expect(409);
    expect(busy.body.error.code).toBe('DRIVER_BUSY');

    // Expired offer.
    const c3 = await makeCustomer(t);
    const third = await bookRide(t, c3.token);
    const late = await makeApprovedDriver(t);
    const [lateOffer] = await dispatch.createOffersForRound(third.ride.id, 1, [
      { driverId: late.driverId, pickupDistanceMeters: 100 },
    ]);
    await t.pool.query(
      "UPDATE ride_requests SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1",
      [lateOffer],
    );
    expect(
      (
        await api()
          .post(`/api/v1/drivers/me/offers/${lateOffer}/accept`)
          .set(bearer(late.token))
          .expect(409)
      ).body.error.code,
    ).toBe('OFFER_EXPIRED');
  });

  it('shows the driver their current ride (resync after an app restart)', async () => {
    const c = await makeCustomer(t);
    const { ride } = await bookRide(t, c.token);
    const d = await makeApprovedDriver(t);
    await api()
      .get('/api/v1/drivers/me/offers/active-ride')
      .set(bearer(d.token))
      .expect(200, { ride: null });
    const [offerId] = await dispatch.createOffersForRound(ride.id, 1, [
      { driverId: d.driverId, pickupDistanceMeters: 300 },
    ]);
    await api()
      .post(`/api/v1/drivers/me/offers/${offerId}/accept`)
      .set(bearer(d.token))
      .expect(200);
    const res = await api()
      .get('/api/v1/drivers/me/offers/active-ride')
      .set(bearer(d.token))
      .expect(200);
    expect(res.body.ride).toMatchObject({ id: ride.id, status: 'ACCEPTED' });
  });

  it("can't accept someone else's offer, and customers can't use offer routes", async () => {
    const c = await makeCustomer(t);
    const { ride } = await bookRide(t, c.token);
    const owner = await makeApprovedDriver(t);
    const [offerId] = await dispatch.createOffersForRound(ride.id, 1, [
      { driverId: owner.driverId, pickupDistanceMeters: 100 },
    ]);
    const thief = await makeApprovedDriver(t);
    await api()
      .post(`/api/v1/drivers/me/offers/${offerId}/accept`)
      .set(bearer(thief.token))
      .expect(404);
    await api().get('/api/v1/drivers/me/offers').set(bearer(c.token)).expect(403);
  });
});

describe('the accept race (AI rule R-71, plan §5.3)', () => {
  const runs = Number(process.env.ACCEPT_RACE_RUNS ?? 25);

  it(`5 drivers accept at once: exactly one wins, ${runs} times, with no deadlocks`, async () => {
    const deadlocks = async () =>
      Number(
        (
          await t.pool.query(
            'SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()',
          )
        ).rows[0].deadlocks,
      );
    const deadlocksBefore = await deadlocks();

    for (let run = 0; run < runs; run++) {
      const c = await makeCustomer(t);
      const { ride } = await bookRide(t, c.token);
      const drivers = await Promise.all(Array.from({ length: 5 }, () => makeApprovedDriver(t)));
      const offerIds = await dispatch.createOffersForRound(
        ride.id,
        1,
        drivers.map((d, i) => ({ driverId: d.driverId, pickupDistanceMeters: 100 * (i + 1) })),
      );
      expect(offerIds).toHaveLength(5);
      const { rows: offerRows } = await t.pool.query(
        'SELECT id, driver_id FROM ride_requests WHERE ride_id = $1',
        [ride.id],
      );
      const offerOf = new Map(offerRows.map((r) => [r.driver_id as string, r.id as string]));

      const results = await Promise.all(
        drivers.map((d) =>
          api()
            .post(`/api/v1/drivers/me/offers/${offerOf.get(d.driverId)}/accept`)
            .set(bearer(d.token)),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409]);
      expect(
        results
          .filter((r) => r.status === 409)
          .every((r) => r.body.error.code === 'RIDE_NOT_AVAILABLE'),
      ).toBe(true);

      const winner = drivers[results.findIndex((r) => r.status === 200)];
      const { rows } = await t.pool.query(
        `SELECT r.ride_status, r.driver_id, d.availability_status,
                (SELECT array_agg(status ORDER BY status) FROM ride_requests WHERE ride_id = r.id) AS offers
         FROM rides r JOIN drivers d ON d.id = r.driver_id WHERE r.id = $1`,
        [ride.id],
      );
      expect(rows[0]).toEqual({
        ride_status: 'ACCEPTED',
        driver_id: winner?.driverId,
        availability_status: 'BUSY',
        offers: ['ACCEPTED', 'WITHDRAWN', 'WITHDRAWN', 'WITHDRAWN', 'WITHDRAWN'],
      });
      expect(await history(ride.id)).toEqual(['REQUESTED', 'SEARCHING', 'ACCEPTED']);
    }

    expect(await deadlocks()).toBe(deadlocksBefore);
  }, 300_000);
});

describe('state machine guards (AI rule R-13, loop rules B2)', () => {
  it('refuses moves the transition table does not allow, before touching the database', async () => {
    const { assertAllowed } = await import('../src/modules/rides/state-machine.ts');
    expect(() => assertAllowed(['COMPLETED'], 'IN_PROGRESS', 'ADMIN')).toThrow(/not allowed/);
    expect(() => assertAllowed(['IN_PROGRESS'], 'CANCELLED', 'CUSTOMER')).toThrow(/not allowed/);
    expect(() => assertAllowed(['SEARCHING'], 'CANCELLED', 'CUSTOMER')).not.toThrow();
  });

  it('keeps ride history append-only (AI rule R-26)', async () => {
    const c = await makeCustomer(t);
    const { ride } = await bookRide(t, c.token);
    await expect(
      t.pool.query('DELETE FROM ride_status_history WHERE ride_id = $1', [ride.id]),
    ).rejects.toThrow(/append-only/);
  });
});
