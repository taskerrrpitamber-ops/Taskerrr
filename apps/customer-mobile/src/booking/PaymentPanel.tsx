import {
  Button,
  colors,
  ErrorText,
  errorMessage,
  Hint,
  newIdempotencyKey,
  openCheckout,
  rupees,
  useRealtime,
  useRealtimeEvent,
  useSession,
  useWallet,
  walletKey,
} from '@taskerrr/mobile-shared';
import type { PaymentMethod, Ride } from '@taskerrr/shared-types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { ACTIVE_RIDE_KEY } from './CustomerHomeScreen.tsx';

const PAID = ['SUCCESS', 'REFUNDED', 'PARTIALLY_REFUNDED'];
const METHOD: Record<PaymentMethod, string> = {
  CASH: 'cash',
  UPI: 'UPI',
  CARD: 'card',
  WALLET: 'wallet',
};

export const ridePaymentKey = (rideId: string) => ['ride-payment', rideId];

/**
 * Payment for a completed ride. Cash is confirmed by the driver; UPI/card go through the gateway; WALLET rides are
 * charged automatically and only need this panel when the balance was short (Q77 default). The server decides
 * the amount (AI rule R-21): the app only shows it.
 */
export function PaymentPanel({ ride }: { ride: Ride }) {
  const { authed, user } = useSession();
  const { resyncTick } = useRealtime();
  const queryClient = useQueryClient();
  const key = ridePaymentKey(ride.id);
  const payment = useQuery({
    queryKey: key,
    queryFn: () => authed((api) => api.ridePayment(ride.id)),
    retry: 2,
  });
  const p = payment.data;
  const paid = p ? PAID.includes(p.status) : false;
  const online = p ? p.method !== 'CASH' : false;
  const wallet = useWallet(online && p !== undefined && !paid);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { refetch } = payment;
  useEffect(() => {
    if (resyncTick > 0) void refetch(); // missed events: re-fetch (AI rule R-53)
  }, [resyncTick, refetch]);
  useRealtimeEvent('payment:updated', (event) => {
    if (event.rideId === ride.id) void refetch();
  });

  async function pay(step: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await step();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: walletKey(user?.id) }),
        queryClient.invalidateQueries({ queryKey: ACTIVE_RIDE_KEY }),
      ]);
    }
  }

  const payByUpi = () =>
    pay(async () => {
      const order = await authed((api) =>
        api.payRide(ride.id, 'UPI', newIdempotencyKey(`pay-${ride.id.slice(0, 8)}`)),
      );
      const outcome = await openCheckout(authed, order);
      if (outcome === 'FAILED') throw new Error('The payment failed. Please try again.');
    });
  const payFromWallet = () => pay(() => authed((api) => api.payRideFromWallet(ride.id)));

  if (!p) {
    return payment.error ? (
      <ErrorText message={errorMessage(payment.error)} />
    ) : (
      <ActivityIndicator />
    );
  }
  if (paid) {
    return (
      <View style={[styles.box, styles.ok]}>
        <Text style={styles.title}>Paid by {METHOD[p.method]}</Text>
        {p.status !== 'SUCCESS' ? (
          <Hint>
            {p.status === 'REFUNDED' ? 'Fully refunded' : 'Partly refunded'} to your wallet.
          </Hint>
        ) : null}
      </View>
    );
  }
  if (!online) {
    return (
      <View style={styles.box}>
        <Text style={styles.title}>Please pay your driver {rupees(p.amountPaise)} in cash.</Text>
      </View>
    );
  }

  const balance = wallet.data?.balancePaise;
  return (
    <View style={styles.box}>
      <Text style={styles.title}>Pay {rupees(p.amountPaise)}</Text>
      {p.status === 'PENDING' ? <Hint>Waiting for your payment to be confirmed…</Hint> : null}
      {p.status === 'NEEDS_REVIEW' ? (
        <Hint>
          We are checking an earlier payment. If money already left your account, contact support
          instead of paying again.
        </Hint>
      ) : null}
      {p.method === 'WALLET' && p.status === 'UNPAID' ? (
        <Hint>Your wallet didn't have enough money for this ride.</Hint>
      ) : null}
      <Button title="Pay by UPI" busy={busy} onPress={() => void payByUpi()} />
      {balance !== undefined && balance >= p.amountPaise ? (
        <Button
          title={`Pay from wallet (${rupees(balance)})`}
          kind="plain"
          busy={busy}
          onPress={() => void payFromWallet()}
        />
      ) : (
        <Button
          title={`Add money to wallet${balance !== undefined ? ` (balance ${rupees(balance)})` : ''}`}
          kind="plain"
          onPress={() => router.push('/wallet')}
        />
      )}
      <ErrorText message={error} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 16, gap: 6 },
  ok: { backgroundColor: colors.successBg, borderColor: colors.successBg },
  title: { fontSize: 17, fontWeight: '700', color: colors.ink },
});
