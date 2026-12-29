import {
  colors,
  ErrorText,
  errorMessage,
  Hint,
  rupees,
  Screen,
  Title,
  useSession,
} from '@taskerrr/mobile-shared';
import { useQuery } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });

/** Driver earnings (plan Phase 6): today, last 7 days, cash kept, recent rides and recorded payouts (Q25). */
export function EarningsScreen() {
  const { authed, user } = useSession();
  const earnings = useQuery({
    queryKey: ['earnings', user?.id],
    queryFn: () => authed((api) => api.driverEarnings()),
    retry: 2,
  });
  const payouts = useQuery({
    queryKey: ['payouts', user?.id],
    queryFn: () => authed((api) => api.driverPayouts()),
    retry: 2,
  });
  const refetchEarnings = earnings.refetch;
  const refetchPayouts = payouts.refetch;
  useFocusEffect(
    useCallback(() => {
      void refetchEarnings();
      void refetchPayouts();
    }, [refetchEarnings, refetchPayouts]),
  );

  const e = earnings.data;
  return (
    <ScrollView>
      <Screen>
        <Title>Earnings</Title>
        {!e ? (
          earnings.error ? (
            <ErrorText message={errorMessage(earnings.error)} />
          ) : (
            <ActivityIndicator />
          )
        ) : (
          <>
            <View style={styles.tiles}>
              <View style={styles.tile}>
                <Text style={styles.sub}>Today</Text>
                <Text style={styles.big}>{rupees(e.todayNetPaise)}</Text>
                <Text style={styles.sub}>
                  {e.todayRides} {e.todayRides === 1 ? 'ride' : 'rides'}
                </Text>
              </View>
              <View style={styles.tile}>
                <Text style={styles.sub}>Last 7 days</Text>
                <Text style={styles.big}>{rupees(e.last7DaysNetPaise)}</Text>
              </View>
            </View>
            {e.unsettledCashPaise > 0 ? (
              <Hint>
                You kept {rupees(e.unsettledCashPaise)} in cash from customers. It is taken off your
                next payout.
              </Hint>
            ) : null}

            <Text style={styles.section}>Recent rides</Text>
            {e.recent.length === 0 ? <Hint>No rides yet.</Hint> : null}
            {e.recent.map((line) => (
              <View key={line.rideId} style={styles.row}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowTitle}>{when(line.createdAt)}</Text>
                  <Text style={styles.sub}>
                    Fare {rupees(line.grossFarePaise)}
                    {line.commissionPaise > 0 ? ` · fee ${rupees(line.commissionPaise)}` : ''}
                    {line.cashCollectedPaise > 0 ? ' · cash' : ''}
                  </Text>
                </View>
                <Text style={styles.rowTitle}>{rupees(line.netEarningPaise)}</Text>
              </View>
            ))}
          </>
        )}

        <Text style={styles.section}>Payouts</Text>
        {payouts.data?.length === 0 ? (
          <Hint>Payouts are sent weekly to your bank account.</Hint>
        ) : null}
        {payouts.data?.map((p) => (
          <View key={p.id} style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle}>{when(p.createdAt)}</Text>
              <Text style={styles.sub}>
                {p.ridesCount} {p.ridesCount === 1 ? 'ride' : 'rides'} · ref {p.reference}
              </Text>
            </View>
            <Text style={[styles.rowTitle, p.amountPaise < 0 && { color: colors.danger }]}>
              {p.amountPaise < 0 ? `You owed ${rupees(-p.amountPaise)}` : rupees(p.amountPaise)}
            </Text>
          </View>
        ))}
      </Screen>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  tiles: { flexDirection: 'row', gap: 12 },
  tile: { flex: 1, backgroundColor: colors.surfaceAlt, borderRadius: 12, padding: 14, gap: 2 },
  big: { fontSize: 26, fontWeight: '800', color: colors.ink },
  section: { fontSize: 17, fontWeight: '700', color: colors.ink, marginTop: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderColor: colors.line,
  },
  rowTitle: { fontSize: 16, fontWeight: '600', color: colors.ink },
  sub: { fontSize: 14, color: colors.muted },
});
