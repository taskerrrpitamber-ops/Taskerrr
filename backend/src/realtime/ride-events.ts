import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { DRIVER_ACTIVE_RIDE_STATUSES, isTerminalRideStatus } from '@taskerrr/shared-types';
import { LIMITS } from '../config/limits.ts';
import { dbOf } from '../db/client.ts';
import type { DispatchEvents } from '../modules/dispatch/dispatch.service.ts';
import type { DispatchScheduler, Dispatcher } from '../modules/dispatch/dispatcher.ts';
import type { NotificationsService } from '../modules/notifications/notifications.service.ts';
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
  /** In-app notification + push for the key events (Phase 7); left out, nothing is notified. */
  notifications?: NotificationsService;
  offerTtlSec?: number;
  log?: (msg: string, data: Record<string, unknown>) => void;
}): DispatchEvents {
  const {
    pool,
    redis,
    publisher,
    scheduler,
    getDispatcher,
    notifications,
    offerTtlSec = LIMITS.dispatch.offerTtlSec,
    log = () => {},
  } = deps;
  const db = dbOf(pool);
  const safely = (what: string, work: () => Promise<unknown>) => {
    void work().catch((err: unknown) => log(`${what} failed`, { err: String(err) }));
  };

  return {
    rideSearching: (rideId, cycle = 0) =>
      safely('start dispatch', () => scheduler.startRound(rideId, 1, cycle)),

    rideChanged: ({ ride, customerId, driverId, previousDriverId }) => {
      if (notifications)
        safely('ride notification', () => notifications.rideChanged(ride, customerId));
      safely('ride changed', async () => {
        await publisher.publish(`user:${customerId}`, 'ride:status', ride);
        for (const d of new Set(
          [driverId, previousDriverId].filter((x): x is string => x !== null),
        )) {
          await publisher.publish(`driver:${d}`, 'ride:status', ride);
        }
        if (driverId && DRIVER_ACTIVE_RIDE_STATUSES.some((s) => s === ride.status)) {
          // Keep the ride's status here so location updates know when to record the trip path.
          const tx = redis
            .multi()
            .set(
              activeRideKey(driverId),
              JSON.stringify({ rideId: ride.id, customerId, status: ride.status }),
              'EX',
              LIMITS.presence.onlineMarkerTtlSec,
            );
          if (ride.status === 'ACCEPTED')
            tx.set(statusKey(driverId), 'BUSY', 'EX', LIMITS.presence.staleSec).del(
              offerKey(driverId),
            );
          await tx.exec();
        }
        if (isTerminalRideStatus(ride.status) || previousDriverId) {
          for (const d of [driverId, previousDriverId]) {
            if (!d) continue;
            // XX: only refresh a driver who is still online.
            await redis.multi().set(statusKey(d), 'AVAILABLE', 'XX').del(activeRideKey(d)).exec();
          }
        }
      });
    },

    offersCreated: (rideId, driverIds) =>
      safely('offers created', async () => {
        for (const d of driverIds) {
          await redis.set(offerKey(d), rideId, 'EX', offerTtlSec);
          const offer = (await pendingOffersForDriver(db, d)).find((o) => o.rideId === rideId);
          if (!offer) continue;
          await publisher.publish(`driver:${d}`, 'ride:offer', offer);
          if (notifications)
            safely('offer notification', () => notifications.offerCreated(d, offer));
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
