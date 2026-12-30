import { sql } from 'drizzle-orm';
import type {
  FareBreakdown,
  PaymentMethod,
  Ride,
  RideStatus,
  RideStop,
  ServiceType,
} from '@taskerrr/shared-types';
import type { Db } from '../../db/client.ts';

type RideRowSql = {
  id: string;
  customer_id: string;
  driver_id: string | null;
  driver_user_id: string | null;
  ride_status: RideStatus;
  status_version: number;
  service_type: ServiceType;
  vehicle_type_code: string;
  pickup_lng: number;
  pickup_lat: number;
  pickup_address: string | null;
  drop_lng: number;
  drop_lat: number;
  drop_address: string | null;
  stops: (Omit<RideStop, 'lng' | 'lat'> & { lng: number | string; lat: number | string })[];
  estimated_distance_m: number;
  estimated_duration_s: number;
  fare_breakdown: FareBreakdown;
  estimated_fare_paise: string;
  discount_paise: string;
  coupon_id: string | null;
  payment_method: PaymentMethod;
  search_round: number;
  driver_full_name: string | null;
  driver_average_rating: string | null;
  requested_at_us: string;
  vehicle_type_name: string | null;
  vehicle_brand: string | null;
  vehicle_model: string | null;
  vehicle_color: string | null;
  vehicle_registration: string | null;
  requested_at: Date;
  scheduled_at: Date | null;
  accepted_at: Date | null;
  cancelled_at: Date | null;
  cancellation_reason: string | null;
  arrived_at: Date | null;
  started_at: Date | null;
  completed_at: Date | null;
  final_fare_paise: string | null;
  final_fare_breakdown: FareBreakdown | null;
  actual_distance_m: number | null;
  actual_duration_s: number | null;
  reassignment_count: number;
  otp_version: number;
  fare_rule_id: string;
};

export interface RideRecord {
  ride: Ride;
  customerId: string;
  driverId: string | null;
  driverUserId: string | null;
  couponId: string | null;
  reassignmentCount: number;
  otpVersion: number;
  fareRuleId: string;
}

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

const SELECT_RIDE = sql`
  SELECT r.id, r.customer_id, r.driver_id, d.user_id AS driver_user_id, r.ride_status, r.status_version,
         r.service_type, vt.code AS vehicle_type_code,
         ST_X(r.pickup_location::geometry) AS pickup_lng, ST_Y(r.pickup_location::geometry) AS pickup_lat, r.pickup_address,
         ST_X(r.drop_location::geometry) AS drop_lng, ST_Y(r.drop_location::geometry) AS drop_lat, r.drop_address,
         COALESCE((SELECT json_agg(json_build_object(
             'seq', s.seq, 'type', s.stop_type, 'lng', ST_X(s.location::geometry), 'lat', ST_Y(s.location::geometry),
             'address', s.address, 'status', s.status, 'arrivedAt', s.arrived_at, 'departedAt', s.departed_at)
             ORDER BY s.seq) FROM ride_stops s WHERE s.ride_id = r.id), '[]'::json) AS stops,
         r.estimated_distance_m, r.estimated_duration_s, r.fare_breakdown, r.estimated_fare_paise, r.discount_paise,
         r.coupon_id, r.payment_method, r.search_round,
         du.full_name AS driver_full_name, d.average_rating AS driver_average_rating,
         (EXTRACT(EPOCH FROM r.requested_at) * 1000000)::bigint AS requested_at_us, avt.name AS vehicle_type_name, v.brand AS vehicle_brand, v.model AS vehicle_model,
         v.color AS vehicle_color, v.registration_number AS vehicle_registration,
         r.requested_at, r.scheduled_at, r.accepted_at, r.cancelled_at, r.cancellation_reason,
         r.arrived_at, r.started_at, r.completed_at, r.final_fare_paise, r.final_fare_breakdown,
         r.actual_distance_m, r.actual_duration_s, r.reassignment_count, r.otp_version, r.fare_rule_id
  FROM rides r
  JOIN vehicle_types vt ON vt.id = r.vehicle_type_id
  LEFT JOIN drivers d ON d.id = r.driver_id
  LEFT JOIN users du ON du.id = d.user_id
  LEFT JOIN vehicles v ON v.id = r.vehicle_id
  LEFT JOIN vehicle_types avt ON avt.id = v.vehicle_type_id`;

function toRecord(r: RideRowSql): RideRecord {
  const fare = Number(r.final_fare_paise ?? r.estimated_fare_paise);
  const discount = Math.min(Number(r.discount_paise), fare);
  return {
    customerId: r.customer_id,
    driverId: r.driver_id,
    driverUserId: r.driver_user_id,
    couponId: r.coupon_id,
    reassignmentCount: r.reassignment_count,
    otpVersion: r.otp_version,
    fareRuleId: r.fare_rule_id,
    ride: {
      id: r.id,
      status: r.ride_status,
      statusVersion: r.status_version,
      serviceType: r.service_type,
      vehicleTypeCode: r.vehicle_type_code,
      pickup: { lng: Number(r.pickup_lng), lat: Number(r.pickup_lat), address: r.pickup_address },
      stops: r.stops.map((s) => ({
        seq: s.seq,
        type: s.type,
        lng: Number(s.lng),
        lat: Number(s.lat),
        address: s.address,
        status: s.status,
        arrivedAt: s.arrivedAt ? new Date(s.arrivedAt).toISOString() : null,
        departedAt: s.departedAt ? new Date(s.departedAt).toISOString() : null,
      })),
      drop: { lng: Number(r.drop_lng), lat: Number(r.drop_lat), address: r.drop_address },
      estimatedDistanceMeters: r.estimated_distance_m,
      estimatedDurationSeconds: r.estimated_duration_s,
      fare: r.fare_breakdown,
      finalFare: r.final_fare_breakdown,
      discountPaise: discount,
      totalPaise: fare - discount,
      actualDistanceMeters: r.actual_distance_m,
      actualDurationSeconds: r.actual_duration_s,
      paymentMethod: r.payment_method,
      searchRound: r.search_round,
      driver:
        r.driver_id && r.vehicle_registration
          ? {
              // APP_PERMISSIONS.md §6: first name only.
              firstName: r.driver_full_name?.split(' ')[0] ?? null,
              rating: r.driver_average_rating === null ? null : Number(r.driver_average_rating),
              vehicle: {
                typeName: r.vehicle_type_name ?? '',
                brand: r.vehicle_brand ?? '',
                model: r.vehicle_model ?? '',
                color: r.vehicle_color ?? '',
                registrationNumber: r.vehicle_registration,
              },
            }
          : null,
      requestedAt: new Date(r.requested_at).toISOString(),
      scheduledAt: iso(r.scheduled_at),
      acceptedAt: iso(r.accepted_at),
      arrivedAt: iso(r.arrived_at),
      startedAt: iso(r.started_at),
      completedAt: iso(r.completed_at),
      cancelledAt: iso(r.cancelled_at),
      cancellationReason: r.cancellation_reason,
    },
  };
}

/** Keyset cursor: exact requested_at in microseconds + id, newest first (a JS Date would drop the microseconds). */
export interface HistoryCursor {
  requestedAtMicros: string;
  id: string;
}

/**
 * One page of rides, newest first, for a customer or a driver (indexes rides_customer_history_idx /
 * rides_driver_history_idx). Returns one extra row to tell whether another page exists.
 */
export async function listRides(
  db: Db,
  owner: { customerId: string } | { driverId: string },
  page: { before: HistoryCursor | null; limit: number },
): Promise<{ rides: Ride[]; next: HistoryCursor | null }> {
  const who =
    'customerId' in owner
      ? sql`r.customer_id = ${owner.customerId}`
      : sql`r.driver_id = ${owner.driverId}`;
  const before = page.before
    ? sql`AND (r.requested_at, r.id) < (TIMESTAMPTZ 'epoch' + ${page.before.requestedAtMicros}::bigint * INTERVAL '1 microsecond', ${page.before.id}::uuid)`
    : sql``;
  const { rows } = await db.execute<RideRowSql>(sql`
    ${SELECT_RIDE} WHERE ${who} ${before}
    ORDER BY r.requested_at DESC, r.id DESC LIMIT ${page.limit + 1}`);
  const more = rows.length > page.limit;
  const shown = rows.slice(0, page.limit);
  const last = shown.at(-1);
  return {
    rides: shown.map((row) => toRecord(row).ride),
    next: more && last ? { requestedAtMicros: String(last.requested_at_us), id: last.id } : null,
  };
}

export async function findRide(db: Db, rideId: string): Promise<RideRecord | undefined> {
  const { rows } = await db.execute<RideRowSql>(sql`${SELECT_RIDE} WHERE r.id = ${rideId}`);
  return rows[0] ? toRecord(rows[0]) : undefined;
}

export async function findRideByIdempotencyKey(
  db: Db,
  customerId: string,
  key: string,
): Promise<RideRecord | undefined> {
  const { rows } = await db.execute<RideRowSql>(
    sql`${SELECT_RIDE} WHERE r.customer_id = ${customerId} AND r.idempotency_key = ${key}`,
  );
  return rows[0] ? toRecord(rows[0]) : undefined;
}

export async function findActiveRideForCustomer(
  db: Db,
  customerId: string,
): Promise<RideRecord | undefined> {
  const { rows } = await db.execute<RideRowSql>(sql`${SELECT_RIDE}
    WHERE r.customer_id = ${customerId}
      AND r.ride_status IN ('REQUESTED','SEARCHING','ACCEPTED','DRIVER_ARRIVING','DRIVER_ARRIVED','OTP_VERIFIED','IN_PROGRESS')`);
  return rows[0] ? toRecord(rows[0]) : undefined;
}

/** A customer's upcoming bookings, soonest first (at most LIMITS.scheduled.maxUpcomingPerCustomer exist). */
export async function findScheduledRidesForCustomer(
  db: Db,
  customerId: string,
): Promise<RideRecord[]> {
  const { rows } = await db.execute<RideRowSql>(sql`${SELECT_RIDE}
    WHERE r.customer_id = ${customerId} AND r.ride_status = 'SCHEDULED'
    ORDER BY r.scheduled_at, r.id`);
  return rows.map(toRecord);
}

/** Call with the customer's users row locked, so two bookings at once can't both pass the limit. */
export async function countScheduledRides(db: Db, customerId: string): Promise<number> {
  const { rows } = await db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM rides WHERE customer_id = ${customerId} AND ride_status = 'SCHEDULED'`);
  return rows[0]?.n ?? 0;
}

/**
 * Bookings whose search should have started by now, soonest first. `overdue`: already past the give-up point
 * (scheduled_at + giveUpAfterSec), so they are cancelled instead of searched.
 */
export async function findDueScheduledRides(
  db: Db,
  window: { searchLeadSec: number; giveUpAfterSec: number; limit: number },
): Promise<{ id: string; customerId: string; couponId: string | null; overdue: boolean }[]> {
  const { rows } = await db.execute<{
    id: string;
    customer_id: string;
    coupon_id: string | null;
    overdue: boolean;
  }>(sql`
    SELECT id, customer_id, coupon_id,
           scheduled_at <= NOW() - make_interval(secs => ${window.giveUpAfterSec}) AS overdue
    FROM rides
    WHERE ride_status = 'SCHEDULED' AND scheduled_at <= NOW() + make_interval(secs => ${window.searchLeadSec})
    ORDER BY scheduled_at, id LIMIT ${window.limit}`);
  return rows.map((r) => ({
    id: r.id,
    customerId: r.customer_id,
    couponId: r.coupon_id,
    overdue: r.overdue,
  }));
}

export interface NewRide {
  customerId: string;
  vehicleTypeId: string;
  serviceAreaId: string;
  serviceType: ServiceType;
  pickup: { lng: number; lat: number; address: string | null };
  drop: { lng: number; lat: number; address: string | null };
  distanceMeters: number;
  durationSeconds: number;
  fare: FareBreakdown;
  discountPaise: number;
  fareRuleId: string;
  couponId: string | null;
  paymentMethod: PaymentMethod;
  idempotencyKey: string;
  /** Set: the ride is inserted as SCHEDULED for this time. Unset: REQUESTED, to search now. */
  scheduledAt?: Date | null;
}

export async function insertRequestedRide(db: Db, r: NewRide): Promise<string> {
  const { rows } = await db.execute<{ id: string }>(sql`
    INSERT INTO rides (customer_id, vehicle_type_id, service_area_id, service_type,
                       pickup_location, drop_location, pickup_address, drop_address,
                       estimated_distance_m, estimated_duration_s, estimated_fare_paise, discount_paise,
                       fare_breakdown, fare_rule_id, coupon_id, ride_status, scheduled_at, payment_method, idempotency_key)
    VALUES (${r.customerId}, ${r.vehicleTypeId}, ${r.serviceAreaId}, ${r.serviceType},
            ST_SetSRID(ST_MakePoint(${r.pickup.lng}, ${r.pickup.lat}), 4326)::geography,
            ST_SetSRID(ST_MakePoint(${r.drop.lng}, ${r.drop.lat}), 4326)::geography,
            ${r.pickup.address}, ${r.drop.address},
            ${r.distanceMeters}, ${r.durationSeconds}, ${r.fare.farePaise}, ${r.discountPaise},
            ${JSON.stringify(r.fare)}::jsonb, ${r.fareRuleId}, ${r.couponId},
            ${r.scheduledAt ? 'SCHEDULED' : 'REQUESTED'}, ${r.scheduledAt?.toISOString() ?? null}, ${r.paymentMethod}, ${r.idempotencyKey})
    RETURNING id`);
  return (rows[0] as { id: string }).id;
}

/** The stops between pickup and drop, in order, inserted with their ride (lock order B1: rides → ride_stops). */
export async function insertRideStops(
  db: Db,
  rideId: string,
  stops: readonly { lng: number; lat: number; address: string | null }[],
): Promise<void> {
  for (const [i, s] of stops.entries()) {
    await db.execute(sql`
      INSERT INTO ride_stops (ride_id, seq, stop_type, location, address)
      VALUES (${rideId}, ${i + 1}, 'STOP', ST_SetSRID(ST_MakePoint(${s.lng}, ${s.lat}), 4326)::geography, ${s.address})`);
  }
}

// ---- coupons at booking (lock order B1: users → rides → coupons) ----

/** Uses one unit of the coupon if it is still usable; the CHECK constraint is the last line of defence. */
export async function redeemCoupon(
  db: Db,
  couponId: string,
  userId: string,
  rideId: string,
  discountPaise: number,
): Promise<boolean> {
  const { rows } = await db.execute<{ id: string }>(sql`
    UPDATE coupons SET used_count = used_count + 1
    WHERE id = ${couponId} AND is_active AND NOW() >= valid_from AND NOW() < valid_until
      AND (usage_limit IS NULL OR used_count < usage_limit)
      AND (SELECT count(*) FROM coupon_redemptions WHERE coupon_id = ${couponId} AND user_id = ${userId}) < per_user_limit
    RETURNING id`);
  if (!rows[0]) return false;
  await db.execute(sql`
    INSERT INTO coupon_redemptions (coupon_id, user_id, ride_id, discount_paise)
    VALUES (${couponId}, ${userId}, ${rideId}, ${discountPaise})`);
  return true;
}

/** A cancelled ride gives its coupon back (default until the owner decides otherwise, see Q71). */
export async function releaseCoupon(db: Db, couponId: string, rideId: string): Promise<void> {
  const { rows } = await db.execute<{ id: string }>(sql`
    DELETE FROM coupon_redemptions WHERE coupon_id = ${couponId} AND ride_id = ${rideId} RETURNING id`);
  if (rows[0])
    await db.execute(
      sql`UPDATE coupons SET used_count = used_count - 1 WHERE id = ${couponId} AND used_count > 0`,
    );
}

/** The driver's current ride, so a restarted driver app finds its way back (AI rule R-53). */
export async function findActiveRideForDriver(
  db: Db,
  driverId: string,
): Promise<RideRecord | undefined> {
  const { rows } = await db.execute<RideRowSql>(sql`${SELECT_RIDE}
    WHERE r.driver_id = ${driverId}
      AND r.ride_status IN ('ACCEPTED','DRIVER_ARRIVING','DRIVER_ARRIVED','OTP_VERIFIED','IN_PROGRESS')`);
  return rows[0] ? toRecord(rows[0]) : undefined;
}
