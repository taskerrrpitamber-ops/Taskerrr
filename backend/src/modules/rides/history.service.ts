import type { Pool } from 'pg';
import type { RideHistoryPage } from '@taskerrr/shared-types';
import { dbOf } from '../../db/client.ts';
import { decodeCursor, encodeCursor } from '../../shared/cursor.ts';
import { AppError } from '../../shared/errors.ts';
import { findDriverForDispatch } from '../drivers/drivers.repository.ts';
import { listRides } from './rides.repository.ts';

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
    const at = decodeCursor(query.cursor);
    const { rides, next } = await listRides(db, owner, {
      before: at && { requestedAtMicros: at.micros, id: at.id },
      limit: query.limit,
    });
    const scores = await scoresOf(
      userId,
      rides.map((r) => r.id),
    );
    return {
      items: rides.map((ride) => ({ ...ride, myRating: scores.get(ride.id) ?? null })),
      nextCursor: next ? encodeCursor({ micros: next.requestedAtMicros, id: next.id }) : null,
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
