import {
  Button,
  colors,
  ErrorText,
  errorMessage,
  Hint,
  RateRide,
  Screen,
  SosButton,
  Title,
  useRealtime,
  useRealtimeEvent,
  useSession,
} from '@taskerrr/mobile-shared';
import type { Ride } from '@taskerrr/shared-types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { ACTIVE_RIDE_KEY } from './CustomerHomeScreen.tsx';
import { km, metersBetween, rupees } from './format.ts';
import { PaymentPanel } from './PaymentPanel.tsx';

const REASONS = ['Plans changed', 'Driver is too far', 'Booked by mistake'];
const PICKUP_PHASE = ['ACCEPTED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED'];
const ON_TRIP = ['OTP_VERIFIED', 'IN_PROGRESS'];

export function RideScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { authed } = useSession();
  const { resyncTick } = useRealtime();
  const queryClient = useQueryClient();
  const key = ['ride', id];
  const ride = useQuery({ queryKey: key, queryFn: () => authed((api) => api.ride(id)), retry: 2 });
  const status = ride.data?.status;
  // The ride code is only readable until the trip starts (APP_PERMISSIONS.md §5).
  const otp = useQuery({
    queryKey: ['ride-otp', id],
    queryFn: () => authed((api) => api.rideOtp(id)),
    enabled: status !== undefined && PICKUP_PHASE.includes(status),
    retry: 1,
  });
  const [driverAt, setDriverAt] = useState<{ lng: number; lat: number } | null>(null);
  const [busy, setBusy] = useState(false);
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

  async function act(step: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await step();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const cancel = (reason: string) =>
    act(async () => {
      queryClient.setQueryData(key, await authed((api) => api.cancelRide(id, reason)));
      await queryClient.invalidateQueries({ queryKey: ACTIVE_RIDE_KEY });
    });
  const share = () =>
    act(async () => {
      const link = await authed((api) => api.shareRide(id));
      await Share.share({ message: `Follow my Taskerrr ride: ${link.url}` });
    });

  const r = ride.data;
  if (!r)
    return (
      <Screen>
        {ride.error ? <ErrorText message={errorMessage(ride.error)} /> : <ActivityIndicator />}
      </Screen>
    );
  const canCancel = ['REQUESTED', 'SEARCHING', ...PICKUP_PHASE].includes(r.status);
  const active = [...PICKUP_PHASE, ...ON_TRIP].includes(r.status);
  // Royal bookings speak of a chauffeur (Q85 default).
  const role = r.vehicleTypeCode === 'ROYAL' ? 'chauffeur' : 'driver';

  return (
    <ScrollView contentContainerStyle={{ flexGrow: 1 }}>
      <Screen>
        {r.status === 'SEARCHING' || r.status === 'REQUESTED' ? (
          <>
            <Title>Finding your {role}…</Title>
            <ActivityIndicator size="large" />
            <Hint>
              Asking drivers nearby
              {r.searchRound > 1 ? `, now a little further out (round ${r.searchRound})` : ''}.
            </Hint>
          </>
        ) : null}

        {active && r.driver ? (
          <>
            <Title>
              {r.status === 'DRIVER_ARRIVED'
                ? `Your ${role} has arrived`
                : ON_TRIP.includes(r.status)
                  ? 'On your way'
                  : `Your ${role} is on the way`}
            </Title>
            <View style={styles.card}>
              <Text style={styles.big}>{r.driver.firstName ?? `Your ${role}`}</Text>
              <Text style={styles.plate}>{r.driver.vehicle.registrationNumber}</Text>
              <Text style={styles.sub}>
                {r.driver.vehicle.color} {r.driver.vehicle.brand} {r.driver.vehicle.model} ·{' '}
                {r.driver.vehicle.typeName}
              </Text>
              {driverAt && PICKUP_PHASE.includes(r.status) ? (
                <Text style={styles.sub}>
                  About {Math.max(50, Math.round(metersBetween(driverAt, r.pickup) / 50) * 50)} m
                  away
                </Text>
              ) : null}
            </View>
            {PICKUP_PHASE.includes(r.status) ? (
              <View style={styles.otp}>
                <Text style={styles.sub}>Tell your {role} this code to start the trip</Text>
                <Text style={styles.otpCode}>{otp.data?.otp ?? '····'}</Text>
              </View>
            ) : null}
            <View style={styles.row}>
              <SosButton rideId={r.id} />
              <Button title="Share trip" kind="plain" busy={busy} onPress={() => void share()} />
            </View>
            <Button
              title={`Chat with your ${role}`}
              kind="plain"
              onPress={() => router.push({ pathname: '/chat', params: { rideId: r.id } })}
            />
          </>
        ) : null}

        {r.status === 'COMPLETED' ? (
          <>
            <Title>You've arrived</Title>
            <View style={styles.card}>
              <Text style={styles.fare}>{rupees(r.totalPaise)}</Text>
              {r.actualDistanceMeters !== null ? (
                <Text style={styles.sub}>
                  {km(r.actualDistanceMeters)} · {Math.round((r.actualDurationSeconds ?? 0) / 60)}{' '}
                  min
                </Text>
              ) : null}
              {r.finalFare && r.finalFare.farePaise !== r.fare.farePaise ? (
                <Hint>
                  The trip took much longer than estimated, so the fare was updated from{' '}
                  {rupees(r.fare.farePaise - r.discountPaise)}.
                </Hint>
              ) : null}
            </View>
            <PaymentPanel ride={r} />
            <RateRide rideId={r.id} who={`your ${role}`} />
            <Button title="Done" onPress={() => router.replace('/home')} />
          </>
        ) : null}

        {r.status === 'NO_DRIVER_FOUND' ? (
          <>
            <Title>No {role} found</Title>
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

        {r.status !== 'COMPLETED' ? (
          <Text style={styles.sub}>
            {rupees(r.totalPaise)} ·{' '}
            {r.paymentMethod === 'CASH' ? 'Cash' : r.paymentMethod === 'WALLET' ? 'Wallet' : 'UPI'}
          </Text>
        ) : null}
        <ErrorText message={error} />
        {canCancel ? (
          <View style={{ gap: 4, marginTop: 'auto' }}>
            <Hint>Cancel ride:</Hint>
            {REASONS.map((reason) => (
              <Button
                key={reason}
                title={reason}
                kind="plain"
                busy={busy}
                onPress={() => void cancel(reason)}
              />
            ))}
          </View>
        ) : null}
      </Screen>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 16, gap: 4 },
  big: { fontSize: 22, fontWeight: '700', color: colors.ink },
  plate: { fontSize: 20, fontWeight: '700', letterSpacing: 1, color: colors.ink },
  fare: { fontSize: 34, fontWeight: '800', color: colors.ink },
  sub: { fontSize: 15, color: colors.muted },
  otp: {
    backgroundColor: colors.noticeBg,
    borderRadius: 12,
    padding: 16,
    alignItems: 'center',
    gap: 4,
  },
  otpCode: { fontSize: 40, fontWeight: '800', letterSpacing: 12, color: colors.ink },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
});
