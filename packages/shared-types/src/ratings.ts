import type { Ride } from './rides.ts';

/** Phase 7 (Q20 default: two-way). One rating per person per ride, 1–5 stars. */
export interface RideRating {
  rideId: string;
  score: number;
  comment: string | null;
  createdAt: string;
}

/** A ride in the history list, with the caller's own rating of it (null = not rated yet). */
export type RideHistoryItem = Ride & { myRating: number | null };

export interface RideHistoryPage {
  items: RideHistoryItem[];
  /** Pass back as `cursor` for the next (older) page; null on the last page. */
  nextCursor: string | null;
}

/** Admin moderation view (APP_PERMISSIONS.md §5: view all, hide abusive comments). */
export interface AdminRating {
  id: string;
  rideId: string;
  reviewerId: string;
  revieweeId: string;
  reviewerRole: 'CUSTOMER' | 'DRIVER';
  score: number;
  comment: string | null;
  isHidden: boolean;
  createdAt: string;
}
