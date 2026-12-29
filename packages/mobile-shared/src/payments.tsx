import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CheckoutOrder, WalletTransaction } from '@taskerrr/shared-types';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { errorMessage, useSession, type Session } from './session.tsx';
import { Button, colors, ErrorText, Field, Hint, Screen, Title } from './ui.tsx';

/** Paise → "₹110". Shown amounts are whole rupees (plan §5.5); wallet amounts can have paise. */
export const rupees = (paise: number) =>
  paise % 100 === 0 ? `₹${paise / 100}` : `₹${(paise / 100).toFixed(2)}`;

/** One key per tap: the client's own retries reuse it, so a retried request never pays twice (loop rules B5). */
export function newIdempotencyKey(prefix: string): string {
  let key = `${prefix}-`;
  for (let i = 0; i < 32; i++) key += Math.floor(Math.random() * 16).toString(16);
  return key;
}

export type CheckoutOutcome = 'PAID' | 'FAILED' | 'CLOSED';

/**
 * Opens the gateway's checkout for an order. With the fake gateway (development only: the server mounts the
 * stand-in route only then, AI rule R-49) a dialog plays the gateway. Razorpay's checkout needs its SDK, which
 * waits for the owner's keys (Q75), so online payment is refused clearly until then.
 */
export function openCheckout(
  authed: Session['authed'],
  order: CheckoutOrder,
): Promise<CheckoutOutcome> {
  if (order.gateway !== 'fake') {
    return Promise.reject(
      new Error('Online payment is not switched on yet. Please pay another way for now.'),
    );
  }
  return new Promise((resolve, reject) => {
    const settle = (outcome: 'succeed' | 'fail') =>
      authed((api) => api.devSettlePayment(order.gatewayOrderId, outcome)).then(
        () => resolve(outcome === 'succeed' ? 'PAID' : 'FAILED'),
        reject,
      );
    Alert.alert(
      'Test payment',
      `Development gateway: pretend to pay ${rupees(order.amountPaise)}.`,
      [
        { text: 'Close', style: 'cancel', onPress: () => resolve('CLOSED') },
        { text: 'Fail', style: 'destructive', onPress: () => void settle('fail') },
        { text: 'Pay', onPress: () => void settle('succeed') },
      ],
      { cancelable: true, onDismiss: () => resolve('CLOSED') },
    );
  });
}

export const walletKey = (userId: string | undefined) => ['wallet', userId];

/** Wallet balance for the current user (refetched whenever a screen using it comes into focus). */
export function useWallet(enabled = true) {
  const { authed, user } = useSession();
  const wallet = useQuery({
    queryKey: walletKey(user?.id),
    queryFn: () => authed((api) => api.wallet()),
    enabled,
    retry: 2,
  });
  const { refetch } = wallet;
  useFocusEffect(
    useCallback(() => {
      if (enabled) void refetch();
    }, [enabled, refetch]),
  );
  return wallet;
}

const PRESETS = [10_000, 20_000, 50_000];
const REASONS: Record<WalletTransaction['reason'], string> = {
  TOPUP: 'Money added',
  RIDE_PAYMENT: 'Ride payment',
  REFUND: 'Refund',
  ADJUSTMENT: 'Correction by Taskerrr',
};

/** Taskerrr wallet (Q76: closed wallet, spend on Taskerrr only; top-ups are credited once the payment succeeds). */
export function WalletScreen() {
  const { authed, user } = useSession();
  const queryClient = useQueryClient();
  const wallet = useWallet();
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const topup = useMutation({
    mutationFn: async (amountPaise: number) => {
      const order = await authed((api) => api.topupWallet(amountPaise, newIdempotencyKey('topup')));
      return openCheckout(authed, order);
    },
    onMutate: () => {
      setError(null);
      setNote(null);
    },
    onSuccess: (outcome) => {
      if (outcome === 'PAID') setAmount('');
      setNote(
        outcome === 'PAID'
          ? 'Money added.'
          : outcome === 'FAILED'
            ? 'The payment failed. No money was added.'
            : null,
      );
      void queryClient.invalidateQueries({ queryKey: walletKey(user?.id) });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  function addTyped() {
    const rupeesTyped = Number(amount);
    if (!Number.isInteger(rupeesTyped) || rupeesTyped <= 0) {
      setError('Enter an amount in whole rupees');
      return;
    }
    topup.mutate(rupeesTyped * 100);
  }

  return (
    <Screen>
      <Title>Wallet</Title>
      <View style={styles.balance}>
        <Text style={styles.sub}>Balance</Text>
        <Text style={styles.amount}>{wallet.data ? rupees(wallet.data.balancePaise) : '…'}</Text>
      </View>
      <Hint>Use your wallet to pay for rides. Wallet money can't be withdrawn.</Hint>
      <View style={styles.presets}>
        {PRESETS.map((p) => (
          <Pressable
            key={p}
            accessibilityRole="button"
            disabled={topup.isPending}
            onPress={() => topup.mutate(p)}
            style={({ pressed }) => [styles.preset, pressed && { opacity: 0.7 }]}
          >
            <Text style={styles.presetText}>+ {rupees(p)}</Text>
          </Pressable>
        ))}
      </View>
      <Field
        label="Or another amount (₹)"
        keyboardType="number-pad"
        value={amount}
        onChangeText={setAmount}
        maxLength={5}
      />
      <Button title="Add money" busy={topup.isPending} onPress={addTyped} />
      {note ? <Hint>{note}</Hint> : null}
      <ErrorText message={error ?? (wallet.error ? errorMessage(wallet.error) : null)} />
      <FlatList
        data={wallet.data?.transactions ?? []}
        keyExtractor={(t) => t.id}
        ListHeaderComponent={<Text style={styles.label}>Recent activity</Text>}
        ListEmptyComponent={wallet.isSuccess ? <Hint>Nothing yet.</Hint> : undefined}
        renderItem={({ item }) => (
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{REASONS[item.reason]}</Text>
              <Text style={styles.sub}>
                {new Date(item.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}
              </Text>
            </View>
            <Text style={[styles.name, item.type === 'CREDIT' && { color: colors.accent }]}>
              {item.type === 'CREDIT' ? '+' : '−'}
              {rupees(item.amountPaise)}
            </Text>
          </View>
        )}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  balance: { backgroundColor: colors.surfaceAlt, borderRadius: 12, padding: 16, gap: 2 },
  amount: { fontSize: 34, fontWeight: '800', color: colors.ink },
  presets: { flexDirection: 'row', gap: 10 },
  preset: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  presetText: { color: colors.accent, fontWeight: '700', fontSize: 16 },
  label: { fontSize: 14, fontWeight: '600', color: colors.ink, marginBottom: 4 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderColor: colors.line,
  },
  name: { fontSize: 16, fontWeight: '600', color: colors.ink },
  sub: { fontSize: 14, color: colors.muted },
});
