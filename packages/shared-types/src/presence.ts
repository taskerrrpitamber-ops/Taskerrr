import type { RideOffer, Ride } from './rides.ts';
import type { SosAlert } from './safety.ts';

// Phase 4 slice B: driver presence and realtime payloads (plan §5.4, AI rule R-52).

export interface LocationUpdate {
  lng: number;
  lat: number;
  /** Device time in ms since epoch. Updates older than the last accepted one are dropped (loop rules C). */
  ts: number;
  heading?: number;
  speed?: number;
}

export interface LocationAck {
  accepted: boolean;
  reason?: 'OUT_OF_ORDER' | 'IMPOSSIBLE_JUMP';
}

export interface PresenceState {
  online: boolean;
  availability: 'OFFLINE' | 'AVAILABLE' | 'BUSY';
  vehicleId: string | null;
}

/** Socket event payloads, by event name (SOCKET_EVENTS). */
export interface SocketPayloads {
  'ride:offer': RideOffer;
  'ride:offer_withdrawn': { rideId: string };
  'ride:status': Ride;
  'driver:location': { rideId: string; lng: number; lat: number; ts: number };
  /** To admins (room `admin:ops`). */
  'sos:raised': SosAlert;
  /** To the ride's customer and driver when its payment changes. */
  'payment:updated': { rideId: string; status: string };
  /** To the other side of a ride's chat; the app fetches the chat over REST (no message text on the socket). */
  'chat:message': { rideId: string; messageId: string };
}
