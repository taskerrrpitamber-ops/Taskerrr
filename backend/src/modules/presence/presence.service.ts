import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import type { LocationAck, LocationUpdate, PresenceState } from '@taskerrr/shared-types';
import { LIMITS } from '../../config/limits.ts';
import { dbOf } from '../../db/client.ts';
import { AppError } from '../../shared/errors.ts';
import { withTransaction } from '../../shared/transaction.ts';
import * as driversRepo from '../drivers/drivers.repository.ts';
import { isUsableVehicle, onlineBlockers } from '../drivers/policies.ts';
import { straightLineMeters } from '../maps/maps.ts';
import { findServiceAreaAt } from '../pricing/pricing.repository.ts';
import { findActiveRideForCustomer } from '../rides/rides.repository.ts';
import type { RealtimePublisher } from '../../realtime/publisher.ts';
import {
  activeRideKey,
  geoKey,
  lastSeenKey,
  locationKey,
  presenceKey,
  ridePathKey,
  statusKey,
  type PresenceMarker,
} from './keys.ts';

export function createPresenceService(deps: {
  pool: Pool;
  redis: Redis;
  publisher: RealtimePublisher;
}) {
  const { pool, redis, publisher } = deps;
  const db = dbOf(pool);
  const P = LIMITS.presence;

  async function marker(userId: string): Promise<PresenceMarker | null> {
    const raw = await redis.get(presenceKey(userId));
    return raw ? (JSON.parse(raw) as PresenceMarker) : null;
  }

  /** Writes the live position. Postgres is never touched per update (plan §5.4). */
  /**
   * `ts` is the PHONE's clock. Going online passes 0 (no device time yet), so ordering checks only ever compare
   * one phone's timestamps with each other — a phone clock behind the server can't get every update dropped.
   */
  async function writeLive(
    m: PresenceMarker,
    availability: 'AVAILABLE' | 'BUSY',
    lng: number,
    lat: number,
    ts: number,
  ) {
    await redis
      .multi()
      .geoadd(geoKey(m.areaId, m.vehicleTypeCode), lng, lat, m.driverId)
      .zadd(lastSeenKey(m.areaId), Math.floor(Date.now() / 1000), m.driverId)
      .hset(locationKey(m.driverId), { lng, lat, ts })
      .expire(locationKey(m.driverId), P.staleSec)
      .set(statusKey(m.driverId), availability, 'EX', P.staleSec)
      .exec();
  }

  return {
    /** APP_PERMISSIONS.md §4 "may go online", including the live checks (zone, not riding as a customer). */
    async goOnline(
      userId: string,
      input: { vehicleId: string; lng: number; lat: number },
    ): Promise<PresenceState> {
      const driver = await driversRepo.findDriverByUser(db, userId);
      if (!driver) throw new AppError('NOT_FOUND', 'You are not a driver');
      const [vehicles, documents] = await Promise.all([
        driversRepo.listVehicles(db, driver.id),
        driversRepo.latestDocuments(db, driver.id),
      ]);
      const blockers = onlineBlockers({
        isBlocked: driver.isBlocked,
        verificationStatus: driver.verificationStatus,
        vehicles,
        documents,
      });
      if (blockers.length > 0)
        throw new AppError('INVALID_STATE', 'Finish your sign-up before going online', {
          blockers,
        });
      const vehicle = vehicles.find((v) => v.id === input.vehicleId);
      if (!vehicle || !isUsableVehicle(vehicle, documents)) {
        throw new AppError('INVALID_STATE', 'This vehicle is not approved for driving');
      }
      if (
        vehicle.vehicleType.code === LIMITS.royal.vehicleTypeCode &&
        !(await driversRepo.meetsRoyalStandard(db, driver.id))
      )
        throw new AppError(
          'INVALID_STATE',
          `Royal is for drivers with ${LIMITS.royal.minDriverRating} stars or more over ${LIMITS.royal.minRatedRides} rated rides. You can go online with another vehicle meanwhile.`,
        );
      const area = await findServiceAreaAt(db, input.lng, input.lat);
      if (!area)
        throw new AppError('OUT_OF_SERVICE_AREA', 'You are outside the area Taskerrr serves');
      if (await findActiveRideForCustomer(db, userId)) {
        throw new AppError('CONFLICT', 'Finish your own ride as a customer before going online');
      }

      const availability = await withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const locked = await driversRepo.findDriverForDispatchLocked(tx, driver.id);
        if (locked.availabilityStatus === 'BUSY') {
          // Reconnecting during a ride: stay BUSY, and the vehicle can't change mid-ride.
          if (locked.activeVehicleId !== input.vehicleId)
            throw new AppError('CONFLICT', 'You are on a ride with another vehicle');
          return 'BUSY' as const;
        }
        await tx.execute(sql`
          UPDATE drivers SET availability_status = 'AVAILABLE', active_vehicle_id = ${input.vehicleId}, updated_at = NOW()
          WHERE id = ${driver.id}`);
        return 'AVAILABLE' as const;
      });

      const m: PresenceMarker = {
        driverId: driver.id,
        areaId: area.id,
        vehicleTypeCode: vehicle.vehicleType.code,
      };
      await redis.set(presenceKey(userId), JSON.stringify(m), 'EX', P.onlineMarkerTtlSec);
      await writeLive(m, availability, input.lng, input.lat, 0);
      return { online: true, availability, vehicleId: input.vehicleId };
    },

    async goOffline(userId: string): Promise<PresenceState> {
      const driver = await driversRepo.findDriverByUser(db, userId);
      if (!driver) throw new AppError('NOT_FOUND', 'You are not a driver');
      await withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const locked = await driversRepo.findDriverForDispatchLocked(tx, driver.id);
        if (locked.availabilityStatus === 'BUSY')
          throw new AppError('INVALID_STATE', 'Finish your current ride first');
        await driversRepo.setAvailability(tx, driver.id, 'OFFLINE');
      });
      const m = await marker(userId);
      if (m) {
        await redis
          .multi()
          .zrem(geoKey(m.areaId, m.vehicleTypeCode), m.driverId)
          .zrem(lastSeenKey(m.areaId), m.driverId)
          .del(presenceKey(userId), statusKey(m.driverId), locationKey(m.driverId))
          .exec();
      }
      return { online: false, availability: 'OFFLINE', vehicleId: null };
    },

    /** Heartbeat + position every ~3 s (plan §5.4). Out-of-order and impossible updates are dropped (loop rules C). */
    async updateLocation(userId: string, update: LocationUpdate): Promise<LocationAck> {
      const m = await marker(userId);
      if (!m) throw new AppError('INVALID_STATE', 'Go online first');
      const last = await redis.hgetall(locationKey(m.driverId));
      if (last.ts && Number(last.ts) > 0) {
        const lastTs = Number(last.ts);
        if (update.ts <= lastTs) return { accepted: false, reason: 'OUT_OF_ORDER' };
        const hours = (update.ts - lastTs) / 3_600_000;
        const km =
          straightLineMeters({ lng: Number(last.lng), lat: Number(last.lat) }, update) / 1000;
        if (km / hours > P.maxSpeedKmh) return { accepted: false, reason: 'IMPOSSIBLE_JUMP' };
      }
      let availability = (await redis.get(statusKey(m.driverId))) as 'AVAILABLE' | 'BUSY' | null;
      if (!availability) {
        // The short-lived status key expired during a gap: ask Postgres once.
        const d = await driversRepo.findDriverForDispatchLocked(db, m.driverId, false);
        if (d.availabilityStatus === 'OFFLINE') {
          await redis.del(presenceKey(userId));
          throw new AppError('INVALID_STATE', 'Go online first');
        }
        availability = d.availabilityStatus;
      }
      await writeLive(m, availability, update.lng, update.lat, update.ts);
      await redis.expire(presenceKey(userId), P.onlineMarkerTtlSec);

      // On a ride: stream to the customer, at most every 2 s (plan §5.4).
      const active = await redis.get(activeRideKey(m.driverId));
      const onRide = active
        ? (JSON.parse(active) as { rideId: string; customerId: string; status?: string })
        : null;
      // During the trip, keep every accepted point for the actual distance (plan §5.4), capped (loop rules B7).
      if (onRide?.status === 'IN_PROGRESS') {
        const key = ridePathKey(onRide.rideId);
        await redis
          .multi()
          .rpush(key, `${update.lng},${update.lat},${update.ts}`)
          .ltrim(key, -LIMITS.trip.pathMaxPoints, -1)
          .expire(key, LIMITS.trip.pathTtlSec)
          .exec();
      }
      if (onRide && (await redis.set(`throttle:loc:${m.driverId}`, '1', 'PX', 2000, 'NX'))) {
        const { rideId, customerId } = onRide;
        // Only the ride's customer receives it (APP_PERMISSIONS.md §6).
        await publisher.publish(`user:${customerId}`, 'driver:location', {
          rideId,
          lng: update.lng,
          lat: update.lat,
          ts: update.ts,
        });
      }
      return { accepted: true };
    },

    /**
     * Every 30 s (worker). Bounded loops only (loop rules B7):
     * - heartbeat older than 30 s → removed from the nearby search;
     * - older than 10 min → OFFLINE in Postgres, unless on a ride (then an alert).
     */
    async sweep(log: (msg: string, data: Record<string, unknown>) => void = () => {}) {
      const now = Math.floor(Date.now() / 1000);
      let removed = 0;
      let wentOffline = 0;
      let cursor = '0';
      for (let page = 0; page < 1000; page++) {
        const [next, keys] = await redis.scan(cursor, 'MATCH', 'drivers:lastseen:*', 'COUNT', 100);
        for (const key of keys) {
          const areaId = key.slice('drivers:lastseen:'.length);
          const stale = await redis.zrangebyscore(key, '-inf', now - P.staleSec, 'LIMIT', 0, 500);
          if (stale.length > 0) {
            const geoKeys: string[] = [];
            let geoCursor = '0';
            for (let i = 0; i < 100; i++) {
              const [n, found] = await redis.scan(
                geoCursor,
                'MATCH',
                `drivers:geo:${areaId}:*`,
                'COUNT',
                100,
              );
              geoKeys.push(...found);
              geoCursor = n;
              if (geoCursor === '0') break;
            }
            for (const g of geoKeys) removed += await redis.zrem(g, ...stale);
          }
          const dead = await redis.zrangebyscore(
            key,
            '-inf',
            now - P.offlineAfterSec,
            'LIMIT',
            0,
            500,
          );
          for (const driverId of dead) {
            const offline = await driversRepo.setAvailability(db, driverId, 'OFFLINE', 'AVAILABLE');
            if (offline) wentOffline++;
            else log('driver silent for 10 minutes while busy', { driverId });
            await redis.zrem(key, driverId);
          }
        }
        cursor = next;
        if (cursor === '0') break;
      }
      return { removed, wentOffline };
    },

    async state(userId: string): Promise<PresenceState> {
      const driver = await driversRepo.findDriverForDispatch(db, userId);
      if (!driver) throw new AppError('NOT_FOUND', 'You are not a driver');
      return {
        online: driver.availabilityStatus !== 'OFFLINE',
        availability: driver.availabilityStatus,
        vehicleId: driver.activeVehicleId,
      };
    },
  };
}

export type PresenceService = ReturnType<typeof createPresenceService>;
