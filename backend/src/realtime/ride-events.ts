import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { isTerminalRideStatus } from '@taskerrr/shared-types';
import { LIMITS } from '../config/limits.ts';
import { dbOf } from '../db/client.ts';
import type { DispatchEvents } from '../modules/dispatch/dispatch.service.ts';
import type { DispatchScheduler, Dispatcher } from '../modules/dispatch/dispatcher.ts';
import { pendingOffersForDriver } from '../modules/dispatch/offers.repository.ts';
import { activeRideKey, offerKey, statusKey } from '../modules/presence/keys.ts';
import type { RealtimePublisher } from './publisher.ts';

/**
 * After-commit side effects (AI rule R-31): Redis mirrors of driver state and realtime messages.
 * They never fail the request that triggered them; problems are logged, and clients re-fetch over REST (R-53).
 */
export function createRideEvents(deps: {
  pool: Pool;
  redis: Redis;
  publisher: RealtimePublisher;
  scheduler: DispatchScheduler;
  getDispatcher: () => Dispatcher | null;
  offerTtlSec?: number;
  log?: (msg: string, data: Record<string, unknown>) => void;
}): DispatchEvents {
  const {
    pool,
    redis,
    publisher,
    scheduler,
    getDispatcher,
    offerTtlSec = LIMITS.dispatch.offerTtlSec,
    log = () => {},
  } = deps;
  const db = dbOf(pool);
  const safely = (what: string, work: () => Promise<unknown>) => {
    void work().catch((err: unknown) => log(`${what} failed`, { err: String(err) }));
  };

  return {
    rideSearching: (rideId) => safely('start dispatch', () => scheduler.startRound(rideId, 1)),

    rideChanged: ({ ride, customerId, driverId, previousDriverId }) =>
      safely('ride changed', async () => {
        await publisher.publish(`user:${customerId}`, 'ride:status', ride);
        for (const d of new Set(
          [driverId, previousDriverId].filter((x): x is string => x !== null),
        )) {
          await publisher.publish(`driver:${d}`, 'ride:status', ride);
        }
        if (ride.status === 'ACCEPTED' && driverId) {
          await redis
            .multi()
            .set(statusKey(driverId), 'BUSY', 'EX', LIMITS.presence.staleSec)
            .set(
              activeRideKey(driverId),
              JSON.stringify({ rideId: ride.id, customerId }),
              'EX',
              LIMITS.presence.onlineMarkerTtlSec,
            )
            .del(offerKey(driverId))
            .exec();
        }
        if (isTerminalRideStatus(ride.status) || previousDriverId) {
          for (const d of [driverId, previousDriverId]) {
            if (!d) continue;
            // XX: only refresh a driver who is still online.
            await redis.multi().set(statusKey(d), 'AVAILABLE', 'XX').del(activeRideKey(d)).exec();
          }
        }
      }),

    offersCreated: (rideId, driverIds) =>
      safely('offers created', async () => {
        for (const d of driverIds) {
          await redis.set(offerKey(d), rideId, 'EX', offerTtlSec);
          const offer = (await pendingOffersForDriver(db, d)).find((o) => o.rideId === rideId);
          if (offer) await publisher.publish(`driver:${d}`, 'ride:offer', offer);
        }
      }),

    offersWithdrawn: (rideId, driverIds) =>
      safely('offers withdrawn', async () => {
        for (const d of driverIds) {
          await redis.del(offerKey(d));
          await publisher.publish(`driver:${d}`, 'ride:offer_withdrawn', { rideId });
        }
      }),

    offerDeclined: (rideId, driverId) =>
      safely('offer declined', async () => {
        await redis.del(offerKey(driverId));
        await getDispatcher()?.onOfferDeclined(rideId);
      }),
  };
}
