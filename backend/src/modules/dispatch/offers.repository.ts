import { sql } from 'drizzle-orm';
import type { PaymentMethod, RideOffer } from '@taskerrr/shared-types';
import type { Db } from '../../db/client.ts';

export interface OfferCandidate {
  driverId: string;
  pickupDistanceMeters: number;
}

/**
 * Inserts a round's offers sorted by driver_id (loop rules B1: batches in key order) and skips drivers who
 * already have a pending offer or were offered this ride before (ON CONFLICT DO NOTHING, loop rules B3).
 */
export async function insertOffers(
  db: Db,
  rideId: string,
  round: number,
  candidates: OfferCandidate[],
  offeredFarePaise: number,
  ttlSec: number,
): Promise<{ id: string; driverId: string }[]> {
  if (candidates.length === 0) return [];
  const sorted = [...candidates].sort((a, b) => a.driverId.localeCompare(b.driverId));
  const ids = sql.join(
    sorted.map((c) => sql`${c.driverId}`),
    sql`, `,
  );
  const distances = sql.join(
    sorted.map((c) => sql`${Math.round(c.pickupDistanceMeters)}`),
    sql`, `,
  );
  const { rows } = await db.execute<{ id: string; driver_id: string }>(sql`
    INSERT INTO ride_requests (ride_id, driver_id, round_no, pickup_distance_m, offered_fare_paise, expires_at)
    SELECT ${rideId}, c.driver_id, ${round}, c.distance, ${offeredFarePaise}, NOW() + make_interval(secs => ${ttlSec})
    FROM unnest(ARRAY[${ids}]::uuid[], ARRAY[${distances}]::int[]) WITH ORDINALITY AS c(driver_id, distance, n)
    ORDER BY c.n
    ON CONFLICT DO NOTHING
    RETURNING id, driver_id`);
  return rows.map((r) => ({ id: r.id, driverId: r.driver_id }));
}

/** Offers withdrawn when the ride is taken or cancelled (caller holds the ride lock: rides → ride_requests). */
export async function withdrawPendingOffers(
  db: Db,
  rideId: string,
  exceptDriverId?: string,
): Promise<string[]> {
  const { rows } = await db.execute<{ driver_id: string }>(sql`
    UPDATE ride_requests SET status = 'WITHDRAWN', responded_at = NOW()
    WHERE ride_id = ${rideId} AND status = 'PENDING'
      ${exceptDriverId ? sql`AND driver_id <> ${exceptDriverId}` : sql``}
    RETURNING driver_id`);
  return rows.map((r) => r.driver_id);
}

export async function markOfferAccepted(db: Db, rideId: string, driverId: string): Promise<void> {
  await db.execute(sql`
    UPDATE ride_requests SET status = 'ACCEPTED', responded_at = NOW()
    WHERE ride_id = ${rideId} AND driver_id = ${driverId} AND status = 'PENDING'`);
}

/** Returns the ride id when the offer was declined, null when it wasn't pending. */
export async function declineOffer(
  db: Db,
  offerId: string,
  driverId: string,
): Promise<string | null> {
  const { rows } = await db.execute<{ ride_id: string }>(sql`
    UPDATE ride_requests SET status = 'DECLINED', responded_at = NOW()
    WHERE id = ${offerId} AND driver_id = ${driverId} AND status = 'PENDING'
    RETURNING ride_id`);
  return rows[0]?.ride_id ?? null;
}

/** Round timer: the round's unanswered offers expire (caller holds the ride lock). */
export async function expirePendingOffers(db: Db, rideId: string): Promise<string[]> {
  const { rows } = await db.execute<{ driver_id: string }>(sql`
    UPDATE ride_requests SET status = 'EXPIRED', responded_at = NOW()
    WHERE ride_id = ${rideId} AND status = 'PENDING'
    RETURNING driver_id`);
  return rows.map((r) => r.driver_id);
}

export async function countPendingOffers(db: Db, rideId: string): Promise<number> {
  const { rows } = await db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM ride_requests WHERE ride_id = ${rideId} AND status = 'PENDING' AND expires_at > NOW()`);
  return rows[0]?.n ?? 0;
}

export async function findOffer(db: Db, offerId: string) {
  const { rows } = await db.execute<{
    id: string;
    ride_id: string;
    driver_id: string;
    status: string;
    expired: boolean;
  }>(sql`
    SELECT id, ride_id, driver_id, status, expires_at <= NOW() AS expired FROM ride_requests WHERE id = ${offerId}`);
  return rows[0];
}

/** Live offers for a driver: what the app re-fetches on reconnect (AI rule R-53). */
export async function pendingOffersForDriver(db: Db, driverId: string): Promise<RideOffer[]> {
  const { rows } = await db.execute<{
    id: string;
    ride_id: string;
    round_no: number;
    expires_at: Date;
    approx_lng: number;
    approx_lat: number;
    pickup_distance_m: number;
    trip_distance_m: number;
    stop_count: number;
    offered_fare_paise: string;
    payment_method: PaymentMethod;
  }>(sql`
    SELECT rr.id, rr.ride_id, rr.round_no, rr.expires_at,
           round(ST_X(r.pickup_location::geometry)::numeric, 2) AS approx_lng,
           round(ST_Y(r.pickup_location::geometry)::numeric, 2) AS approx_lat,
           rr.pickup_distance_m, r.estimated_distance_m AS trip_distance_m, rr.offered_fare_paise, r.payment_method,
           (SELECT count(*)::int FROM ride_stops s WHERE s.ride_id = r.id) AS stop_count
    FROM ride_requests rr JOIN rides r ON r.id = rr.ride_id
    WHERE rr.driver_id = ${driverId} AND rr.status = 'PENDING' AND rr.expires_at > NOW()
    ORDER BY rr.sent_at`);
  return rows.map((r) => ({
    offerId: r.id,
    rideId: r.ride_id,
    round: r.round_no,
    expiresAt: new Date(r.expires_at).toISOString(),
    approxPickup: { lng: Number(r.approx_lng), lat: Number(r.approx_lat) },
    pickupDistanceMeters: r.pickup_distance_m,
    tripDistanceMeters: r.trip_distance_m,
    stopCount: r.stop_count,
    offeredFarePaise: Number(r.offered_fare_paise),
    paymentMethod: r.payment_method,
  }));
}
