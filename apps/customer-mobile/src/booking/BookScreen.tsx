import { ApiError } from '@taskerrr/api-client';
import {
  Button,
  colors,
  fonts,
  currentLngLat,
  ErrorText,
  errorMessage,
  Hint,
  LocationUnavailableError,
  Screen,
  Title,
  useSession,
} from '@taskerrr/mobile-shared';
import type { PaymentMethod, Quote } from '@taskerrr/shared-types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ACTIVE_RIDE_KEY } from './CustomerHomeScreen.tsx';
import { km, newIdempotencyKey, rupees } from './format.ts';

const PAYMENTS: { method: PaymentMethod; label: string }[] = [
  { method: 'CASH', label: 'Cash' },
  { method: 'UPI', label: 'UPI' },
  { method: 'WALLET', label: 'Wallet' },
];

function Chip({
  selected,
  label,
  onPress,
}: {
  selected: boolean;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} style={[styles.chip, selected && styles.chipOn]}>
      <Text style={[styles.chipText, selected && { color: colors.onAccent }]}>{label}</Text>
    </Pressable>
  );
}

export function BookScreen() {
  const { authed, user } = useSession();
  const queryClient = useQueryClient();
  const idempotencyKey = useRef(newIdempotencyKey()); // one per visit to this screen
  const [pickup, setPickup] = useState<{ lng: number; lat: number } | null>(null);
  const [dropId, setDropId] = useState<string | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [vehicleTypeId, setVehicleTypeId] = useState<string | null>(null);
  const [payment, setPayment] = useState<PaymentMethod>('CASH');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unpaidRideId, setUnpaidRideId] = useState<string | null>(null);
  const places = useQuery({
    queryKey: ['saved-locations', user?.id],
    queryFn: () => authed((api) => api.savedLocations()),
    retry: 2,
  });

  // Pickup = where the phone is now (until maps arrive, Q70). Runs once.
  useEffect(() => {
    currentLngLat()
      .then(setPickup)
      .catch((e: unknown) =>
        setError(
          e instanceof LocationUnavailableError ? e.message : 'Could not find your location.',
        ),
      );
  }, []);

  async function chooseDrop(id: string) {
    const drop = places.data?.items.find((p) => p.id === id);
    if (!pickup || !drop) return;
    setDropId(id);
    setQuote(null);
    setBusy(true);
    setError(null);
    try {
      const q = await authed((api) =>
        api.createQuote({ pickup, drop: { lng: drop.lng, lat: drop.lat } }),
      );
      setQuote(q);
      setVehicleTypeId(q.options[0]?.vehicleType.id ?? null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function book() {
    if (!quote || !vehicleTypeId) return;
    const drop = places.data?.items.find((p) => p.id === dropId);
    setBusy(true);
    setError(null);
    try {
      const ride = await authed((api) =>
        api.bookRide(idempotencyKey.current, {
          quoteId: quote.quoteId,
          vehicleTypeId,
          paymentMethod: payment,
          ...(drop ? { dropAddress: drop.address } : {}),
        }),
      );
      await queryClient.invalidateQueries({ queryKey: ACTIVE_RIDE_KEY });
      router.replace({ pathname: '/ride', params: { id: ride.id } });
    } catch (e) {
      setError(errorMessage(e));
      // Q21: an unpaid online ride blocks booking; offer a way straight to paying it.
      const unpaid = e instanceof ApiError && e.body?.error.code === 'UNPAID_DUES';
      const rideId = unpaid ? e.body?.error.details?.rideId : undefined;
      setUnpaidRideId(typeof rideId === 'string' ? rideId : null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView>
      <Screen>
        <Title>Book a ride</Title>
        <Text style={styles.label}>Pickup</Text>
        <Hint>{pickup ? 'Your current location' : 'Finding your location…'}</Hint>

        <Text style={styles.label}>Where to?</Text>
        {places.isPending ? <ActivityIndicator /> : null}
        {places.data?.items.length === 0 ? (
          <Hint>Save a place first (Home → Saved places).</Hint>
        ) : null}
        <View style={styles.chips}>
          {(places.data?.items ?? []).map((p) => (
            <Chip
              key={p.id}
              label={p.label}
              selected={dropId === p.id}
              onPress={() => void chooseDrop(p.id)}
            />
          ))}
        </View>

        {quote ? (
          <>
            <Text style={styles.label}>
              Choose a vehicle · {km(quote.distanceMeters)} · about{' '}
              {Math.round(quote.durationSeconds / 60)} min
            </Text>
            {/* Royal is listed first (Q83); the pre-selected option stays the server's first one. */}
            {[...quote.options]
              .sort(
                (a, b) =>
                  Number(b.vehicleType.code === 'ROYAL') - Number(a.vehicleType.code === 'ROYAL'),
              )
              .map((o) => {
                const royal = o.vehicleType.code === 'ROYAL';
                return (
                  <Pressable
                    key={o.vehicleType.id}
                    accessibilityRole="button"
                    onPress={() => setVehicleTypeId(o.vehicleType.id)}
                    style={[
                      styles.option,
                      royal && styles.optionRoyal,
                      vehicleTypeId === o.vehicleType.id && styles.optionOn,
                    ]}
                  >
                    <View style={{ gap: 2, flex: 1 }}>
                      <Text style={[styles.optionName, royal && styles.royalName]}>
                        {o.vehicleType.name}
                      </Text>
                      {royal ? (
                        <Text style={styles.royalLine}>Luxury car, top-rated chauffeur</Text>
                      ) : null}
                    </View>
                    <Text style={styles.optionFare}>{rupees(o.totalPaise)}</Text>
                  </Pressable>
                );
              })}
            <Text style={styles.label}>Pay with</Text>
            <View style={styles.chips}>
              {PAYMENTS.map((p) => (
                <Chip
                  key={p.method}
                  label={p.label}
                  selected={payment === p.method}
                  onPress={() => setPayment(p.method)}
                />
              ))}
            </View>
          </>
        ) : null}

        <ErrorText message={error} />
        {unpaidRideId ? (
          <Button
            title="Pay for your last ride"
            kind="plain"
            onPress={() => router.push({ pathname: '/ride', params: { id: unpaidRideId } })}
          />
        ) : null}
        {quote ? (
          <Button title="Book" busy={busy} onPress={() => void book()} />
        ) : busy ? (
          <ActivityIndicator />
        ) : null}
      </Screen>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 15, fontWeight: '700', color: colors.ink, marginTop: 4 },
  chips: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  chip: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 20,
    paddingVertical: 8,
    paddingHorizontal: 16,
  },
  chipOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  chipText: { fontSize: 15, color: colors.ink },
  option: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 10,
    padding: 14,
  },
  optionOn: { borderColor: colors.accent, borderWidth: 2 },
  optionRoyal: { borderColor: colors.gold, backgroundColor: colors.surfaceAlt },
  royalName: { fontFamily: fonts.display, letterSpacing: 1, color: colors.accent },
  royalLine: { fontSize: 13, color: colors.goldText },
  optionName: { fontSize: 16, color: colors.ink },
  optionFare: { fontSize: 16, fontWeight: '700', color: colors.ink },
});
