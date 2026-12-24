import { sql, type SQL } from 'drizzle-orm';
import { RIDE_TRANSITIONS, type RideStatus, type TransitionActor } from '@taskerrr/shared-types';
import type { Db } from '../../db/client.ts';

// The ONLY code that changes rides.ride_status (AI rule R-13, loop rules B2). Each change is one conditional
// UPDATE (AI rule R-32), bumps status_version and writes one ride_status_history row.

export interface Actor {
  kind: TransitionActor;
  /** NULL for system events. */
  userId: string | null;
}

export interface TransitionInput {
  rideId: string;
  from: readonly RideStatus[];
  to: RideStatus;
  actor: Actor;
  reason?: string | null;
  /** Extra columns to set in the same UPDATE (e.g. cancelled_at). Keys are trusted column names. */
  set?: Record<string, SQL | string | number | null>;
  /** Extra conditions for the same UPDATE (e.g. ownership: customer_id = $userId). */
  where?: SQL;
}

export interface TransitionResult {
  previousStatus: RideStatus;
  statusVersion: number;
}

/** A programming error, not a user error: the code asked for a move the transition table doesn't allow. */
export function assertAllowed(
  from: readonly RideStatus[],
  to: RideStatus,
  actor: TransitionActor,
): void {
  for (const f of from) {
    if (!RIDE_TRANSITIONS.some((t) => t.from === f && t.to === to && t.actors.includes(actor))) {
      throw new Error(`Ride transition ${f} → ${to} is not allowed for ${actor}`);
    }
  }
}

async function recordHistory(
  db: Db,
  rideId: string,
  previous: RideStatus | null,
  next: RideStatus,
  actor: Actor,
  reason: string | null,
  version: number,
) {
  await db.execute(sql`
    INSERT INTO ride_status_history (ride_id, previous_status, new_status, changed_by, reason, status_version)
    VALUES (${rideId}, ${previous}, ${next}, ${actor.userId}, ${reason}, ${version})`);
}

/** History row for a ride that was just inserted (no previous status). */
export async function recordCreation(
  db: Db,
  rideId: string,
  status: RideStatus,
  actor: Actor,
): Promise<void> {
  await recordHistory(db, rideId, null, status, actor, null, 1);
}

/** Returns null when the ride is not in any of the `from` states (or fails `where`): the caller decides 404 vs 409. */
export async function transitionRide(
  db: Db,
  input: TransitionInput,
): Promise<TransitionResult | null> {
  assertAllowed(input.from, input.to, input.actor.kind);
  const extra = Object.entries(input.set ?? {}).map(
    ([column, value]) => sql`, ${sql.identifier(column)} = ${value}`,
  );
  const { rows } = await db.execute<{ previous_status: RideStatus; status_version: number }>(sql`
    WITH target AS (
      SELECT id, ride_status FROM rides
      WHERE id = ${input.rideId}
        AND ride_status IN (${sql.join(
          input.from.map((f) => sql`${f}`),
          sql`, `,
        )})
        ${input.where ? sql`AND ${input.where}` : sql``}
      FOR UPDATE
    )
    UPDATE rides r SET ride_status = ${input.to}, status_version = r.status_version + 1, updated_at = NOW()
      ${sql.join(extra, sql``)}
    FROM target WHERE r.id = target.id
    RETURNING target.ride_status AS previous_status, r.status_version`);
  const row = rows[0];
  if (!row) return null;
  await recordHistory(
    db,
    input.rideId,
    row.previous_status,
    input.to,
    input.actor,
    input.reason ?? null,
    row.status_version,
  );
  return { previousStatus: row.previous_status, statusVersion: row.status_version };
}

/**
 * The accept race (IMPLEMENTATION_PLAN.md §5.3). The ride row is locked FIRST (loop rules B1), and the UPDATE
 * only succeeds while the ride is still open AND this driver holds a live offer AND the vehicle fits the ride.
 * Returns null when someone else won (or the offer expired). A unique violation on one_active_ride_per_driver
 * propagates to the caller (driver already busy: never retried).
 */
export async function assignDriverToRide(
  db: Db,
  input: { rideId: string; driverId: string; vehicleId: string; driverUserId: string },
): Promise<{ statusVersion: number } | null> {
  assertAllowed(['SEARCHING'], 'ACCEPTED', 'DRIVER');
  const { rows } = await db.execute<{ status_version: number }>(sql`
    UPDATE rides SET driver_id = ${input.driverId}, vehicle_id = ${input.vehicleId}, ride_status = 'ACCEPTED',
                     accepted_at = NOW(), status_version = status_version + 1, updated_at = NOW()
    WHERE id = ${input.rideId}
      AND driver_id IS NULL
      AND ride_status = 'SEARCHING'
      AND EXISTS (SELECT 1 FROM ride_requests
                  WHERE ride_id = ${input.rideId} AND driver_id = ${input.driverId}
                    AND status = 'PENDING' AND expires_at > NOW())
      AND EXISTS (SELECT 1 FROM vehicles v
                  WHERE v.id = ${input.vehicleId} AND v.driver_id = ${input.driverId}
                    AND v.vehicle_type_id = rides.vehicle_type_id
                    AND v.verification_status = 'APPROVED' AND v.is_active)
    RETURNING status_version`);
  const row = rows[0];
  if (!row) return null;
  await recordHistory(
    db,
    input.rideId,
    'SEARCHING',
    'ACCEPTED',
    { kind: 'DRIVER', userId: input.driverUserId },
    null,
    row.status_version,
  );
  return { statusVersion: row.status_version };
}
