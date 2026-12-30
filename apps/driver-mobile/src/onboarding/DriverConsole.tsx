import {
  Button,
  colors,
  currentLngLat,
  ErrorText,
  errorMessage,
  Hint,
  LocationUnavailableError,
  useRealtime,
  useRealtimeEvent,
  useSession,
} from '@taskerrr/mobile-shared';
import {
  isTerminalRideStatus,
  type DriverProfile,
  type Ride,
  type RideOffer,
} from '@taskerrr/shared-types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { TripPanel, TripSummary } from './TripPanel.tsx';
import { useLocationSharing } from './useLocationSharing.ts';

const rupees = (paise: number) => `₹${Math.round(paise / 100)}`;
const km = (m: number) => `${(m / 1000).toFixed(1)} km`;

function OfferCard({
  offer,
  onAnswer,
}: {
  offer: RideOffer;
  onAnswer: (accept: boolean) => Promise<void>;
}) {
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const secondsLeft = Math.max(0, Math.ceil((Date.parse(offer.expiresAt) - now) / 1000));
  // A display countdown only; it stops at zero and when the card goes away (loop rules B7).
  useEffect(() => {
    if (secondsLeft === 0) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [secondsLeft]);
  if (secondsLeft === 0) return null;

  const answer = async (accept: boolean) => {
    setBusy(true);
    try {
      await onAnswer(accept);
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={styles.offer}>
      <View style={styles.offerTop}>
        <Text style={styles.fare}>{rupees(offer.offeredFarePaise)}</Text>
        <Text style={styles.countdown}>{secondsLeft}s</Text>
      </View>
      <Text style={styles.sub}>
        Pickup {km(offer.pickupDistanceMeters)} away · trip {km(offer.tripDistanceMeters)} ·{' '}
        {offer.stopCount > 0
          ? `${offer.stopCount} ${offer.stopCount === 1 ? 'stop' : 'stops'} · `
          : ''}
        {offer.paymentMethod === 'CASH' ? 'Cash' : 'Online'}
      </Text>
      <View style={styles.row}>
        <View style={{ flex: 1 }}>
          <Button title="Accept" busy={busy} onPress={() => void answer(true)} />
        </View>
        <View style={{ flex: 1 }}>
          <Button title="Decline" kind="plain" busy={busy} onPress={() => void answer(false)} />
        </View>
      </View>
    </View>
  );
}

/** For approved drivers: online toggle, location sharing, live offers, current ride. */
export function DriverConsole({ profile }: { profile: DriverProfile }) {
  const { authed } = useSession();
  const { resyncTick, connected } = useRealtime();
  const queryClient = useQueryClient();
  const usable = profile.vehicles.filter(
    (v) => v.verificationStatus === 'APPROVED' && v.isActive && v.vehicleType.isActive,
  );
  const [vehicleId, setVehicleId] = useState(usable[0]?.id ?? null);
  const [error, setError] = useState<string | null>(null);
  const [finished, setFinished] = useState<Ride | null>(null);
  const [toggling, setToggling] = useState(false);

  const presence = useQuery({
    queryKey: ['presence'],
    queryFn: () => authed((api) => api.presence()),
    retry: 2,
  });
  const offers = useQuery({
    queryKey: ['offers'],
    queryFn: () => authed((api) => api.driverOffers()),
    retry: 2,
  });
  const current = useQuery({
    queryKey: ['driver-ride'],
    queryFn: () => authed((api) => api.driverActiveRide()),
    retry: 2,
  });
  const online = presence.data?.online ?? false;
  useLocationSharing(online);

  // Re-fetch everything after reconnecting or returning to the app (AI rule R-53).
  useEffect(() => {
    if (resyncTick === 0) return;
    void queryClient.invalidateQueries({ queryKey: ['presence'] });
    void queryClient.invalidateQueries({ queryKey: ['offers'] });
    void queryClient.invalidateQueries({ queryKey: ['driver-ride'] });
  }, [resyncTick, queryClient]);

  useRealtimeEvent('ride:offer', (offer) =>
    queryClient.setQueryData<{ items: RideOffer[] }>(['offers'], (prev) => ({
      items: [...(prev?.items ?? []).filter((o) => o.offerId !== offer.offerId), offer],
    })),
  );
  useRealtimeEvent('ride:offer_withdrawn', ({ rideId }) =>
    queryClient.setQueryData<{ items: RideOffer[] }>(['offers'], (prev) => ({
      items: (prev?.items ?? []).filter((o) => o.rideId !== rideId),
    })),
  );
  /** One place that applies ride updates (socket, accept, trip steps). Older versions never win (AI rule R-52). */
  function applyRide(ride: Ride) {
    const prev = queryClient.getQueryData<{ ride: Ride | null }>(['driver-ride'])?.ride ?? null;
    if (prev && prev.id === ride.id && prev.statusVersion >= ride.statusVersion) return;
    if (isTerminalRideStatus(ride.status)) setFinished(ride);
    const active = [
      'ACCEPTED',
      'DRIVER_ARRIVING',
      'DRIVER_ARRIVED',
      'OTP_VERIFIED',
      'IN_PROGRESS',
    ].includes(ride.status);
    // SEARCHING here means this driver cancelled and the ride went back to dispatch: it simply leaves the screen.
    queryClient.setQueryData(['driver-ride'], { ride: active ? ride : null });
    void queryClient.invalidateQueries({ queryKey: ['presence'] });
  }
  useRealtimeEvent('ride:status', applyRide);

  async function toggle(next: boolean) {
    setToggling(true);
    setError(null);
    try {
      if (next) {
        if (!vehicleId) throw new Error('Choose a vehicle first');
        const here = await currentLngLat();
        queryClient.setQueryData(
          ['presence'],
          await authed((api) => api.goOnline({ vehicleId, ...here })),
        );
      } else {
        queryClient.setQueryData(['presence'], await authed((api) => api.goOffline()));
      }
    } catch (e) {
      setError(
        e instanceof LocationUnavailableError || (e instanceof Error && !('status' in e))
          ? e.message
          : errorMessage(e),
      );
    } finally {
      setToggling(false);
    }
  }

  async function answer(offer: RideOffer, accept: boolean) {
    setError(null);
    try {
      if (accept) {
        const ride = await authed((api) => api.acceptOffer(offer.offerId));
        applyRide(ride);
      } else {
        await authed((api) => api.declineOffer(offer.offerId));
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      queryClient.setQueryData<{ items: RideOffer[] }>(['offers'], (prev) => ({
        items: (prev?.items ?? []).filter((o) => o.offerId !== offer.offerId),
      }));
      void queryClient.invalidateQueries({ queryKey: ['presence'] });
    }
  }

  const ride = current.data?.ride ?? null;
  return (
    <View style={{ gap: 12 }}>
      <View style={styles.toggle}>
        <View>
          <Text style={styles.big}>
            {online ? (ride ? 'On a ride' : "You're online") : "You're offline"}
          </Text>
          <Text style={styles.sub}>
            {online
              ? connected
                ? 'Receiving ride requests'
                : 'Reconnecting…'
              : 'Go online to receive rides'}
          </Text>
        </View>
        <Switch
          value={online}
          disabled={toggling || Boolean(ride)}
          onValueChange={(v) => void toggle(v)}
        />
      </View>
      {!online && usable.length > 1 ? (
        <View style={styles.row}>
          {usable.map((v) => (
            <Pressable
              key={v.id}
              onPress={() => setVehicleId(v.id)}
              style={[styles.chip, vehicleId === v.id && styles.chipOn]}
            >
              <Text style={[styles.sub, vehicleId === v.id && { color: colors.onAccent }]}>
                {v.vehicleType.name} · {v.registrationNumber}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <ErrorText message={error} />
      {finished ? <TripSummary ride={finished} onDone={() => setFinished(null)} /> : null}
      {!finished && ride ? <TripPanel ride={ride} onUpdate={applyRide} /> : null}
      {!ride && !finished && online
        ? (offers.data?.items ?? []).map((o) => (
            <OfferCard key={o.offerId} offer={o} onAnswer={(accept) => answer(o, accept)} />
          ))
        : null}
      {!ride && !finished && online && (offers.data?.items.length ?? 0) === 0 ? (
        <Hint>Waiting for ride requests near you…</Hint>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  toggle: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 12,
    padding: 16,
  },
  big: { fontSize: 18, fontWeight: '700', color: colors.ink },
  sub: { fontSize: 14, color: colors.muted },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  chip: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 20,
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  chipOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  offer: { borderWidth: 2, borderColor: colors.accent, borderRadius: 12, padding: 16, gap: 8 },
  offerTop: { flexDirection: 'row', justifyContent: 'space-between' },
  fare: { fontSize: 26, fontWeight: '800', color: colors.ink },
  countdown: { fontSize: 20, fontWeight: '700', color: colors.danger },
  ride: { backgroundColor: colors.surfaceAlt, borderRadius: 12, padding: 16, gap: 4 },
});
