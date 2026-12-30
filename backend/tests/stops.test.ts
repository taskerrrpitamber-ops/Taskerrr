import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Quote, Ride } from '@taskerrr/shared-types';
import { createDispatchService } from '../src/modules/dispatch/dispatch.service.ts';
import { FakeMapsProvider } from '../src/modules/maps/maps.ts';
import { calculateFare } from '../src/modules/pricing/fare.ts';
import {
  DROP,
  PICKUP,
  createZone,
  eastOfPickup,
  goOnline,
  makeApprovedDriver,
  makeCustomer,
} from './fixtures.ts';
import { bearer, makeTestApp } from './helpers.ts';

const t = makeTestApp();
const api = () => request(t.app);
beforeAll(() => createZone(t));
afterAll(() => t.close());

const STOP_A = { lng: 72.85, lat: 19.03, address: 'Test stop A' };
const STOP_B = { lng: 72.84, lat: 19.06 };

const quote = (token: string, stops?: object[]) =>
  api()
    .post('/api/v1/quotes')
    .set(bearer(token))
    .send({ pickup: PICKUP, drop: DROP, ...(stops ? { stops } : {}) });

function book(token: string, q: Quote) {
  const option = q.options.find((o) => o.vehicleType.code === 'BIKE');
  if (!option) throw new Error('BIKE not quoted');
  return api()
    .post('/api/v1/rides')
    .set(bearer(token))
    .set('Idempotency-Key', `test-${randomUUID()}`)
    .send({ quoteId: q.quoteId, vehicleTypeId: option.vehicleType.id, paymentMethod: 'CASH' });
}

describe('multi-stop quotes (Q56 default)', () => {
  it('prices the whole route through the stops, in order', async () => {
    const c = await makeCustomer(t);
    const res = await quote(c.token, [STOP_A, STOP_B]).expect(201);
    const q = res.body as Quote;

    const maps = new FakeMapsProvider();
    const legs = await Promise.all([
      maps.route(PICKUP, STOP_A),
      maps.route(STOP_A, STOP_B),
      maps.route(STOP_B, DROP),
    ]);
    const distance = legs.reduce((sum, l) => sum + l.distanceMeters, 0);
    const duration = legs.reduce((sum, l) => sum + l.durationSeconds, 0);
    expect(q).toMatchObject({
      stopCount: 2,
      freeWaitingMinutesPerStop: 3,
      distanceMeters: distance,
      durationSeconds: duration,
    });
    const bike = q.options.find((o) => o.vehicleType.code === 'BIKE');
    // Test zone bike rule: ₹20 base, ₹7/km, ₹1/min (fixtures).
    expect(bike?.fare).toEqual(
      calculateFare(
        {
          baseFarePaise: 2000,
          perKmPaise: 700,
          perMinutePaise: 100,
          minimumFarePaise: 0,
          surgeBps: 10_000,
        },
        distance,
        duration,
      ),
    );
    expect(bike?.waitingPerMinutePaise).toBe(100);

    const direct = (await quote(c.token).expect(201)).body as Quote;
    expect(direct.stopCount).toBe(0);
    expect(q.distanceMeters).toBeGreaterThan(direct.distanceMeters);
  });

  it('allows at most 3 stops, each inside the area we serve', async () => {
    const c = await makeCustomer(t);
    const four = await quote(c.token, [STOP_A, STOP_B, STOP_A, STOP_B]);
    expect(four.status).toBe(400);
    const outside = await quote(c.token, [STOP_A, { lng: 73.5, lat: 18.5 }]);
    expect(outside.status).toBe(400);
    expect(outside.body.error).toMatchObject({
      code: 'OUT_OF_SERVICE_AREA',
      message: 'Stop 2 is outside the area we serve',
    });
  });
});

describe('booking with stops', () => {
  it('saves the stops in order with the ride; a direct ride has none', async () => {
    const c = await makeCustomer(t);
    const q = (await quote(c.token, [STOP_A, STOP_B]).expect(201)).body as Quote;
    const ride = (await book(c.token, q).expect(201)).body as Ride;
    expect(ride.stops).toEqual([
      expect.objectContaining({
        seq: 1,
        type: 'STOP',
        lng: STOP_A.lng,
        lat: STOP_A.lat,
        address: 'Test stop A',
        status: 'PENDING',
        arrivedAt: null,
      }),
      expect.objectContaining({ seq: 2, lng: STOP_B.lng, lat: STOP_B.lat, address: null }),
    ]);
    expect(ride.estimatedDistanceMeters).toBe(q.distanceMeters);
    const again = await api().get(`/api/v1/rides/${ride.id}`).set(bearer(c.token)).expect(200);
    expect(again.body.stops).toHaveLength(2);

    const other = await makeCustomer(t);
    const direct = (await quote(other.token).expect(201)).body as Quote;
    const plain = (await book(other.token, direct).expect(201)).body as Ride;
    expect(plain.stops).toEqual([]);
  });

  it('tells the driver how many stops an offer has', async () => {
    const c = await makeCustomer(t);
    const q = (await quote(c.token, [STOP_A]).expect(201)).body as Quote;
    const ride = (await book(c.token, q).expect(201)).body as Ride;
    const d = await makeApprovedDriver(t);
    await goOnline(t, d, eastOfPickup(0.1)).expect(200);
    await createDispatchService({ pool: t.pool }).createOffersForRound(ride.id, 1, [
      { driverId: d.driverId, pickupDistanceMeters: 100 },
    ]);
    const offers = await api().get('/api/v1/drivers/me/offers').set(bearer(d.token)).expect(200);
    expect(offers.body.items).toEqual([expect.objectContaining({ rideId: ride.id, stopCount: 1 })]);
  });
});
