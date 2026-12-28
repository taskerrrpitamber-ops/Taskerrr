import type { Pool } from 'pg';
import type { RideHistoryPage } from '@taskerrr/shared-types';
import { dbOf } from '../../db/client.ts';
import { AppError } from '../../shared/errors.ts';
import { findDriverForDispatch } from '../drivers/drivers.repository.ts';
import { listRides, type HistoryCursor } from './rides.repository.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The cursor is opaque to clients: base64url of "<microseconds>|<ride id>". */
export function encodeCursor(c: HistoryCursor): string {
  return Buffer.from(`${c.requestedAtMicros}|${c.id}`).toString('base64url');
}

export function decodeCursor(cursor: string | undefined): HistoryCursor | null {
  if (cursor === undefined) return null;
  const [micros, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (!micros || !/^\d{1,19}$/.test(micros) || !id || !UUID.test(id))
    throw new AppError('VALIDATION_FAILED', 'Invalid cursor');
  return { requestedAtMicros: micros, id };
}

/**
 * Ride history (APP_PERMISSIONS.md §5): customers see their own rides, drivers the trips they drove.
 * `scoresOf` comes from the ratings module, which owns the ratings table (AI rule R-11).
 */
export function createHistoryService(deps: {
  pool: Pool;
  scoresOf: (userId: string, rideIds: string[]) => Promise<Map<string, number>>;
}) {
  const { pool, scoresOf } = deps;
  const db = dbOf(pool);

  async function page(
    userId: string,
    owner: { customerId: string } | { driverId: string },
    query: { cursor?: string | undefined; limit: number },
  ): Promise<RideHistoryPage> {
    const { rides, next } = await listRides(db, owner, {
      before: decodeCursor(query.cursor),
      limit: query.limit,
    });
    const scores = await scoresOf(
      userId,
      rides.map((r) => r.id),
    );
    return {
      items: rides.map((ride) => ({ ...ride, myRating: scores.get(ride.id) ?? null })),
      nextCursor: next ? encodeCursor(next) : null,
    };
  }

  return {
    customerHistory: (userId: string, query: { cursor?: string | undefined; limit: number }) =>
      page(userId, { customerId: userId }, query),

    async driverTrips(userId: string, query: { cursor?: string | undefined; limit: number }) {
      const driver = await findDriverForDispatch(db, userId);
      if (!driver) throw new AppError('NOT_FOUND', 'You are not a driver');
      return page(userId, { driverId: driver.id }, query);
    },
  };
}

export type HistoryService = ReturnType<typeof createHistoryService>;
