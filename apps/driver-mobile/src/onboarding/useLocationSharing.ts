import { useRealtime, useSession } from '@taskerrr/mobile-shared';
import type { LocationAck } from '@taskerrr/shared-types';
import * as Location from 'expo-location';
import { useEffect } from 'react';

/** Plan §5.4: about every 3 s while online. Socket first, HTTP when the socket is down. Never retried. */
const INTERVAL_MS = 3000;

export function useLocationSharing(online: boolean) {
  const { socket, connected } = useRealtime();
  const { authed } = useSession();

  useEffect(() => {
    if (!online) return;
    let subscription: Location.LocationSubscription | null = null;
    let cancelled = false;
    void Location.watchPositionAsync(
      { accuracy: Location.Accuracy.High, timeInterval: INTERVAL_MS, distanceInterval: 0 },
      (position) => {
        const update = {
          lng: position.coords.longitude,
          lat: position.coords.latitude,
          ts: Math.round(position.timestamp),
        };
        if (socket && connected)
          socket.emit('driver:location', update, (_ack: LocationAck) => undefined);
        else void authed((api) => api.sendLocation(update)).catch(() => undefined); // the next fix replaces it
      },
    ).then((sub) => {
      if (cancelled) sub.remove();
      else subscription = sub;
    });
    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, [online, socket, connected, authed]);
}
