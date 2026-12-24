import {
  Button,
  colors,
  ErrorText,
  errorMessage,
  Hint,
  Screen,
  Title,
  useRealtime,
  useRealtimeEvent,
  useSession,
} from '@taskerrr/mobile-shared';
import type { Ride } from '@taskerrr/shared-types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { ACTIVE_RIDE_KEY } from './CustomerHomeScreen.tsx';
import { metersBetween, rupees } from './format.ts';

const REASONS = ['Plans changed', 'Driver is too far', 'Booked by mistake'];

export function RideScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { authed } = useSession();
  const { resyncTick } = useRealtime();
  const queryClient = useQueryClient();
  const key = ['ride', id];
  const ride = useQuery({ queryKey: key, queryFn: () => authed((api) => api.ride(id)), retry: 2 });
  const [driverAt, setDriverAt] = useState<{ lng: number; lat: number } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Missed events are fine: re-fetch on every reconnect and return to the app (AI rule R-53).
  const { refetch } = ride;
  useEffect(() => {
    if (resyncTick > 0) void refetch();
  }, [resyncTick, refetch]);

  // Only newer versions replace what we show (AI rule R-52).
  useRealtimeEvent('ride:status', (next) => {
    if (next.id !== id) return;
    queryClient.setQueryData<Ride>(key, (prev) =>
      prev && prev.statusVersion >= next.statusVersion ? prev : next,
    );
    void queryClient.invalidateQueries({ queryKey: ACTIVE_RIDE_KEY });
  });
  useRealtimeEvent(
    'driver:location',
    (loc) => loc.rideId === id && setDriverAt({ lng: loc.lng, lat: loc.lat }),
  );

  async function cancel(reason: string) {
    setCancelling(true);
    setError(null);
    try {
      queryClient.setQueryData(key, await authed((api) => api.cancelRide(id, reason)));
      await queryClient.invalidateQueries({ queryKey: ACTIVE_RIDE_KEY });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setCancelling(false);
    }
  }

  const r = ride.data;
  if (!r)
    return (
      <Screen>
        {ride.error ? <ErrorText message={errorMessage(ride.error)} /> : <ActivityIndicator />}
      </Screen>
    );
  const canCancel = [
    'REQUESTED',
    'SEARCHING',
    'ACCEPTED',
    'DRIVER_ARRIVING',
    'DRIVER_ARRIVED',
  ].includes(r.status);

  return (
    <Screen>
      {r.status === 'SEARCHING' || r.status === 'REQUESTED' ? (
        <>
          <Title>Finding your driver…</Title>
          <ActivityIndicator size="large" />
          <Hint>
            Asking drivers nearby
            {r.searchRound > 1 ? `, now a little further out (round ${r.searchRound})` : ''}.
          </Hint>
        </>
      ) : null}

      {r.driver &&
      ['ACCEPTED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'OTP_VERIFIED', 'IN_PROGRESS'].includes(
        r.status,
      ) ? (
        <>
          <Title>
            {r.status === 'DRIVER_ARRIVED'
              ? 'Your driver has arrived'
              : 'Your driver is on the way'}
          </Title>
          <View style={styles.card}>
            <Text style={styles.big}>{r.driver.firstName ?? 'Your driver'}</Text>
            <Text style={styles.plate}>{r.driver.vehicle.registrationNumber}</Text>
            <Text style={styles.sub}>
              {r.driver.vehicle.color} {r.driver.vehicle.brand} {r.driver.vehicle.model} ·{' '}
              {r.driver.vehicle.typeName}
            </Text>
            {driverAt ? (
              <Text style={styles.sub}>
                About {Math.max(50, Math.round(metersBetween(driverAt, r.pickup) / 50) * 50)} m away
              </Text>
            ) : null}
          </View>
        </>
      ) : null}

      {r.status === 'NO_DRIVER_FOUND' ? (
        <>
          <Title>No driver found</Title>
          <Hint>All nearby drivers are busy right now. Please try again in a few minutes.</Hint>
          <Button title="Try again" onPress={() => router.replace('/book')} />
        </>
      ) : null}
      {r.status === 'CANCELLED' ? (
        <>
          <Title>Ride cancelled</Title>
          {r.cancellationReason ? <Hint>{r.cancellationReason}</Hint> : null}
          <Button title="Book another ride" onPress={() => router.replace('/book')} />
        </>
      ) : null}

      <Text style={styles.sub}>
        {rupees(r.totalPaise)} · {r.paymentMethod === 'CASH' ? 'Cash' : r.paymentMethod}
      </Text>
      <ErrorText message={error} />
      {canCancel ? (
        <View style={{ gap: 4, marginTop: 'auto' }}>
          <Hint>Cancel ride:</Hint>
          {REASONS.map((reason) => (
            <Button
              key={reason}
              title={reason}
              kind="plain"
              busy={cancelling}
              onPress={() => void cancel(reason)}
            />
          ))}
        </View>
      ) : (
        <Button title="Home" kind="plain" onPress={() => router.replace('/home')} />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 16, gap: 4 },
  big: { fontSize: 22, fontWeight: '700', color: colors.ink },
  plate: { fontSize: 20, fontWeight: '700', letterSpacing: 1, color: colors.ink },
  sub: { fontSize: 15, color: colors.muted },
});
