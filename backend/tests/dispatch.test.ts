import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { io as connect, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createQueueConnection } from '../src/config/redis.ts';
import { dbOf } from '../src/db/client.ts';
import { createDispatchService } from '../src/modules/dispatch/dispatch.service.ts';
import {
  createDispatcher,
  type DispatchScheduler,
  type Dispatcher,
  type DispatcherConfig,
} from '../src/modules/dispatch/dispatcher.ts';
import { findDriverForDispatch } from '../src/modules/drivers/drivers.repository.ts';
import { geoKey, lastSeenKey } from '../src/modules/presence/keys.ts';
import { createPresenceService } from '../src/modules/presence/presence.service.ts';
import { findServiceAreaAt } from '../src/modules/pricing/pricing.repository.ts';
import { createRideEvents } from '../src/realtime/ride-events.ts';
import { attachSocketServer } from '../src/realtime/socket.ts';
import { createBullScheduler, dispatchProcessor } from '../src/workers/dispatch-queue.ts';
import {
  bookRide,
  createZone,
  eastOfPickup,
  goOnline,
  makeApprovedDriver,
  makeCustomer,
  PICKUP,
} from './fixtures.ts';
import { bearer, makeTestApp, testEnv } from './helpers.ts';

const t = makeTestApp();
const api = () => request(t.app);
let zoneId: string;
beforeAll(async () => {
  await createZone(t);
  // Other test files may have created an identical zone earlier in the run: use the one the server picks.
  zoneId = ((await findServiceAreaAt(dbOf(t.pool), PICKUP.lng, PICKUP.lat)) as { id: string }).id;
});
afterAll(() => t.close());

/** Records timers instead of running them; tests drive rounds by hand. */
function fakeScheduler() {
  const calls: string[] = [];
  const scheduler: DispatchScheduler = {
    startRound: async (rideId, round, cycle) =>
      void calls.push(`start:${rideId}:${round}:${cycle}`),
    scheduleRoundTimeout: async (rideId, round, cycle) =>
      void calls.push(`timeout:${rideId}:${round}:${cycle}`),
    fireRoundTimeoutNow: async (rideId, round, cycle) =>
      void calls.push(`fire:${rideId}:${round}:${cycle}`),
  };
  return { calls, scheduler };
}

function makeDispatcher(
  scheduler: DispatchScheduler,
  config?: Partial<DispatcherConfig>,
): Dispatcher {
  const dispatch = createDispatchService({ pool: t.pool });
  return createDispatcher({ pool: t.pool, redis: t.redis, dispatch, scheduler, config });
}

async function offerDriverIds(rideId: string, status = 'PENDING') {
  const { rows } = await t.pool.query(
    'SELECT driver_id FROM ride_requests WHERE ride_id = $1 AND status = $2 ORDER BY pickup_distance_m',
    [rideId, status],
  );
  return rows.map((r) => r.driver_id as string);
}

async function onlineDriverAt(km: number, vehicleTypeCode = 'BIKE') {
  const d = await makeApprovedDriver(t, vehicleTypeCode);
  await goOnline(t, d, eastOfPickup(km)).expect(200);
  return d;
}

/** Bounded wait for async after-commit effects (never an unbounded loop, loop rules A4). */
async function eventually<T>(
  check: () => Promise<T | undefined | false>,
  timeoutMs = 5000,
): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (let i = 0; i < 200 && Date.now() < until; i++) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('condition not met in time');
}

describe('going online (APP_PERMISSIONS.md §4, plan §5.4)', () => {
  it('needs a finished sign-up, a usable vehicle and a location inside a zone', async () => {
    const d = await makeApprovedDriver(t);
    await t.pool.query(
      "UPDATE driver_documents SET verification_status = 'EXPIRED' WHERE driver_id = $1 AND document_type = 'DRIVING_LICENCE'",
      [d.driverId],
    );
    const blocked = await goOnline(t, d, PICKUP).expect(409);
    expect(blocked.body.error.details.blockers).toContainEqual({
      code: 'DOCUMENT_NOT_APPROVED',
      documentType: 'DRIVING_LICENCE',
      status: 'EXPIRED',
    });

    const ok = await makeApprovedDriver(t);
    await goOnline(t, ok, { lng: 77.59, lat: 12.97 }).expect(400);
    const res = await goOnline(t, ok, PICKUP).expect(200);
    expect(res.body).toEqual({ online: true, availability: 'AVAILABLE', vehicleId: ok.vehicleId });
    expect(await t.redis.geopos(geoKey(zoneId, 'BIKE'), ok.driverId)).not.toEqual([null]);
  });

  it('drops out-of-order and impossible location updates (loop rules C)', async () => {
    const d = await onlineDriverAt(0.5);
    const now = Date.now() + 1000;
    const send = (body: object) =>
      api().post('/api/v1/drivers/me/location').set(bearer(d.token)).send(body).expect(200);
    expect((await send({ ...eastOfPickup(0.6), ts: now })).body).toEqual({ accepted: true });
    expect((await send({ ...eastOfPickup(0.7), ts: now - 500 })).body).toEqual({
      accepted: false,
      reason: 'OUT_OF_ORDER',
    });
    expect((await send({ ...eastOfPickup(30), ts: now + 3000 })).body).toEqual({
      accepted: false,
      reason: 'IMPOSSIBLE_JUMP',
    });
  });

  it('going offline removes the driver from the search; a driver on a ride cannot go offline', async () => {
    const d = await onlineDriverAt(0.4);
    await api().post('/api/v1/drivers/me/offline').set(bearer(d.token)).expect(200);
    expect(await t.redis.geopos(geoKey(zoneId, 'BIKE'), d.driverId)).toEqual([null]);
    await t.pool.query("UPDATE drivers SET availability_status = 'BUSY' WHERE id = $1", [
      d.driverId,
    ]);
    await api().post('/api/v1/drivers/me/offline').set(bearer(d.token)).expect(409);
  });

  it('customers cannot use presence routes', async () => {
    const c = await makeCustomer(t);
    await api()
      .post('/api/v1/drivers/me/online')
      .set(bearer(c.token))
      .send({ vehicleId: crypto.randomUUID(), ...PICKUP })
      .expect(403);
  });
});

describe('dispatch rounds (plan §5.2, loop rules B3)', () => {
  it('offers round 1 to the nearest eligible drivers within 3 km, nearest first', async () => {
    await t.redis.del(geoKey(zoneId, 'BIKE'), geoKey(zoneId, 'AUTO')); // isolate from earlier tests
    const near = await onlineDriverAt(0.5);
    const mid = await onlineDriverAt(2);
    const far = await onlineDriverAt(4);
    const auto = await onlineDriverAt(0.3, 'AUTO');
    const stale = await onlineDriverAt(0.2);
    await t.redis.zadd(lastSeenKey(zoneId), Math.floor(Date.now() / 1000) - 60, stale.driverId);

    const c = await makeCustomer(t);
    const { ride } = await bookRide(t, c.token);
    const { calls, scheduler } = fakeScheduler();
    const dispatcher = makeDispatcher(scheduler);

    expect(await dispatcher.dispatchRound(ride.id, 1)).toEqual({ offered: 2, skipped: false });
    expect(await offerDriverIds(ride.id)).toEqual([near.driverId, mid.driverId]);
    expect(calls).toEqual([`timeout:${ride.id}:1:0`]);
    void far;
    void auto;
  });

  it('widens the search each round, never re-offers, and ends with NO_DRIVER_FOUND', async () => {
    await t.redis.del(geoKey(zoneId, 'BIKE'));
    const near = await onlineDriverAt(1);
    const far = await onlineDriverAt(4.5);
    const c = await makeCustomer(t);
    const { ride } = await bookRide(t, c.token);
    const { calls, scheduler } = fakeScheduler();
    const dispatcher = makeDispatcher(scheduler);

    await dispatcher.dispatchRound(ride.id, 1);
    expect(await offerDriverIds(ride.id)).toEqual([near.driverId]);
    // Duplicate or late calls do nothing.
    expect(await dispatcher.dispatchRound(ride.id, 2)).toMatchObject({ skipped: true });

    expect(await dispatcher.roundTimeout(ride.id, 1)).toBe('next-round');
    expect(await offerDriverIds(ride.id, 'EXPIRED')).toEqual([near.driverId]);
    expect(calls).toContain(`start:${ride.id}:2:0`);
    expect(await dispatcher.roundTimeout(ride.id, 1)).toBe('stale');

    await dispatcher.dispatchRound(ride.id, 2); // 5 km: the far driver now, the near one is never asked again
    expect(await offerDriverIds(ride.id)).toEqual([far.driverId]);
    expect(await dispatcher.roundTimeout(ride.id, 2)).toBe('next-round');
    await dispatcher.dispatchRound(ride.id, 3);
    expect(await dispatcher.roundTimeout(ride.id, 3)).toBe('no-driver');

    const after = await api().get(`/api/v1/rides/${ride.id}`).set(bearer(c.token)).expect(200);
    expect(after.body.status).toBe('NO_DRIVER_FOUND');
  });

  it('starts the next round at once when every driver in the round declines', async () => {
    await t.redis.del(geoKey(zoneId, 'BIKE'));
    const d = await onlineDriverAt(1);
    const c = await makeCustomer(t);
    const { ride } = await bookRide(t, c.token);
    const { calls, scheduler } = fakeScheduler();
    const dispatcher = makeDispatcher(scheduler);
    await dispatcher.dispatchRound(ride.id, 1);
    const offers = await api().get('/api/v1/drivers/me/offers').set(bearer(d.token)).expect(200);
    await api()
      .post(`/api/v1/drivers/me/offers/${offers.body.items[0].offerId}/decline`)
      .set(bearer(d.token))
      .expect(204);
    await dispatcher.onOfferDeclined(ride.id);
    expect(calls).toContain(`fire:${ride.id}:1:0`);
  });

  it('the watchdog ends searches older than 3 minutes, timed from when the search started', async () => {
    const c = await makeCustomer(t);
    const { ride } = await bookRide(t, c.token);
    const status = async () =>
      (await t.pool.query('SELECT ride_status FROM rides WHERE id = $1', [ride.id])).rows[0]
        .ride_status;
    // Booked long ago (a scheduled ride, or a re-search after a driver cancel) is not a long search.
    await t.pool.query(
      "UPDATE rides SET requested_at = NOW() - INTERVAL '4 minutes' WHERE id = $1",
      [ride.id],
    );
    await makeDispatcher(fakeScheduler().scheduler).watchdog();
    expect(await status()).toBe('SEARCHING');
    // History rows are append-only, so their time can't be moved back: a 1 s limit stands in for 3 minutes.
    await new Promise((r) => setTimeout(r, 1_100));
    const result = await makeDispatcher(fakeScheduler().scheduler, {
      searchingMaxSec: 1,
    }).watchdog();
    expect(result.endedSearches).toBeGreaterThanOrEqual(1);
    expect(await status()).toBe('NO_DRIVER_FOUND');
  });
});

describe('presence sweep', () => {
  it('drops silent drivers from search after 30 s and sets them OFFLINE after 10 minutes', async () => {
    const quiet = await onlineDriverAt(0.8);
    const gone = await onlineDriverAt(0.9);
    const now = Math.floor(Date.now() / 1000);
    await t.redis.zadd(lastSeenKey(zoneId), now - 45, quiet.driverId, now - 700, gone.driverId);
    const presence = createPresenceService({
      pool: t.pool,
      redis: t.redis,
      publisher: t.publisher,
    });
    await presence.sweep();
    expect(await t.redis.geopos(geoKey(zoneId, 'BIKE'), quiet.driverId)).toEqual([null]);
    const db = dbOf(t.pool);
    expect((await findDriverForDispatch(db, quiet.userId))?.availabilityStatus).toBe('AVAILABLE');
    expect((await findDriverForDispatch(db, gone.userId))?.availabilityStatus).toBe('OFFLINE');
  });
});

describe('realtime and the real queue', () => {
  it('delivers the offer to the driver and the acceptance to the customer over sockets', async () => {
    await t.redis.del(geoKey(zoneId, 'BIKE'));
    const httpServer = createServer();
    const subscriber = new Redis(testEnv.REDIS_URL);
    const io = attachSocketServer(httpServer, {
      tokens: t.tokens,
      corsOrigins: [],
      subscriber,
      resolveDriverId: async (userId) =>
        (await findDriverForDispatch(dbOf(t.pool), userId))?.id ?? null,
    });
    await new Promise<void>((r) => httpServer.listen(0, r));
    const url = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
    const sockets: Socket[] = [];
    const open = (token: string) =>
      new Promise<Socket>((resolve, reject) => {
        const s = connect(url, { auth: { token }, transports: ['websocket'], reconnection: false });
        sockets.push(s);
        s.on('connect', () => resolve(s));
        s.on('connect_error', reject);
      });
    try {
      const d = await onlineDriverAt(0.6);
      const c = await makeCustomer(t);
      const [driverSocket, customerSocket] = [await open(d.token), await open(c.token)];
      const { scheduler } = fakeScheduler();
      let dispatcher: Dispatcher | null = null;
      const events = createRideEvents({
        pool: t.pool,
        redis: t.redis,
        publisher: t.publisher,
        scheduler,
        getDispatcher: () => dispatcher,
      });
      dispatcher = createDispatcher({
        pool: t.pool,
        redis: t.redis,
        dispatch: createDispatchService({ pool: t.pool, events }),
        scheduler,
        events,
      });

      const { ride } = await bookRide(t, c.token);
      const gotOffer = new Promise<{ offerId: string; rideId: string }>((r) =>
        driverSocket.once('ride:offer', r),
      );
      await dispatcher.dispatchRound(ride.id, 1);
      const offer = await gotOffer;
      expect(offer.rideId).toBe(ride.id);

      const gotStatus = new Promise<{ status: string; statusVersion: number }>((r) =>
        customerSocket.once('ride:status', r),
      );
      await createDispatchService({ pool: t.pool, events }).acceptOffer(d.userId, offer.offerId);
      expect(await gotStatus).toMatchObject({ status: 'ACCEPTED', statusVersion: 3 });
      // Redis now knows the driver is busy and on this ride.
      expect(
        await eventually(async () => (await t.redis.get(`driver:${d.driverId}:status`)) === 'BUSY'),
      ).toBe(true);
    } finally {
      sockets.forEach((s) => s.close());
      await io.close();
      subscriber.disconnect();
    }
  });

  it('runs rounds through BullMQ end to end and finishes with NO_DRIVER_FOUND when nobody is around', async () => {
    const connection = createQueueConnection(testEnv.REDIS_URL);
    const queueName = `dispatch-test-${crypto.randomUUID()}`;
    const queue = new Queue(queueName, { connection });
    const scheduler = createBullScheduler(queue);
    const dispatch = createDispatchService({
      pool: t.pool,
      config: { offerTtlSec: 1, driversPerRound: 5 },
    });
    const dispatcher = createDispatcher({
      pool: t.pool,
      redis: t.redis,
      dispatch,
      scheduler,
      config: { radiiKm: [1, 2], offerTtlSec: 1, roundTimerSlackMs: 100 },
    });
    const worker = new Worker(queueName, dispatchProcessor(dispatcher), { connection });
    try {
      await t.redis.del(geoKey(zoneId, 'BIKE'));
      const c = await makeCustomer(t);
      const { ride } = await bookRide(t, c.token);
      await scheduler.startRound(ride.id, 1, 0);
      await scheduler.startRound(ride.id, 1, 0); // duplicate start: same job id, ignored
      const status = await eventually(async () => {
        const { rows } = await t.pool.query('SELECT ride_status FROM rides WHERE id = $1', [
          ride.id,
        ]);
        return rows[0].ride_status === 'NO_DRIVER_FOUND' ? rows[0].ride_status : undefined;
      }, 10_000);
      expect(status).toBe('NO_DRIVER_FOUND');
      const { rows } = await t.pool.query(
        'SELECT new_status FROM ride_status_history WHERE ride_id = $1 ORDER BY status_version',
        [ride.id],
      );
      expect(rows.map((r) => r.new_status)).toEqual(['REQUESTED', 'SEARCHING', 'NO_DRIVER_FOUND']);
    } finally {
      await worker.close();
      await queue.obliterate({ force: true });
      await queue.close();
      connection.disconnect();
    }
  }, 20_000);
});
