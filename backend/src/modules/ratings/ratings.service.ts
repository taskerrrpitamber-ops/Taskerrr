import type { Pool } from 'pg';
import type { AdminRating, RideRating } from '@taskerrr/shared-types';
import { dbOf } from '../../db/client.ts';
import { AppError } from '../../shared/errors.ts';
import { withTransaction } from '../../shared/transaction.ts';
import { recordAudit } from '../audit/audit.repository.ts';
import { findDriverForDispatchLocked, setDriverRating } from '../drivers/drivers.repository.ts';
import { findRide } from '../rides/rides.repository.ts';
import * as repo from './ratings.repository.ts';

export function createRatingsService(deps: { pool: Pool }) {
  const { pool } = deps;
  const db = dbOf(pool);

  /** Which side of the ride the caller is on; anyone else gets 404 (AI rule R-41). */
  async function sideOf(userId: string, rideId: string) {
    const record = await findRide(db, rideId);
    if (!record) throw new AppError('NOT_FOUND', 'Not found');
    if (record.customerId === userId) return { record, role: 'CUSTOMER' as const };
    if (record.driverUserId === userId) return { record, role: 'DRIVER' as const };
    throw new AppError('NOT_FOUND', 'Not found');
  }

  return {
    /**
     * APP_PERMISSIONS.md §5: the customer rates the driver and the driver rates the customer, on a completed
     * ride, once each. The driver's average is updated in the same transaction (plan Phase 7).
     */
    async rate(
      userId: string,
      rideId: string,
      input: { score: number; comment?: string | undefined },
    ): Promise<RideRating> {
      const { record, role } = await sideOf(userId, rideId);
      if (record.ride.status !== 'COMPLETED')
        throw new AppError('INVALID_STATE', 'You can rate a ride once it is completed');
      const revieweeId = role === 'CUSTOMER' ? record.driverUserId : record.customerId;
      if (!revieweeId) throw new AppError('INVALID_STATE', 'This ride has no one to rate');
      const comment = input.comment ? input.comment : null;

      return withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const rating = await repo.insertRating(tx, {
          rideId,
          reviewerId: userId,
          revieweeId,
          reviewerRole: role,
          score: input.score,
          comment,
        });
        if (!rating) throw new AppError('ALREADY_RATED', 'You have already rated this ride');
        if (role === 'CUSTOMER' && record.driverId) {
          // Lock the driver first, then read: in READ COMMITTED the next statement sees every rating committed
          // by transactions that held this lock before us, so parallel ratings never lose a count.
          await findDriverForDispatchLocked(tx, record.driverId);
          await setDriverRating(
            tx,
            record.driverId,
            await repo.ratingSummary(tx, revieweeId, 'CUSTOMER'),
          );
        }
        return rating;
      });
    },

    async mine(userId: string, rideId: string): Promise<{ rating: RideRating | null }> {
      await sideOf(userId, rideId);
      return { rating: await repo.findMyRating(db, rideId, userId) };
    },

    myScores: (userId: string, rideIds: string[]) => repo.myScores(db, userId, rideIds),

    list: (filter: { revieweeId?: string | undefined; limit: number }): Promise<AdminRating[]> =>
      repo.listRatings(db, {
        limit: filter.limit,
        ...(filter.revieweeId ? { revieweeId: filter.revieweeId } : {}),
      }),

    /** Admin: hide an abusive comment. The score stays; the row is never deleted. Audited. */
    async hide(
      adminId: string,
      ratingId: string,
      reason: string,
      requestId?: string,
    ): Promise<void> {
      await withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        const outcome = await repo.hideComment(tx, ratingId, adminId, reason);
        if (outcome === 'NOT_FOUND') throw new AppError('NOT_FOUND', 'Not found');
        if (outcome === 'HIDDEN') {
          await recordAudit(tx, {
            actorId: adminId,
            action: 'RATING_COMMENT_HIDDEN',
            entityType: 'rating',
            entityId: ratingId,
            reason,
            requestId: requestId ?? null,
          });
        }
      });
    },
  };
}

export type RatingsService = ReturnType<typeof createRatingsService>;
