import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { LIMITS } from '../../config/limits.ts';
import { dbOf } from '../../db/client.ts';
import { withTransaction } from '../../shared/transaction.ts';
import { geoKey, lastSeenKey, offerKey, statusKey } from '../presence/keys.ts';
import { findRide } from '../rides/rides.repository.ts';
import { transitionRide } from '../rides/state-machine.ts';
import type { DispatchEvents, DispatchService } from './dispatch.service.ts';
import * as offers from './offers.repository.ts';

/** Timers for rounds. BullMQ in production (deterministic job ids dedupe); a fake in unit tests. */
export interface DispatchScheduler {
  /**
   * `cycle` = the ride's reassignment_count. A driver cancelling restarts the search at round 1 in a new cycle,
   * so job ids stay unique and a leftover timer from an earlier cycle is ignored.
   */
  startRound(rideId: string, round: number, cycle: number): Promise<void>;
  scheduleRoundTimeout(
    rideId: string,
    round: number,
    cycle: number,
    delayMs: number,
  ): Promise<void>;
  /** Everyone in the round has answered: run the timeout now instead of waiting. */
  fireRoundTimeoutNow(rideId: string, round: number, cycle: number): Promise<void>;
}

export interface DispatcherConfig {
  radiiKm: readonly number[];
  offerTtlSec: number;
  candidatesPerSearch: number;
  roundTimerSlackMs: number;
  freshSec: number;
  searchingMaxSec: number;
}

const defaultConfig: DispatcherConfig = {
  ...LIMITS.dispatch,
  freshSec: LIMITS.presence.freshSec,
  searchingMaxSec: LIMITS.watchdog.searchingMaxSec,
};

type SearchingRide = {
  id: string;
  customer_id: string;
  vehicle_type_id: string;
  vehicle_type_code: string;
  service_area_id: string;
  pickup_lng: number;
  pickup_lat: number;
};

export function createDispatcher(deps: {
  pool: Pool;
  redis: Redis;
  dispatch: DispatchService;
  scheduler: DispatchScheduler;
  events?: DispatchEvents;
  config?: Partial<DispatcherConfig>;
  log?: (msg: string, data: Record<string, unknown>) => void;
}) {
  const { pool, redis, dispatch, scheduler, events = {}, log = () => {} } = deps;
  const config = { ...defaultConfig, ...deps.config };
  const db = dbOf(pool);

  async function searchingRide(
    rideId: string,
    round: number,
    cycle: number,
  ): Promise<SearchingRide | undefined> {
    const { rows } = await db.execute<SearchingRide>(sql`
      SELECT r.id, r.customer_id, r.vehicle_type_id, vt.code AS vehicle_type_code, r.service_area_id,
             ST_X(r.pickup_location::geometry) AS pickup_lng, ST_Y(r.pickup_location::geometry) AS pickup_lat
      FROM rides r JOIN vehicle_types vt ON vt.id = r.vehicle_type_id
      WHERE r.id = ${rideId} AND r.ride_status = 'SEARCHING' AND r.search_round = ${round}
        AND r.reassignment_count = ${cycle}`);
    return rows[0];
  }

  /** Redis says nearby and alive; Postgres confirms eligibility (approved, unblocked, available, right vehicle). */
  async function candidates(ride: SearchingRide, radiusKm: number) {
    const hits = (await redis.geosearch(
      geoKey(ride.service_area_id, ride.vehicle_type_code),
      'FROMLONLAT',
      ride.pickup_lng,
      ride.pickup_lat,
      'BYRADIUS',
      radiusKm,
      'km',
      'ASC',
      'COUNT',
      config.candidatesPerSearch,
      'WITHDIST',
    )) as [string, string][];
    if (hits.length === 0) return [];
    const ids = hits.map(([id]) => id);
    const [seen, statuses, liveOffers] = await Promise.all([
      redis.zmscore(lastSeenKey(ride.service_area_id), ...ids),
      redis.mget(...ids.map(statusKey)),
      redis.mget(...ids.map(offerKey)),
    ]);
    const freshAfter = Math.floor(Date.now() / 1000) - config.freshSec;
    const alive = hits.filter(
      (_, i) =>
        Number(seen[i] ?? 0) >= freshAfter && statuses[i] === 'AVAILABLE' && liveOffers[i] === null,
    );
    if (alive.length === 0) return [];
    const { rows } = await db.execute<{ id: string }>(sql`
      SELECT d.id FROM drivers d
      JOIN users u ON u.id = d.user_id
      JOIN vehicles v ON v.id = d.active_vehicle_id
      WHERE d.id IN (${sql.join(
        alive.map(([id]) => sql`${id}`),
        sql`, `,
      )})
        AND d.verification_status = 'APPROVED' AND NOT u.is_blocked AND d.availability_status = 'AVAILABLE'
        AND d.user_id <> ${ride.customer_id}
        AND v.vehicle_type_id = ${ride.vehicle_type_id} AND v.verification_status = 'APPROVED' AND v.is_active
        -- Royal (Q84): re-checked at every round, because a driver's average can drop while online.
        AND (${ride.vehicle_type_code} <> ${LIMITS.royal.vehicleTypeCode}
             OR (d.rating_count >= ${LIMITS.royal.minRatedRides} AND d.average_rating >= ${LIMITS.royal.minDriverRating}))`);
    const eligible = new Set(rows.map((r) => r.id));
    // Keep Redis's nearest-first order.
    return alive
      .filter(([id]) => eligible.has(id))
      .map(([driverId, km]) => ({ driverId, pickupDistanceMeters: Math.round(Number(km) * 1000) }));
  }

  return {
    /** Plan §5.2 step 3. Does nothing if the ride left SEARCHING or moved to another round (loop rules B3). */
    async dispatchRound(
      rideId: string,
      round: number,
      cycle = 0,
    ): Promise<{ offered: number; skipped: boolean }> {
      const ride = await searchingRide(rideId, round, cycle);
      const radiusKm = config.radiiKm[round - 1];
      if (!ride || radiusKm === undefined) return { offered: 0, skipped: true };
      const found = await candidates(ride, radiusKm);
      const created = await dispatch.createOffersForRound(rideId, round, found);
      // The timer runs even when nobody was found, so drivers coming online can be picked next round.
      await scheduler.scheduleRoundTimeout(
        rideId,
        round,
        cycle,
        config.offerTtlSec * 1000 + config.roundTimerSlackMs,
      );
      return { offered: created.length, skipped: false };
    },

    /** Plan §5.2 step 4. Expire this round's offers, then widen the search or end with NO_DRIVER_FOUND. */
    async roundTimeout(
      rideId: string,
      round: number,
      cycle = 0,
    ): Promise<'next-round' | 'no-driver' | 'stale'> {
      const isLast = round >= config.radiiKm.length;
      const outcome = await withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const { rows } = await tx.execute<{ id: string }>(sql`
          SELECT id FROM rides WHERE id = ${rideId} AND ride_status = 'SEARCHING' AND search_round = ${round}
            AND reassignment_count = ${cycle} FOR UPDATE`);
        if (!rows[0]) return { kind: 'stale' as const, expired: [] as string[] };
        const expired = await offers.expirePendingOffers(tx, rideId); // rides → ride_requests
        if (!isLast) {
          await tx.execute(
            sql`UPDATE rides SET search_round = ${round + 1}, updated_at = NOW() WHERE id = ${rideId}`,
          );
          return { kind: 'next-round' as const, expired };
        }
        await transitionRide(tx, {
          rideId,
          from: ['SEARCHING'],
          to: 'NO_DRIVER_FOUND',
          actor: { kind: 'SYSTEM', userId: null },
          reason: 'All search rounds used',
        });
        return { kind: 'no-driver' as const, expired };
      });
      if (outcome.expired.length > 0) events.offersWithdrawn?.(rideId, outcome.expired);
      if (outcome.kind === 'next-round') await scheduler.startRound(rideId, round + 1, cycle);
      if (outcome.kind === 'no-driver') {
        const record = await findRide(db, rideId);
        if (record)
          events.rideChanged?.({
            ride: record.ride,
            customerId: record.customerId,
            driverId: null,
            previousDriverId: null,
          });
      }
      return outcome.kind;
    },

    /** Plan §5.2 step 5: when nobody in the round is left to answer, start the next round now. */
    async onOfferDeclined(rideId: string): Promise<void> {
      const record = await findRide(db, rideId);
      if (record?.ride.status !== 'SEARCHING') return;
      if ((await offers.countPendingOffers(db, rideId)) === 0) {
        await scheduler.fireRoundTimeoutNow(
          rideId,
          record.ride.searchRound,
          record.reassignmentCount,
        );
      }
    },

    /**
     * Loop rules B3, every minute. SEARCHING too long → NO_DRIVER_FOUND. Other states past their limits are
     * reported for admins and never auto-retried. At most 100 rides per run (B7).
     */
    async watchdog(): Promise<{ endedSearches: number; alerts: number }> {
      // Timed from when the ride last entered SEARCHING, not from booking: a scheduled ride or one re-searched
      // after a driver cancel starts a fresh search.
      const { rows: stuck } = await db.execute<{ id: string }>(sql`
        SELECT r.id FROM rides r
        CROSS JOIN LATERAL (
          SELECT max(h.created_at) AS since FROM ride_status_history h
          WHERE h.ride_id = r.id AND h.new_status = 'SEARCHING'
        ) s
        WHERE r.ride_status = 'SEARCHING'
          AND COALESCE(s.since, r.requested_at) < NOW() - make_interval(secs => ${config.searchingMaxSec})
        ORDER BY COALESCE(s.since, r.requested_at) LIMIT 100`);
      let endedSearches = 0;
      for (const { id } of stuck) {
        const result = await withTransaction(pool, async (client) => {
          const tx = dbOf(client);
          const changed = await transitionRide(tx, {
            rideId: id,
            from: ['SEARCHING'],
            to: 'NO_DRIVER_FOUND',
            actor: { kind: 'SYSTEM', userId: null },
            reason: 'Watchdog: searching too long',
          });
          return changed ? offers.expirePendingOffers(tx, id) : null;
        });
        if (result === null) continue;
        endedSearches++;
        if (result.length > 0) events.offersWithdrawn?.(id, result);
        const record = await findRide(db, id);
        if (record)
          events.rideChanged?.({
            ride: record.ride,
            customerId: record.customerId,
            driverId: null,
            previousDriverId: null,
          });
      }
      const limits = LIMITS.watchdog.alertAfterSec;
      const { rows: late } = await db.execute<{ id: string; ride_status: string }>(sql`
        SELECT id, ride_status FROM rides
        WHERE (ride_status IN ('ACCEPTED', 'DRIVER_ARRIVING') AND updated_at < NOW() - make_interval(secs => ${limits.ACCEPTED}))
           OR (ride_status = 'DRIVER_ARRIVED' AND updated_at < NOW() - make_interval(secs => ${limits.DRIVER_ARRIVED}))
           OR (ride_status = 'IN_PROGRESS' AND updated_at < NOW() - make_interval(secs => ${limits.IN_PROGRESS}))
        LIMIT 100`);
      for (const r of late)
        log('ride stuck past its limit (needs an admin)', { rideId: r.id, status: r.ride_status });
      return { endedSearches, alerts: late.length };
    },
  };
}

export type Dispatcher = ReturnType<typeof createDispatcher>;
