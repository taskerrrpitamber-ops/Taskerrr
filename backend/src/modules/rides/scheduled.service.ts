import { sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { LIMITS } from '../../config/limits.ts';
import { dbOf } from '../../db/client.ts';
import { isUniqueViolation, pgConstraint } from '../../shared/pg-errors.ts';
import { withTransaction } from '../../shared/transaction.ts';
import * as repo from './rides.repository.ts';
import type { RideEvents } from './rides.service.ts';
import { transitionRide } from './state-machine.ts';

const SYSTEM = { kind: 'SYSTEM', userId: null } as const;

export interface ScheduledConfig {
  searchLeadSec: number;
  giveUpAfterSec: number;
  batchSize: number;
}

/**
 * Starts scheduled bookings (V1_SERVICES.md §2). The worker runs this every minute: Postgres holds the bookings,
 * so nothing is lost if Redis is (R-14), and running it twice is harmless because every move is a conditional
 * UPDATE from SCHEDULED (R-32). At most `batchSize` bookings per run (loop rules B7).
 */
export function createScheduledRidesStarter(deps: {
  pool: Pool;
  events?: RideEvents;
  config?: Partial<ScheduledConfig>;
  log?: (msg: string, data: Record<string, unknown>) => void;
}) {
  const { pool, events = {}, log = () => {} } = deps;
  const config: ScheduledConfig = { ...LIMITS.scheduled, ...deps.config };
  const db = dbOf(pool);

  async function announce(rideId: string) {
    const record = await repo.findRide(db, rideId);
    if (record)
      events.rideChanged?.({
        ride: record.ride,
        customerId: record.customerId,
        driverId: null,
        previousDriverId: null,
      });
  }

  /** SCHEDULED → CANCELLED by the system, coupon returned. False if the customer got there first. */
  async function giveUp(ride: { id: string; couponId: string | null }): Promise<boolean> {
    const reason = 'We could not start this booking on time. Please book again.';
    return withTransaction(pool, async (client) => {
      const tx = dbOf(client);
      const changed = await transitionRide(tx, {
        rideId: ride.id,
        from: ['SCHEDULED'],
        to: 'CANCELLED',
        actor: SYSTEM,
        reason,
        set: { cancellation_reason: reason, cancelled_at: sql`NOW()` },
      });
      if (changed && ride.couponId) await repo.releaseCoupon(tx, ride.couponId, ride.id);
      return changed !== null;
    });
  }

  return {
    async startDue(): Promise<{ started: number; cancelled: number; waiting: number }> {
      const due = await repo.findDueScheduledRides(db, {
        searchLeadSec: config.searchLeadSec,
        giveUpAfterSec: config.giveUpAfterSec,
        limit: config.batchSize,
      });
      const result = { started: 0, cancelled: 0, waiting: 0 };
      for (const ride of due) {
        try {
          if (ride.overdue) {
            if (await giveUp(ride)) {
              result.cancelled++;
              await announce(ride.id);
            }
            continue;
          }
          const changed = await withTransaction(pool, (client) =>
            transitionRide(dbOf(client), {
              rideId: ride.id,
              from: ['SCHEDULED'],
              to: 'SEARCHING',
              actor: SYSTEM,
              set: { search_round: 1 },
            }),
          );
          if (!changed) continue; // cancelled meanwhile
          result.started++;
          events.rideSearching?.(ride.id);
          await announce(ride.id);
        } catch (error) {
          // The customer is still on another ride: try again next minute, until the give-up point.
          if (isUniqueViolation(error) && pgConstraint(error) === 'one_active_ride_per_customer') {
            result.waiting++;
            continue;
          }
          // One bad booking must not stop the others; the next run tries it again.
          log('scheduled ride failed to start', { rideId: ride.id, err: String(error) });
        }
      }
      return result;
    },
  };
}

export type ScheduledRidesStarter = ReturnType<typeof createScheduledRidesStarter>;
