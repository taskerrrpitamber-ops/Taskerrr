import type { RideStatus } from './ride-status.ts';

// Phase 5 slice B: safety contracts (Q23 default, APP_PERMISSIONS.md §5, §12.4).

export interface EmergencyContact {
  id: string;
  name: string;
  phone: string;
}

export type SosStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';

export interface SosAlert {
  id: string;
  rideId: string;
  raisedAs: 'CUSTOMER' | 'DRIVER';
  raisedByName: string | null;
  status: SosStatus;
  location: { lng: number; lat: number } | null;
  note: string | null;
  createdAt: string;
  resolutionNote: string | null;
}

export interface ShareLink {
  url: string;
  token: string;
  /** The link also stops working as soon as the ride ends. */
  expiresAt: string;
}

/** What anyone with the link sees: enough to follow the ride, nothing more (no phone numbers). */
export interface SharedTrip {
  status: RideStatus;
  driverFirstName: string | null;
  vehicle: { typeName: string; color: string; model: string; registrationNumber: string } | null;
  driverLocation: { lng: number; lat: number } | null;
  dropAddress: string | null;
  updatedAt: string;
}
