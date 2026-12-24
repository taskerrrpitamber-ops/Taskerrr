import { sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import type { Ride, RideOffer } from '@taskerrr/shared-types';
import { LIMITS } from '../../config/limits.ts';
import { dbOf } from '../../db/client.ts';
import { AppError } from '../../shared/errors.ts';
import { isUniqueViolation, pgConstraint } from '../../shared/pg-errors.ts';
import { withTransaction } from '../../shared/transaction.ts';
import { findDriverForDispatch, setAvailability } from '../drivers/drivers.repository.ts';
import { findActiveRideForDriver, findRide } from '../rides/rides.repository.ts';
import type { RideEvents } from '../rides/rides.service.ts';
import { assignDriverToRide } from '../rides/state-machine.ts';
import * as offers from './offers.repository.ts';

export interface DispatchEvents extends RideEvents {
  /** After commit: offers created (push + socket to each driver in slice B). */
  offersCreated?: (rideId: string, driverIds: string[]) => void;
  /** After commit: these drivers' offers are gone (ride taken or cancelled). */
  offersWithdrawn?: (rideId: string, driverIds: string[]) => void;
  /** After a decline: the dispatcher may end the round early if nobody is left to answer. */
  offerDeclined?: (rideId: string, driverId: string) => void;
}

export interface DispatchConfig {
  offerTtlSec: number;
  driversPerRound: number;
}

export function createDispatchService({
  pool,
  events = {},
  config = LIMITS.dispatch,
}: {
  pool: Pool;
  events?: DispatchEvents;
  config?: DispatchConfig;
}) {
  const db = dbOf(pool);

  async function ownDriver(userId: string) {
    const driver = await findDriverForDispatch(db, userId);
    if (!driver) throw new AppError('NOT_FOUND', 'You are not a driver');
    if (driver.isBlocked)
      throw new AppError('FORBIDDEN', 'Your account is blocked. Please contact support.');
    return driver;
  }

  return {
    /**
     * Creates a round's offers. Locks the ride first (rides → ride_requests) and only acts if the ride is still
     * SEARCHING in exactly this round, so late or duplicate calls do nothing (loop rules B3).
     */
    async createOffersForRound(
      rideId: string,
      round: number,
      candidates: offers.OfferCandidate[],
    ): Promise<string[]> {
      const created = await withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const { rows } = await tx.execute<{
          customer_id: string;
          estimated_fare_paise: string;
        }>(sql`
          SELECT customer_id, estimated_fare_paise FROM rides
          WHERE id = ${rideId} AND ride_status = 'SEARCHING' AND search_round = ${round}
          FOR UPDATE`);
        const ride = rows[0];
        if (!ride) return [];
        // A driver never gets their own ride (plan §4.2 #6).
        const { rows: self } = await tx.execute<{ id: string }>(
          sql`SELECT id FROM drivers WHERE user_id = ${ride.customer_id}`,
        );
        // Drop drivers already offered this ride BEFORE taking the nearest N, or round 2 would be filled by
        // round 1's drivers and nobody new would be asked (loop rules B3: never re-offer).
        const { rows: asked } = await tx.execute<{ driver_id: string }>(
          sql`SELECT driver_id FROM ride_requests WHERE ride_id = ${rideId}`,
        );
        const skip = new Set([self[0]?.id, ...asked.map((r) => r.driver_id)]);
        const eligible = candidates
          .filter((c) => !skip.has(c.driverId))
          .slice(0, config.driversPerRound);
        // Drivers are paid the full fare; any coupon discount is the platform's cost.
        return offers.insertOffers(
          tx,
          rideId,
          round,
          eligible,
          Number(ride.estimated_fare_paise),
          LIMITS.dispatch.offerTtlSec,
        );
      });
      if (created.length > 0)
        events.offersCreated?.(
          rideId,
          created.map((o) => o.driverId),
        );
      return created.map((o) => o.id);
    },

    async activeRide(userId: string): Promise<Ride | null> {
      return (await findActiveRideForDriver(db, (await ownDriver(userId)).id))?.ride ?? null;
    },

    async pendingOffers(userId: string): Promise<RideOffer[]> {
      return offers.pendingOffersForDriver(db, (await ownDriver(userId)).id);
    },

    /** IMPLEMENTATION_PLAN.md §5.3. Exactly one driver wins; nobody deadlocks; losers get RIDE_NOT_AVAILABLE. */
    async acceptOffer(userId: string, offerId: string): Promise<Ride> {
      const driver = await ownDriver(userId);
      if (driver.verificationStatus !== 'APPROVED')
        throw new AppError('FORBIDDEN', 'Your profile is not approved yet');
      if (!driver.activeVehicleId)
        throw new AppError('INVALID_STATE', 'Choose the vehicle you are driving first');
      const offer = await offers.findOffer(db, offerId);
      if (!offer || offer.driver_id !== driver.id) throw new AppError('NOT_FOUND', 'Not found');

      let withdrawn: string[] = [];
      try {
        const won = await withTransaction(pool, async (client) => {
          const tx = dbOf(client);
          const assigned = await assignDriverToRide(tx, {
            rideId: offer.ride_id,
            driverId: driver.id,
            vehicleId: driver.activeVehicleId as string,
            driverUserId: userId,
          });
          if (!assigned) return false;
          await offers.markOfferAccepted(tx, offer.ride_id, driver.id); // still under the ride lock
          withdrawn = await offers.withdrawPendingOffers(tx, offer.ride_id, driver.id);
          await setAvailability(tx, driver.id, 'BUSY'); // → drivers
          return true;
        });
        if (!won) {
          const ride = await findRide(db, offer.ride_id);
          // Accepting twice is fine (loop rules B5): the ride is already this driver's.
          if (ride?.driverId === driver.id) return ride.ride;
          if (ride?.ride.status === 'SEARCHING' && offer.status === 'PENDING' && offer.expired) {
            throw new AppError('OFFER_EXPIRED', 'This offer has expired');
          }
          throw new AppError('RIDE_NOT_AVAILABLE', 'Another driver took this ride');
        }
      } catch (error) {
        if (isUniqueViolation(error) && pgConstraint(error) === 'one_active_ride_per_driver') {
          throw new AppError('DRIVER_BUSY', 'Finish your current ride first');
        }
        throw error;
      }

      const ride = await findRide(db, offer.ride_id);
      if (!ride) throw new AppError('INTERNAL', 'Ride vanished after accept');
      if (withdrawn.length > 0) events.offersWithdrawn?.(offer.ride_id, withdrawn);
      events.rideChanged?.({
        ride: ride.ride,
        customerId: ride.customerId,
        driverId: ride.driverId,
        previousDriverId: null,
      });
      return ride.ride;
    },

    async declineOffer(userId: string, offerId: string): Promise<void> {
      const driver = await ownDriver(userId);
      const rideId = await offers.declineOffer(db, offerId, driver.id);
      if (rideId) {
        events.offerDeclined?.(rideId, driver.id);
        return;
      }
      const offer = await offers.findOffer(db, offerId);
      if (!offer || offer.driver_id !== driver.id) throw new AppError('NOT_FOUND', 'Not found');
      // Already answered, expired or withdrawn: declining again changes nothing.
    },
  };
}

export type DispatchService = ReturnType<typeof createDispatchService>;
