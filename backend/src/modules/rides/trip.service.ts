import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import type { FareBreakdown, Ride, RideOtp } from '@taskerrr/shared-types';
import { LIMITS } from '../../config/limits.ts';
import { dbOf, type Db } from '../../db/client.ts';
import { AppError } from '../../shared/errors.ts';
import { withTransaction } from '../../shared/transaction.ts';
import type { TokenService } from '../auth/tokens.ts';
import {
  findDriverForDispatch,
  finishRideForDriver,
  setAvailability,
} from '../drivers/drivers.repository.ts';
import { straightLineMeters } from '../maps/maps.ts';
import { locationKey, ridePathKey } from '../presence/keys.ts';
import { recordEarnings } from '../payments/payments.service.ts';
import { calculateFare } from '../pricing/fare.ts';
import * as repo from './rides.repository.ts';
import type { RideEvents } from './rides.service.ts';
import { transitionRide } from './state-machine.ts';

const T = LIMITS.trip;

/** Sum of a trip's GPS points, ignoring jumps faster than the presence speed limit (GPS noise). */
export function pathDistanceMeters(points: string[]): number | null {
  const parsed = points
    .map((p) => p.split(',').map(Number))
    .filter((p): p is [number, number, number] => p.length === 3 && p.every(Number.isFinite));
  if (parsed.length < 2) return null;
  let total = 0;
  for (let i = 1; i < parsed.length; i++) {
    const [lng0, lat0, ts0] = parsed[i - 1] as [number, number, number];
    const [lng1, lat1, ts1] = parsed[i] as [number, number, number];
    const meters = straightLineMeters({ lng: lng0, lat: lat0 }, { lng: lng1, lat: lat1 });
    const hours = Math.max(ts1 - ts0, 1) / 3_600_000;
    if (meters / 1000 / hours <= LIMITS.presence.maxSpeedKmh) total += meters;
  }
  return Math.round(total);
}

/**
 * Q11 default: charge the upfront quote, unless the actual distance or time ran more than 20% over the
 * estimate — then re-price with the same fare rule and the surge from booking time.
 */
export function finalFare(
  quoted: FareBreakdown,
  rule: {
    baseFarePaise: number;
    perKmPaise: number;
    perMinutePaise: number;
    minimumFarePaise: number;
  },
  estimate: { distanceMeters: number; durationSeconds: number },
  actual: { distanceMeters: number; durationSeconds: number },
): FareBreakdown {
  const limit = 1 + T.recalcThresholdBps / 10_000;
  const over =
    actual.distanceMeters > estimate.distanceMeters * limit ||
    actual.durationSeconds > estimate.durationSeconds * limit;
  return over
    ? calculateFare(
        { ...rule, surgeBps: quoted.surgeBps },
        actual.distanceMeters,
        actual.durationSeconds,
      )
    : quoted;
}

export function createTripService(deps: {
  pool: Pool;
  redis: Redis;
  tokens: TokenService;
  events?: RideEvents;
  /**
   * Called after a WALLET ride is committed as COMPLETED, to charge the wallet. Best effort: if it fails (e.g. not
   * enough balance) the ride stays unpaid and Q21 asks the customer to pay before the next booking.
   */
  chargeWallet?: (customerId: string, rideId: string) => Promise<unknown>;
}) {
  const { pool, redis, tokens, events = {}, chargeWallet } = deps;
  const db = dbOf(pool);

  /** The caller must be the ride's assigned driver; anyone else gets 404 (AI rule R-41). */
  async function assigned(userId: string, rideId: string) {
    const driver = await findDriverForDispatch(db, userId);
    const record = await repo.findRide(db, rideId);
    if (!driver || !record || record.driverId !== driver.id)
      throw new AppError('NOT_FOUND', 'Not found');
    return { driver, record };
  }

  async function changed(rideId: string, previousDriverId: string | null = null): Promise<Ride> {
    const record = await repo.findRide(db, rideId);
    if (!record) throw new AppError('INTERNAL', 'Ride vanished');
    events.rideChanged?.({
      ride: record.ride,
      customerId: record.customerId,
      driverId: record.driverId,
      previousDriverId,
    });
    return record.ride;
  }

  async function move(tx: Db, input: Parameters<typeof transitionRide>[1], wrongState: string) {
    const result = await transitionRide(tx, input);
    if (!result) throw new AppError('INVALID_STATE', wrongState);
    return result;
  }

  return {
    /** Customer only, while the driver is on the way or waiting (APP_PERMISSIONS.md §5). Drivers never see it. */
    async customerOtp(userId: string, rideId: string): Promise<RideOtp> {
      const record = await repo.findRide(db, rideId);
      if (!record || record.customerId !== userId) throw new AppError('NOT_FOUND', 'Not found');
      if (!['ACCEPTED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED'].includes(record.ride.status)) {
        throw new AppError('INVALID_STATE', 'The code is only shown until the trip starts');
      }
      return { otp: tokens.rideOtp(rideId, record.otpVersion) };
    },

    async startPickup(userId: string, rideId: string): Promise<Ride> {
      const { driver } = await assigned(userId, rideId);
      await withTransaction(pool, (client) =>
        move(
          dbOf(client),
          {
            rideId,
            from: ['ACCEPTED'],
            to: 'DRIVER_ARRIVING',
            actor: { kind: 'DRIVER', userId },
            where: sql`driver_id = ${driver.id}`,
          },
          'Pickup already started',
        ),
      );
      return changed(rideId);
    },

    /** Arrival needs the driver's live position within 200 m of the pickup (plan §5.1). */
    async arrived(userId: string, rideId: string): Promise<Ride> {
      const { driver, record } = await assigned(userId, rideId);
      const here = await redis.hgetall(locationKey(driver.id));
      if (!here.lng || !here.lat)
        throw new AppError(
          'INVALID_STATE',
          'We cannot see your location. Check that location is on.',
        );
      const meters = Math.round(
        straightLineMeters({ lng: Number(here.lng), lat: Number(here.lat) }, record.ride.pickup),
      );
      if (meters > T.arriveRadiusM) {
        throw new AppError(
          'INVALID_STATE',
          `You are ${meters} m from the pickup. Arrive within ${T.arriveRadiusM} m.`,
          { meters },
        );
      }
      const otpHash = createHash('sha256')
        .update(tokens.rideOtp(rideId, record.otpVersion))
        .digest('hex');
      await withTransaction(pool, (client) =>
        move(
          dbOf(client),
          {
            rideId,
            from: ['DRIVER_ARRIVING'],
            to: 'DRIVER_ARRIVED',
            actor: { kind: 'DRIVER', userId },
            set: { arrived_at: sql`NOW()`, ride_otp_hash: otpHash },
            where: sql`driver_id = ${driver.id}`,
          },
          'Start the pickup first',
        ),
      );
      return changed(rideId);
    },

    /** 5 attempts, counted even when the next step fails (loop rules B4). Then the ride waits for support. */
    async verifyOtp(userId: string, rideId: string, otp: string): Promise<Ride> {
      const { driver } = await assigned(userId, rideId);
      const { rows } = await db.execute<{ otp_attempts: number; otp_version: number }>(sql`
        UPDATE rides SET otp_attempts = otp_attempts + 1, updated_at = NOW()
        WHERE id = ${rideId} AND driver_id = ${driver.id} AND ride_status = 'DRIVER_ARRIVED' AND otp_attempts < ${T.rideOtpMaxAttempts}
        RETURNING otp_attempts, otp_version`);
      const attempt = rows[0];
      if (!attempt) {
        const now = await repo.findRide(db, rideId);
        if (now?.ride.status === 'DRIVER_ARRIVED')
          throw new AppError('OTP_LOCKED', 'Too many wrong codes. Please contact support.');
        throw new AppError('INVALID_STATE', 'Mark yourself arrived first');
      }
      if (!tokens.rideOtpMatches(rideId, attempt.otp_version, otp)) {
        throw new AppError('OTP_INVALID', 'Wrong code', {
          attemptsLeft: T.rideOtpMaxAttempts - attempt.otp_attempts,
        });
      }
      await withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        await move(
          tx,
          {
            rideId,
            from: ['DRIVER_ARRIVED'],
            to: 'OTP_VERIFIED',
            actor: { kind: 'DRIVER', userId },
            where: sql`driver_id = ${driver.id}`,
          },
          'The trip has already started',
        );
        // Same command, not a listener chain (loop rules B2).
        await move(
          tx,
          {
            rideId,
            from: ['OTP_VERIFIED'],
            to: 'IN_PROGRESS',
            actor: { kind: 'SYSTEM', userId: null },
            set: { started_at: sql`NOW()` },
          },
          'The trip has already started',
        );
      });
      await redis.del(ridePathKey(rideId));
      return changed(rideId);
    },

    async complete(userId: string, rideId: string): Promise<Ride> {
      const { driver, record } = await assigned(userId, rideId);
      if (record.ride.status !== 'IN_PROGRESS' || !record.ride.startedAt)
        throw new AppError('INVALID_STATE', 'The trip has not started');
      const durationSeconds = Math.max(
        0,
        Math.round((Date.now() - Date.parse(record.ride.startedAt)) / 1000),
      );
      const fromPath = pathDistanceMeters(await redis.lrange(ridePathKey(rideId), 0, -1));
      // Too few GPS points: fall back to the estimate rather than charge for distance we can't see.
      const distanceMeters = fromPath ?? record.ride.estimatedDistanceMeters;
      const { rows } = await db.execute<{
        base_fare_paise: string;
        per_km_paise: string;
        per_minute_paise: string;
        minimum_fare_paise: string;
        commission_bps: number;
      }>(sql`
        SELECT base_fare_paise, per_km_paise, per_minute_paise, minimum_fare_paise, commission_bps FROM fare_rules WHERE id = ${record.fareRuleId}`);
      const rule = rows[0];
      if (!rule) throw new AppError('INTERNAL', 'Fare rule missing');
      const fare = finalFare(
        record.ride.fare,
        {
          baseFarePaise: Number(rule.base_fare_paise),
          perKmPaise: Number(rule.per_km_paise),
          perMinutePaise: Number(rule.per_minute_paise),
          minimumFarePaise: Number(rule.minimum_fare_paise),
        },
        {
          distanceMeters: record.ride.estimatedDistanceMeters,
          durationSeconds: record.ride.estimatedDurationSeconds,
        },
        { distanceMeters, durationSeconds },
      );

      await withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        await move(
          tx,
          {
            rideId,
            from: ['IN_PROGRESS'],
            to: 'COMPLETED',
            actor: { kind: 'DRIVER', userId },
            set: {
              completed_at: sql`NOW()`,
              actual_distance_m: distanceMeters,
              actual_duration_s: durationSeconds,
              final_fare_paise: fare.farePaise,
              final_fare_breakdown: sql`${JSON.stringify(fare)}::jsonb`,
            },
            where: sql`driver_id = ${driver.id}`,
          },
          'The trip has already ended',
        );
        await finishRideForDriver(tx, driver.id); // rides → drivers
        await recordEarnings(tx, {
          rideId,
          driverId: driver.id,
          grossFarePaise: fare.farePaise,
          commissionBps: rule.commission_bps,
        });
      });
      await redis.del(ridePathKey(rideId));
      if (chargeWallet && record.ride.paymentMethod === 'WALLET') {
        await chargeWallet(record.customerId, rideId).catch(() => undefined);
      }
      return changed(rideId);
    },

    /**
     * Plan §5.1 / Q16 default. A driver cancel sends the ride back to SEARCHING (new dispatch cycle, the driver is
     * never asked again), at most twice; the third time the ride is cancelled. "Customer didn't come" is a real
     * cancel, allowed only after 5 minutes of waiting at the pickup.
     */
    async driverCancel(
      userId: string,
      rideId: string,
      input: { reason: string; customerNoShow: boolean },
    ): Promise<Ride> {
      const { driver, record } = await assigned(userId, rideId);

      if (input.customerNoShow) {
        await withTransaction(pool, async (client) => {
          const tx = dbOf(client);
          const done = await transitionRide(tx, {
            rideId,
            from: ['DRIVER_ARRIVED'],
            to: 'CANCELLED',
            actor: { kind: 'DRIVER', userId },
            reason: `CUSTOMER_NO_SHOW: ${input.reason}`,
            set: {
              cancelled_by: userId,
              cancelled_at: sql`NOW()`,
              cancellation_reason: 'The customer did not come to the pickup',
            },
            // A driver who arrives early for a booking waits until 5 minutes past the booked time.
            where: sql`driver_id = ${driver.id}
              AND GREATEST(arrived_at, COALESCE(scheduled_at, arrived_at)) <= NOW() - make_interval(secs => ${T.noShowWaitSec})`,
          });
          if (!done)
            throw new AppError(
              'INVALID_STATE',
              record.ride.scheduledAt
                ? `Wait until ${T.noShowWaitSec / 60} minutes after the booked time before marking a no-show`
                : `Wait ${T.noShowWaitSec / 60} minutes at the pickup before marking a no-show`,
            );
          await setAvailability(tx, driver.id, 'AVAILABLE', 'BUSY');
          if (record.couponId) await repo.releaseCoupon(tx, record.couponId, rideId);
        });
        return changed(rideId, driver.id);
      }

      const outcome = await withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const { rows } = await tx.execute<{ reassignment_count: number }>(sql`
          SELECT reassignment_count FROM rides
          WHERE id = ${rideId} AND driver_id = ${driver.id} AND ride_status IN ('ACCEPTED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED')
          FOR UPDATE`);
        const current = rows[0];
        if (!current) throw new AppError('INVALID_STATE', 'This ride can no longer be cancelled');
        const from = ['ACCEPTED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED'] as const;
        let result: { kind: 'research'; cycle: number } | { kind: 'cancelled' };
        if (current.reassignment_count < T.maxReassignments) {
          const cycle = current.reassignment_count + 1;
          await move(
            tx,
            {
              rideId,
              from,
              to: 'SEARCHING',
              actor: { kind: 'SYSTEM', userId: null },
              reason: `Driver cancelled: ${input.reason}`,
              set: {
                driver_id: null,
                vehicle_id: null,
                accepted_at: null,
                arrived_at: null,
                ride_otp_hash: null,
                otp_attempts: 0,
                search_round: 1,
                reassignment_count: cycle,
              },
              where: sql`driver_id = ${driver.id}`,
            },
            'This ride can no longer be cancelled',
          );
          result = { kind: 'research', cycle };
        } else {
          await move(
            tx,
            {
              rideId,
              from,
              to: 'CANCELLED',
              actor: { kind: 'SYSTEM', userId: null },
              reason: `Driver cancelled at the reassignment limit: ${input.reason}`,
              set: {
                cancelled_by: userId,
                cancelled_at: sql`NOW()`,
                cancellation_reason: 'Your driver cancelled. Please book again.',
              },
              where: sql`driver_id = ${driver.id}`,
            },
            'This ride can no longer be cancelled',
          );
          if (record.couponId) await repo.releaseCoupon(tx, record.couponId, rideId);
          result = { kind: 'cancelled' };
        }
        await setAvailability(tx, driver.id, 'AVAILABLE', 'BUSY'); // rides → drivers
        return result;
      });

      const ride = await changed(rideId, driver.id);
      if (outcome.kind === 'research') events.rideSearching?.(rideId, outcome.cycle);
      return ride;
    },
  };
}

export type TripService = ReturnType<typeof createTripService>;
