import type { ServiceType } from './statuses.ts';

// Ride lifecycle: IMPLEMENTATION_PLAN.md §5.1 and V1_SERVICES.md §7.
export const RIDE_STATUSES = [
  'SCHEDULED',
  'REQUESTED',
  'SEARCHING',
  'ACCEPTED',
  'DRIVER_ARRIVING',
  'DRIVER_ARRIVED',
  'OTP_VERIFIED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
  'NO_DRIVER_FOUND',
] as const;
export type RideStatus = (typeof RIDE_STATUSES)[number];

export const TERMINAL_RIDE_STATUSES = [
  'COMPLETED',
  'CANCELLED',
  'NO_DRIVER_FOUND',
] as const satisfies readonly RideStatus[];

/** Statuses covered by the one_active_ride_per_customer index. SCHEDULED is deliberately excluded. */
export const CUSTOMER_ACTIVE_RIDE_STATUSES = [
  'REQUESTED',
  'SEARCHING',
  'ACCEPTED',
  'DRIVER_ARRIVING',
  'DRIVER_ARRIVED',
  'OTP_VERIFIED',
  'IN_PROGRESS',
] as const satisfies readonly RideStatus[];

/** Statuses covered by the one_active_ride_per_driver index (from the PDF). */
export const DRIVER_ACTIVE_RIDE_STATUSES = [
  'ACCEPTED',
  'DRIVER_ARRIVING',
  'DRIVER_ARRIVED',
  'OTP_VERIFIED',
  'IN_PROGRESS',
] as const satisfies readonly RideStatus[];

export type TransitionActor = 'CUSTOMER' | 'DRIVER' | 'ADMIN' | 'SYSTEM';

export interface RideTransition {
  from: RideStatus;
  to: RideStatus;
  actors: readonly TransitionActor[];
  /** Limits the edge to these service types. Omitted = every service type. */
  services?: readonly ServiceType[];
  /** Human-readable guard; enforced by rides/state-machine.ts (Phase 4). */
  guard?: string;
}

export const RIDE_TRANSITIONS: readonly RideTransition[] = [
  { from: 'SCHEDULED', to: 'SEARCHING', actors: ['SYSTEM'], guard: 'at scheduled_at - 15 min' },
  { from: 'SCHEDULED', to: 'CANCELLED', actors: ['CUSTOMER', 'ADMIN'] },
  {
    from: 'SCHEDULED',
    to: 'CANCELLED',
    actors: ['SYSTEM'],
    guard:
      'still not started 10 min after scheduled_at (customer on another ride, or the worker was down)',
  },
  {
    from: 'REQUESTED',
    to: 'SEARCHING',
    actors: ['SYSTEM'],
    guard: 'pickup inside an active service area',
  },
  { from: 'REQUESTED', to: 'CANCELLED', actors: ['CUSTOMER', 'ADMIN'] },
  {
    from: 'SEARCHING',
    to: 'ACCEPTED',
    actors: ['DRIVER'],
    guard: 'valid unexpired offer (accept transaction)',
  },
  {
    from: 'SEARCHING',
    to: 'NO_DRIVER_FOUND',
    actors: ['SYSTEM'],
    guard: 'all rounds used or watchdog',
  },
  { from: 'SEARCHING', to: 'CANCELLED', actors: ['CUSTOMER', 'ADMIN'] },
  { from: 'ACCEPTED', to: 'DRIVER_ARRIVING', actors: ['DRIVER'] },
  {
    from: 'DRIVER_ARRIVING',
    to: 'DRIVER_ARRIVED',
    actors: ['DRIVER'],
    guard: 'within 200 m of pickup',
  },
  {
    from: 'DRIVER_ARRIVED',
    to: 'OTP_VERIFIED',
    actors: ['DRIVER'],
    guard: 'correct ride OTP, at most 5 attempts (RIDE, RENTAL, ride-along HELPER)',
  },
  {
    from: 'DRIVER_ARRIVED',
    to: 'IN_PROGRESS',
    actors: ['DRIVER'],
    services: ['PARCEL', 'HELPER'],
    guard: 'PARCEL: parcel photo uploaded; HELPER: goods-only booking and first task started',
  },
  {
    from: 'OTP_VERIFIED',
    to: 'IN_PROGRESS',
    actors: ['SYSTEM'],
    guard: 'same command as OTP check',
  },
  {
    from: 'IN_PROGRESS',
    to: 'COMPLETED',
    actors: ['DRIVER', 'ADMIN'],
    guard: 'final fare calculated; delivery OTP for PARCEL and HELPER',
  },
  {
    from: 'IN_PROGRESS',
    to: 'CANCELLED',
    actors: ['ADMIN'],
    guard: 'emergency or SOS, reason required',
  },
  // Cancellations before the trip starts. SYSTEM = a driver cancelled at the reassignment limit.
  ...(['ACCEPTED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED'] as const).flatMap((from) => [
    {
      from,
      to: 'CANCELLED' as const,
      actors: ['CUSTOMER', 'ADMIN', 'SYSTEM'] as const,
      guard: 'reason required',
    },
    // The only backward edge (loop rules B2): bounded by reassignment_count < 2.
    {
      from,
      to: 'SEARCHING' as const,
      actors: ['SYSTEM'] as const,
      guard: 'driver cancelled and reassignment_count < 2',
    },
  ]),
  {
    from: 'DRIVER_ARRIVED',
    to: 'CANCELLED',
    actors: ['DRIVER'],
    guard: 'reason CUSTOMER_NO_SHOW after 5 minutes waiting',
  },
];

export function isTerminalRideStatus(status: RideStatus): boolean {
  return (TERMINAL_RIDE_STATUSES as readonly RideStatus[]).includes(status);
}

export function findRideTransitions(from: RideStatus, to: RideStatus): RideTransition[] {
  return RIDE_TRANSITIONS.filter((t) => t.from === from && t.to === to);
}
