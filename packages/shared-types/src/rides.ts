import type { RideStatus } from './ride-status.ts';
import type { RideStopStatus, RideStopType, ServiceType } from './statuses.ts';
import type { FareBreakdown } from './pricing.ts';

// Phase 4 booking contracts (IMPLEMENTATION_PLAN.md §5.1–5.3, APP_PERMISSIONS.md §5–6).

/** Q10: cash and online (UPI, card) at launch; wallet arrives in Phase 6. */
export const PAYMENT_METHODS = ['CASH', 'UPI', 'CARD', 'WALLET'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const BOOKABLE_PAYMENT_METHODS = [
  'CASH',
  'UPI',
  'CARD',
  'WALLET',
] as const satisfies readonly PaymentMethod[];

export interface RidePlace {
  lng: number;
  lat: number;
  address: string | null;
}

/** A stop between pickup and drop, in order (seq 1 = first). */
export interface RideStop {
  seq: number;
  type: RideStopType;
  lng: number;
  lat: number;
  address: string | null;
  status: RideStopStatus;
  arrivedAt: string | null;
  departedAt: string | null;
}

/** What the customer sees about the assigned driver (APP_PERMISSIONS.md §6). */
export interface AssignedDriver {
  firstName: string | null;
  /** Average stars from customers (2 decimals); null until the first rating. */
  rating: number | null;
  vehicle: {
    typeName: string;
    brand: string;
    model: string;
    color: string;
    registrationNumber: string;
  };
}

export interface Ride {
  id: string;
  status: RideStatus;
  /** Clients ignore socket events with a version at or below this (AI rule R-52). */
  statusVersion: number;
  serviceType: ServiceType;
  vehicleTypeCode: string;
  pickup: RidePlace;
  /** Stops between pickup and drop, in order; empty for a direct ride. */
  stops: RideStop[];
  drop: RidePlace;
  estimatedDistanceMeters: number;
  estimatedDurationSeconds: number;
  fare: FareBreakdown;
  /** Set at completion. Same as `fare` unless the trip ran well over the estimate (Q11). */
  finalFare: FareBreakdown | null;
  discountPaise: number;
  /** What the customer pays: (final fare, or the quote while the ride is open) minus the discount. */
  totalPaise: number;
  actualDistanceMeters: number | null;
  actualDurationSeconds: number | null;
  paymentMethod: PaymentMethod;
  searchRound: number;
  driver: AssignedDriver | null;
  requestedAt: string;
  /** Set for a booking made for later (Phase 8, Q55); the driver search starts 15 minutes before it. */
  scheduledAt: string | null;
  acceptedAt: string | null;
  arrivedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
}

/**
 * What a driver sees before accepting: approximate pickup (about 1 km), distances and fare.
 * The exact pickup and drop come after accepting (APP_PERMISSIONS.md §6, Q18).
 */
export interface RideOffer {
  offerId: string;
  rideId: string;
  round: number;
  expiresAt: string;
  approxPickup: { lng: number; lat: number };
  pickupDistanceMeters: number;
  tripDistanceMeters: number;
  /** Stops between pickup and drop (exact places come after accepting). */
  stopCount: number;
  offeredFarePaise: number;
  paymentMethod: PaymentMethod;
}

/** The 4-digit code the customer tells the driver at pickup (only the customer can read it). */
export interface RideOtp {
  otp: string;
}
