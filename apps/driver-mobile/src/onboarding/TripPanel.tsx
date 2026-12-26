import {
  Button,
  colors,
  ErrorText,
  errorMessage,
  Field,
  Hint,
  SosButton,
  useSession,
} from '@taskerrr/mobile-shared';
import { isTerminalRideStatus, type Ride } from '@taskerrr/shared-types';
import { useState } from 'react';
import { Alert, Linking, StyleSheet, Text, View } from 'react-native';

const rupees = (paise: number) => `₹${Math.round(paise / 100)}`;
const place = (p: Ride['pickup']) => p.address ?? `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;
const CANCEL_REASONS = ['Vehicle problem', 'Pickup is too far', 'Customer asked me to cancel'];

/** Opens the phone's maps app with directions (no maps SDK needed). */
function navigateTo(p: { lat: number; lng: number }) {
  void Linking.openURL(
    `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}&travelmode=driving`,
  );
}

/** The driver's side of a trip (plan Phase 5): pickup → arrived → OTP → trip → end. */
export function TripPanel({ ride, onUpdate }: { ride: Ride; onUpdate: (ride: Ride) => void }) {
  const { authed } = useSession();
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(step: () => Promise<Ride>) {
    setBusy(true);
    setError(null);
    try {
      onUpdate(await step());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const cancel = () =>
    Alert.alert('Cancel this ride?', 'The customer will be matched with another driver.', [
      { text: 'Keep the ride', style: 'cancel' },
      ...CANCEL_REASONS.map((reason) => ({
        text: reason,
        onPress: () => void run(() => authed((api) => api.driverCancelRide(ride.id, reason))),
      })),
    ]);

  if (isTerminalRideStatus(ride.status)) return null;
  const toPickup = ['ACCEPTED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED'].includes(ride.status);

  return (
    <View style={styles.card}>
      <View style={styles.top}>
        <Text style={styles.big}>{toPickup ? 'Pick up' : 'Drop at'}</Text>
        {!toPickup ? <SosButton rideId={ride.id} /> : null}
      </View>
      <Text style={styles.sub}>{place(toPickup ? ride.pickup : ride.drop)}</Text>
      <Button
        title="Navigate"
        kind="plain"
        onPress={() => navigateTo(toPickup ? ride.pickup : ride.drop)}
      />

      {ride.status === 'ACCEPTED' ? (
        <Button
          title="Start pickup"
          busy={busy}
          onPress={() => void run(() => authed((api) => api.startPickup(ride.id)))}
        />
      ) : null}
      {ride.status === 'DRIVER_ARRIVING' ? (
        <Button
          title="I have arrived"
          busy={busy}
          onPress={() => void run(() => authed((api) => api.markArrived(ride.id)))}
        />
      ) : null}
      {ride.status === 'DRIVER_ARRIVED' ? (
        <>
          <Hint>Ask the customer for their 4-digit ride code.</Hint>
          <Field
            label="Ride code"
            keyboardType="number-pad"
            maxLength={4}
            value={otp}
            onChangeText={setOtp}
          />
          <Button
            title="Start trip"
            busy={busy}
            onPress={() => void run(() => authed((api) => api.verifyRideOtp(ride.id, otp)))}
          />
          <Button
            title="Customer didn't come"
            kind="plain"
            onPress={() =>
              void run(() =>
                authed((api) => api.driverCancelRide(ride.id, 'Waited at the pickup', true)),
              )
            }
          />
        </>
      ) : null}
      {ride.status === 'IN_PROGRESS' ? (
        <Button
          title="End trip"
          busy={busy}
          onPress={() =>
            Alert.alert('End the trip?', 'Only end it at the drop point.', [
              { text: 'Not yet', style: 'cancel' },
              {
                text: 'End trip',
                onPress: () => void run(() => authed((api) => api.completeRide(ride.id))),
              },
            ])
          }
        />
      ) : null}

      <ErrorText message={error} />
      <Text style={styles.sub}>
        {rupees(ride.totalPaise)} · {ride.paymentMethod === 'CASH' ? 'collect cash' : 'paid online'}
      </Text>
      {toPickup ? <Button title="Cancel ride" kind="plain" onPress={cancel} /> : null}
    </View>
  );
}

/** Shown after the trip ends, until the driver taps Done. */
export function TripSummary({ ride, onDone }: { ride: Ride; onDone: () => void }) {
  const completed = ride.status === 'COMPLETED';
  return (
    <View style={[styles.card, { backgroundColor: completed ? '#E8F5EE' : '#FDECEC' }]}>
      <Text style={styles.big}>{completed ? 'Trip complete' : 'Ride cancelled'}</Text>
      {completed ? (
        <>
          <Text style={styles.fare}>{rupees(ride.totalPaise)}</Text>
          <Text style={styles.sub}>
            {ride.paymentMethod === 'CASH' ? 'Collect this amount in cash.' : 'Paid online.'}
          </Text>
          {ride.actualDistanceMeters !== null ? (
            <Text style={styles.sub}>
              {(ride.actualDistanceMeters / 1000).toFixed(1)} km ·{' '}
              {Math.round((ride.actualDurationSeconds ?? 0) / 60)} min
            </Text>
          ) : null}
        </>
      ) : (
        <Text style={styles.sub}>{ride.cancellationReason ?? 'This ride was cancelled.'}</Text>
      )}
      <Button title="Done" onPress={onDone} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#F4F6F9', borderRadius: 12, padding: 16, gap: 8 },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  big: { fontSize: 20, fontWeight: '700', color: colors.ink },
  fare: { fontSize: 32, fontWeight: '800', color: colors.ink },
  sub: { fontSize: 15, color: colors.muted },
});
