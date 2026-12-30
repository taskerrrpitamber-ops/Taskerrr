import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import type { PaymentMethod, Ride, Role } from '@taskerrr/shared-types';
import { LIMITS } from '../../config/limits.ts';
import { dbOf } from '../../db/client.ts';
import { AppError } from '../../shared/errors.ts';
import { isUniqueViolation, pgConstraint } from '../../shared/pg-errors.ts';
import { withTransaction } from '../../shared/transaction.ts';
import { findDriverForDispatch, setAvailability } from '../drivers/drivers.repository.ts';
import { withdrawPendingOffers } from '../dispatch/offers.repository.ts';
import { unpaidRideOf } from '../payments/payments.service.ts';
import type { QuotesService } from '../pricing/quotes.service.ts';
import { findActiveUser, lockActiveUser } from '../users/users.repository.ts';
import * as repo from './rides.repository.ts';
import { recordCreation, transitionRide } from './state-machine.ts';

export interface RideChange {
  ride: Ride;
  customerId: string;
  driverId: string | null;
  /** The driver who just lost the ride (e.g. it was cancelled), so they are told and freed in Redis too. */
  previousDriverId: string | null;
}

export interface RideEvents {
  /** After commit: a ride entered SEARCHING (round 1). The dispatcher (Phase 4 slice B) listens here. */
  rideSearching?: (rideId: string, cycle?: number) => void;
  /** After commit: a ride's status changed. Socket emits and Redis mirrors go here. */
  rideChanged?: (change: RideChange) => void;
}

export interface BookInput {
  quoteId: string;
  vehicleTypeId: string;
  paymentMethod: PaymentMethod;
  pickupAddress?: string | undefined;
  dropAddress?: string | undefined;
  /** ISO time: book for later (Phase 8, Q55). */
  scheduledAt?: string | undefined;
}

/** Q55 default: from 30 minutes to 7 days ahead, by the server's clock. */
function scheduledTimeOf(value: string, now = Date.now()): Date {
  const at = new Date(value);
  const lead = (at.getTime() - now) / 1000;
  const { minLeadSec, maxLeadSec } = LIMITS.scheduled;
  if (!(lead >= minLeadSec && lead <= maxLeadSec)) {
    throw new AppError(
      'VALIDATION_FAILED',
      `Pick a time between ${minLeadSec / 60} minutes and ${maxLeadSec / 86400} days from now`,
      { field: 'scheduledAt' },
    );
  }
  return at;
}

export function createRidesService(deps: {
  pool: Pool;
  redis: Redis;
  quotes: QuotesService;
  events?: RideEvents;
}) {
  const { pool, redis, quotes, events = {} } = deps;
  const db = dbOf(pool);

  return {
    /**
     * Plan §5.2 step 2. Idempotent per (customer, Idempotency-Key): a repeat returns the first ride.
     * Insert REQUESTED and move to SEARCHING round 1 in ONE transaction; dispatch starts after commit (R-31).
     * With `scheduledAt` the ride is inserted as SCHEDULED instead, and the worker starts its search later.
     */
    async book(
      userId: string,
      idempotencyKey: string,
      input: BookInput,
    ): Promise<{ ride: Ride; created: boolean }> {
      const replay = await repo.findRideByIdempotencyKey(db, userId, idempotencyKey);
      if (replay) return { ride: replay.ride, created: false };

      const quote = await quotes.getStoredQuote(userId, input.quoteId);
      const option = quote.options.find((o) => o.vehicleType.id === input.vehicleTypeId);
      const fareRuleId = quote.fareRuleIds[input.vehicleTypeId];
      if (!option || !fareRuleId)
        throw new AppError('VALIDATION_FAILED', 'This vehicle type is not part of the quote');
      const scheduledAt = input.scheduledAt ? scheduledTimeOf(input.scheduledAt) : null;

      const user = await findActiveUser(db, userId);
      if (!user) throw new AppError('UNAUTHENTICATED', 'Please log in again');
      if (user.isBlocked)
        throw new AppError('FORBIDDEN', 'Your account is blocked. Please contact support.');
      if (!user.fullName)
        throw new AppError('PROFILE_INCOMPLETE', 'Add your name to your profile before booking');
      const unpaid = await unpaidRideOf(db, userId);
      if (unpaid)
        throw new AppError(
          'UNPAID_DUES',
          'Please pay for your last ride before booking a new one',
          { rideId: unpaid },
        );
      const asDriver = await findDriverForDispatch(db, userId);
      if (!scheduledAt && asDriver && asDriver.availabilityStatus !== 'OFFLINE') {
        throw new AppError('CONFLICT', 'Go offline as a driver before booking a ride for yourself');
      }

      let rideId: string;
      try {
        rideId = await withTransaction(pool, async (client) => {
          const tx = dbOf(client);
          await lockActiveUser(tx, userId); // lock order B1: users → rides → coupons
          if (
            scheduledAt &&
            (await repo.countScheduledRides(tx, userId)) >= LIMITS.scheduled.maxUpcomingPerCustomer
          ) {
            throw new AppError(
              'LIMIT_REACHED',
              `You can have at most ${LIMITS.scheduled.maxUpcomingPerCustomer} upcoming bookings`,
            );
          }
          const id = await repo.insertRequestedRide(tx, {
            customerId: userId,
            vehicleTypeId: input.vehicleTypeId,
            serviceAreaId: quote.serviceAreaId,
            serviceType: quote.serviceType,
            pickup: { ...quote.pickup, address: input.pickupAddress ?? null },
            drop: { ...quote.drop, address: input.dropAddress ?? null },
            distanceMeters: quote.distanceMeters,
            durationSeconds: quote.durationSeconds,
            fare: option.fare,
            discountPaise: option.discountPaise,
            fareRuleId,
            couponId: option.discountPaise > 0 ? quote.couponId : null,
            paymentMethod: input.paymentMethod,
            idempotencyKey,
            scheduledAt,
          });
          await repo.insertRideStops(
            tx,
            id,
            (quote.stops ?? []).map((s) => ({
              lng: s.lng,
              lat: s.lat,
              address: s.address ?? null,
            })),
          );
          await recordCreation(tx, id, scheduledAt ? 'SCHEDULED' : 'REQUESTED', {
            kind: 'CUSTOMER',
            userId,
          });
          if (option.discountPaise > 0 && quote.couponId) {
            if (!(await repo.redeemCoupon(tx, quote.couponId, userId, id, option.discountPaise))) {
              throw new AppError(
                'COUPON_UNAVAILABLE',
                'This coupon can no longer be used. Please check the fare again.',
              );
            }
          }
          if (scheduledAt) return id; // the worker starts the search (scheduled.service.ts)
          await transitionRide(tx, {
            rideId: id,
            from: ['REQUESTED'],
            to: 'SEARCHING',
            actor: { kind: 'SYSTEM', userId: null },
            set: { search_round: 1 },
          });
          return id;
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          if (pgConstraint(error) === 'rides_customer_idempotency_uq') {
            const winner = await repo.findRideByIdempotencyKey(db, userId, idempotencyKey);
            if (winner) return { ride: winner.ride, created: false };
          }
          if (pgConstraint(error) === 'one_active_ride_per_customer') {
            throw new AppError('ACTIVE_RIDE_EXISTS', 'You already have a ride in progress');
          }
        }
        throw error;
      }

      // After commit (R-31): one quote → one booking, then hand over to dispatch.
      await redis.del(`quote:${input.quoteId}`).catch(() => undefined);
      const record = await repo.findRide(db, rideId);
      if (!record) throw new AppError('INTERNAL', 'Ride vanished after booking');
      if (!scheduledAt) events.rideSearching?.(rideId);
      events.rideChanged?.({
        ride: record.ride,
        customerId: userId,
        driverId: null,
        previousDriverId: null,
      });
      return { ride: record.ride, created: true };
    },

    /** APP_PERMISSIONS.md §5: the customer may cancel before the trip starts, with a reason. */
    async cancelByCustomer(userId: string, rideId: string, reason: string): Promise<Ride> {
      const before = await repo.findRide(db, rideId);
      if (!before || before.customerId !== userId) throw new AppError('NOT_FOUND', 'Not found');

      await withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const changed = await transitionRide(tx, {
          rideId,
          from: [
            'SCHEDULED',
            'REQUESTED',
            'SEARCHING',
            'ACCEPTED',
            'DRIVER_ARRIVING',
            'DRIVER_ARRIVED',
          ],
          to: 'CANCELLED',
          actor: { kind: 'CUSTOMER', userId },
          reason,
          set: { cancelled_by: userId, cancellation_reason: reason, cancelled_at: sql`NOW()` },
          where: sql`customer_id = ${userId}`,
        });
        if (!changed) throw new AppError('INVALID_STATE', 'This ride can no longer be cancelled');
        await withdrawPendingOffers(tx, rideId); // rides → ride_requests
        if (before.driverId) await setAvailability(tx, before.driverId, 'AVAILABLE', 'BUSY'); // → drivers
        if (before.couponId) await repo.releaseCoupon(tx, before.couponId, rideId); // → coupons
      });

      const after = await repo.findRide(db, rideId);
      if (!after) throw new AppError('INTERNAL', 'Ride vanished after cancel');
      events.rideChanged?.({
        ride: after.ride,
        customerId: userId,
        driverId: null,
        previousDriverId: before.driverId,
      });
      return after.ride;
    },

    /** Customer: own rides. Driver: rides assigned to them. Admin: any (APP_PERMISSIONS.md §5). Else 404. */
    async getRideFor(userId: string, roles: readonly Role[], rideId: string): Promise<Ride> {
      const record = await repo.findRide(db, rideId);
      const allowed =
        record &&
        (record.customerId === userId || record.driverUserId === userId || roles.includes('ADMIN'));
      if (!record || !allowed) throw new AppError('NOT_FOUND', 'Not found');
      return record.ride;
    },

    async activeRide(userId: string): Promise<Ride | null> {
      return (await repo.findActiveRideForCustomer(db, userId))?.ride ?? null;
    },

    /** The customer's upcoming bookings, soonest first. */
    async scheduledRides(userId: string): Promise<Ride[]> {
      return (await repo.findScheduledRidesForCustomer(db, userId)).map((r) => r.ride);
    },
  };
}

export type RidesService = ReturnType<typeof createRidesService>;
