import { randomInt } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NotificationPage } from '@taskerrr/shared-types';
import { createDispatchService } from '../src/modules/dispatch/dispatch.service.ts';
import { createDispatcher, type DispatchScheduler } from '../src/modules/dispatch/dispatcher.ts';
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
const idle: DispatchScheduler = {
  startRound: async () => {},
  scheduleRoundTimeout: async () => {},
  fireRoundTimeoutNow: async () => {},
};
// createZone gives every test zone a Royal fare (Q84; real numbers come from the owner, Q62).
beforeAll(() => createZone(t));
afterAll(() => t.close());

const setRating = (driverId: string, average: number, count: number) =>
  t.pool.query('UPDATE drivers SET average_rating = $2, rating_count = $3 WHERE id = $1', [
    driverId,
    average,
    count,
  ]);

async function topRoyalDriver(km: number) {
  const d = await makeApprovedDriver(t, 'ROYAL');
  await setRating(d.driverId, 4.9, 80);
  await goOnline(t, d, eastOfPickup(km)).expect(200);
  return d;
}

describe('Royal tier (Q83, Q84 default)', () => {
  it('accepts only cars from 2021 or newer as Royal', async () => {
    const d = await makeApprovedDriver(t);
    const add = (manufacturingYear: number) =>
      api()
        .post('/api/v1/drivers/me/vehicles')
        .set(bearer(d.token))
        .send({
          vehicleTypeCode: 'ROYAL',
          registrationNumber: `MH01RY${randomInt(1000, 9999)}`,
          brand: 'TestLux',
          model: 'L1',
          color: 'Black',
          manufacturingYear,
        });
    const old = await add(2019);
    expect(old.status).toBe(400);
    expect(old.body.error.message).toMatch(/2021 or newer/);
    await add(2022).expect(201);
  });

  it('lets a driver go online with a Royal car only at 4.8 stars over 50 rated rides', async () => {
    const d = await makeApprovedDriver(t, 'ROYAL');
    for (const [average, count] of [
      [0, 0],
      [4.79, 200],
      [5, 49],
    ] as const) {
      await setRating(d.driverId, average, count);
      const refused = await goOnline(t, d, eastOfPickup(0.2));
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toMatch(/Royal is for drivers with 4.8 stars/);
    }
    await setRating(d.driverId, 4.8, 50);
    await goOnline(t, d, eastOfPickup(0.2)).expect(200);
  });

  it('offers a Royal ride only to drivers who still meet the standard, and speaks of a chauffeur', async () => {
    const good = await topRoyalDriver(0.3);
    const slipped = await topRoyalDriver(0.1);
    await setRating(slipped.driverId, 4.5, 80); // dropped while online
    const c = await makeCustomer(t);
    const { res, ride } = await bookRide(t, c.token, { vehicleTypeCode: 'ROYAL' });
    expect(res.status).toBe(201);

    const dispatcher = createDispatcher({
      pool: t.pool,
      redis: t.redis,
      dispatch: createDispatchService({ pool: t.pool, events: t.events }),
      scheduler: idle,
    });
    await dispatcher.dispatchRound(ride.id, 1);
    const { rows } = await t.pool.query('SELECT driver_id FROM ride_requests WHERE ride_id = $1', [
      ride.id,
    ]);
    // Other qualified Royal drivers from earlier tests may be online too; the one who slipped must not be offered.
    const offered = rows.map((r) => r.driver_id as string);
    expect(offered).toContain(good.driverId);
    expect(offered).not.toContain(slipped.driverId);

    const offers = (await api().get('/api/v1/drivers/me/offers').set(bearer(good.token))).body;
    const offerId = (offers.items ?? offers)[0].offerId as string;
    await api()
      .post(`/api/v1/drivers/me/offers/${offerId}/accept`)
      .set(bearer(good.token))
      .expect(200);
    const assigned = await waitUntil(async () => {
      const page = (await api().get('/api/v1/me/notifications').set(bearer(c.token)))
        .body as NotificationPage;
      return page.items.find((n) => n.type === 'DRIVER_ASSIGNED');
    });
    expect(assigned.title).toBe('Your chauffeur is on the way');
  });
});
