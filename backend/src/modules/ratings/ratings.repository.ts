import { sql } from 'drizzle-orm';
import type { AdminRating, RideRating } from '@taskerrr/shared-types';
import type { Db } from '../../db/client.ts';

type ReviewerRole = 'CUSTOMER' | 'DRIVER';
type RatingRow = {
  id: string;
  ride_id: string;
  reviewer_id: string;
  reviewee_id: string;
  reviewer_role: ReviewerRole;
  score: number;
  comment: string | null;
  is_hidden: boolean;
  created_at: Date;
};

const toRideRating = (r: RatingRow): RideRating => ({
  rideId: r.ride_id,
  score: r.score,
  comment: r.comment,
  createdAt: new Date(r.created_at).toISOString(),
});

/** Returns null when this person already rated this ride (unique constraint, Phase 7 "rate once"). */
export async function insertRating(
  db: Db,
  r: {
    rideId: string;
    reviewerId: string;
    revieweeId: string;
    reviewerRole: ReviewerRole;
    score: number;
    comment: string | null;
  },
): Promise<RideRating | null> {
  const { rows } = await db.execute<RatingRow>(sql`
    INSERT INTO ratings (ride_id, reviewer_id, reviewee_id, reviewer_role, score, comment)
    VALUES (${r.rideId}, ${r.reviewerId}, ${r.revieweeId}, ${r.reviewerRole}, ${r.score}, ${r.comment})
    ON CONFLICT ON CONSTRAINT ratings_one_per_reviewer_per_ride DO NOTHING
    RETURNING *`);
  return rows[0] ? toRideRating(rows[0]) : null;
}

/** Average (2 decimals) and count of the stars a person received in one role. Hidden comments still count. */
export async function ratingSummary(
  db: Db,
  revieweeId: string,
  fromRole: ReviewerRole,
): Promise<{ average: number | null; count: number }> {
  const { rows } = await db.execute<{ average: string | null; count: number }>(sql`
    SELECT ROUND(AVG(score)::numeric, 2) AS average, COUNT(*)::int AS count
    FROM ratings WHERE reviewee_id = ${revieweeId} AND reviewer_role = ${fromRole}`);
  const row = rows[0];
  return { average: row?.average == null ? null : Number(row.average), count: row?.count ?? 0 };
}

export async function findMyRating(
  db: Db,
  rideId: string,
  reviewerId: string,
): Promise<RideRating | null> {
  const { rows } = await db.execute<RatingRow>(sql`
    SELECT * FROM ratings WHERE ride_id = ${rideId} AND reviewer_id = ${reviewerId}`);
  return rows[0] ? toRideRating(rows[0]) : null;
}

/** The caller's own scores for a page of rides (history list), without one query per ride. */
export async function myScores(
  db: Db,
  reviewerId: string,
  rideIds: string[],
): Promise<Map<string, number>> {
  if (rideIds.length === 0) return new Map();
  const { rows } = await db.execute<{ ride_id: string; score: number }>(sql`
    SELECT ride_id, score FROM ratings
    WHERE reviewer_id = ${reviewerId} AND ride_id IN (${sql.join(
      rideIds.map((id) => sql`${id}`),
      sql`, `,
    )})`);
  return new Map(rows.map((r) => [r.ride_id, r.score]));
}

export async function listRatings(
  db: Db,
  filter: { revieweeId?: string; limit: number },
): Promise<AdminRating[]> {
  const where = filter.revieweeId ? sql`WHERE reviewee_id = ${filter.revieweeId}` : sql``;
  const { rows } = await db.execute<RatingRow>(sql`
    SELECT * FROM ratings ${where} ORDER BY created_at DESC, id DESC LIMIT ${filter.limit}`);
  return rows.map((r) => ({
    id: r.id,
    rideId: r.ride_id,
    reviewerId: r.reviewer_id,
    revieweeId: r.reviewee_id,
    reviewerRole: r.reviewer_role,
    score: r.score,
    comment: r.comment,
    isHidden: r.is_hidden,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

/** Hides an abusive comment (the row and its score stay). Returns false if it was already hidden. */
export async function hideComment(
  db: Db,
  ratingId: string,
  adminId: string,
  reason: string,
): Promise<'HIDDEN' | 'ALREADY_HIDDEN' | 'NOT_FOUND'> {
  const { rows } = await db.execute(sql`
    UPDATE ratings SET is_hidden = true, hidden_by = ${adminId}, hidden_reason = ${reason}
    WHERE id = ${ratingId} AND NOT is_hidden RETURNING id`);
  if (rows.length > 0) return 'HIDDEN';
  const { rows: exists } = await db.execute(sql`SELECT 1 FROM ratings WHERE id = ${ratingId}`);
  return exists.length > 0 ? 'ALREADY_HIDDEN' : 'NOT_FOUND';
}
