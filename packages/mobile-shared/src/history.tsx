import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Ride, RideHistoryItem, RideStatus } from '@taskerrr/shared-types';
import { useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { rupees } from './payments.tsx';
import { errorMessage, useSession } from './session.tsx';
import { Button, colors, ErrorText, Field, Hint } from './ui.tsx';

export const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

const STATUS_TEXT: Partial<Record<RideStatus, string>> = {
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
  NO_DRIVER_FOUND: 'No driver found',
};
const place = (p: Ride['pickup']) => p.address ?? `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`;

export const myRatingKey = (rideId: string) => ['my-rating', rideId];
export const historyKey = (kind: 'customer' | 'driver', userId: string | undefined) => [
  'history',
  kind,
  userId,
];

/**
 * Stars for the other person on a completed ride (Q20: two-way; once each, Q79 default: no changes).
 * `who` is only the label: the server decides whom the caller rates.
 */
export function RateRide({ rideId, who }: { rideId: string; who: string }) {
  const { authed } = useSession();
  const queryClient = useQueryClient();
  const mine = useQuery({
    queryKey: myRatingKey(rideId),
    queryFn: () => authed((api) => api.myRating(rideId)),
    retry: 2,
  });
  const [score, setScore] = useState(0);
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: () => authed((api) => api.rateRide(rideId, score, comment.trim() || undefined)),
    onSuccess: (rating) => {
      queryClient.setQueryData(myRatingKey(rideId), { rating });
      void queryClient.invalidateQueries({ queryKey: ['history'] });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  if (!mine.data) return mine.isLoading ? <ActivityIndicator /> : null;
  const rated = mine.data.rating;
  if (rated) {
    return (
      <View style={styles.box}>
        <Text style={styles.label}>You rated {who}</Text>
        <Text style={styles.stars}>{'★'.repeat(rated.score)}</Text>
      </View>
    );
  }
  return (
    <View style={styles.box}>
      <Text style={styles.label}>Rate {who}</Text>
      <View style={styles.starRow}>
        {[1, 2, 3, 4, 5].map((n) => (
          <Pressable
            key={n}
            accessibilityRole="button"
            accessibilityLabel={`${n} star${n > 1 ? 's' : ''}`}
            onPress={() => setScore(n)}
            hitSlop={6}
          >
            <Text style={[styles.star, n <= score && styles.starOn]}>★</Text>
          </Pressable>
        ))}
      </View>
      {score > 0 ? (
        <>
          <Field
            label="Comment (optional)"
            value={comment}
            onChangeText={setComment}
            maxLength={300}
          />
          <Button title="Send rating" busy={send.isPending} onPress={() => send.mutate()} />
        </>
      ) : null}
      <ErrorText message={error} />
    </View>
  );
}

/** Receipt lines for a ride (amounts come from the server, AI rule R-21). */
export function ReceiptCard({ ride }: { ride: Ride }) {
  const fare = ride.finalFare ?? ride.fare;
  const lines: [string, number][] = [
    ['Base fare', fare.baseFarePaise],
    ['Distance', fare.distancePaise],
    ['Time', fare.timePaise],
  ];
  const surged = fare.surgeBps !== 10_000;
  return (
    <View style={styles.box}>
      <Text style={styles.label}>{when(ride.requestedAt)}</Text>
      <Text style={styles.sub}>From {place(ride.pickup)}</Text>
      <Text style={styles.sub}>To {place(ride.drop)}</Text>
      {ride.driver ? (
        <Text style={styles.sub}>
          {ride.driver.firstName ?? 'Driver'} · {ride.driver.vehicle.typeName}{' '}
          {ride.driver.vehicle.registrationNumber}
        </Text>
      ) : null}
      {ride.actualDistanceMeters !== null ? (
        <Text style={styles.sub}>
          {(ride.actualDistanceMeters / 1000).toFixed(1)} km ·{' '}
          {Math.round((ride.actualDurationSeconds ?? 0) / 60)} min
        </Text>
      ) : null}
      <View style={styles.divider} />
      {lines.map(([name, paise]) => (
        <View key={name} style={styles.line}>
          <Text style={styles.sub}>{name}</Text>
          <Text style={styles.sub}>{rupees(paise)}</Text>
        </View>
      ))}
      {surged ? (
        <View style={styles.line}>
          <Text style={styles.sub}>Busy-time price</Text>
          <Text style={styles.sub}>{(fare.surgeBps / 10_000).toFixed(1)}×</Text>
        </View>
      ) : null}
      {fare.farePaise === fare.minimumFarePaise && fare.subtotalPaise < fare.minimumFarePaise ? (
        <Hint>Minimum fare applies.</Hint>
      ) : null}
      {ride.discountPaise > 0 ? (
        <View style={styles.line}>
          <Text style={styles.sub}>Discount</Text>
          <Text style={styles.sub}>−{rupees(ride.discountPaise)}</Text>
        </View>
      ) : null}
      <View style={styles.line}>
        <Text style={styles.total}>Total</Text>
        <Text style={styles.total}>{rupees(ride.totalPaise)}</Text>
      </View>
    </View>
  );
}

/**
 * Own rides (customer) or driven trips (driver), newest first, loaded a page at a time when the list end is
 * reached (keyset cursor, D-082). No polling: pull to refresh.
 */
export function RideHistoryList({
  kind,
  onOpen,
}: {
  kind: 'customer' | 'driver';
  onOpen: (ride: RideHistoryItem) => void;
}) {
  const { authed, user } = useSession();
  const history = useInfiniteQuery({
    queryKey: historyKey(kind, user?.id),
    queryFn: ({ pageParam }) =>
      authed((api) =>
        kind === 'customer' ? api.rideHistory(pageParam) : api.driverTrips(pageParam),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: 2,
  });
  const items = history.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <FlatList
      data={items}
      keyExtractor={(r) => r.id}
      refreshing={history.isRefetching}
      onRefresh={() => void history.refetch()}
      onEndReached={() => {
        if (history.hasNextPage && !history.isFetchingNextPage) void history.fetchNextPage();
      }}
      ListEmptyComponent={
        history.isLoading ? (
          <ActivityIndicator />
        ) : history.error ? (
          <ErrorText message={errorMessage(history.error)} />
        ) : (
          <Hint>{kind === 'customer' ? 'No rides yet.' : 'No trips yet.'}</Hint>
        )
      }
      ListFooterComponent={history.isFetchingNextPage ? <ActivityIndicator /> : undefined}
      renderItem={({ item }) => (
        <Pressable
          accessibilityRole="button"
          onPress={() => onOpen(item)}
          style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.label}>{place(item.drop)}</Text>
            <Text style={styles.sub}>
              {when(item.requestedAt)} · {STATUS_TEXT[item.status] ?? 'In progress'}
            </Text>
          </View>
          <View style={{ alignItems: 'flex-end', gap: 2 }}>
            <Text style={styles.label}>{rupees(item.totalPaise)}</Text>
            {item.status === 'COMPLETED' ? (
              <Text style={[styles.sub, item.myRating === null && { color: colors.accent }]}>
                {item.myRating === null ? 'Rate' : '★'.repeat(item.myRating)}
              </Text>
            ) : null}
          </View>
        </Pressable>
      )}
    />
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 16, gap: 6 },
  label: { fontSize: 16, fontWeight: '600', color: colors.ink },
  sub: { fontSize: 14, color: colors.muted },
  total: { fontSize: 17, fontWeight: '800', color: colors.ink },
  line: { flexDirection: 'row', justifyContent: 'space-between' },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: 4 },
  starRow: { flexDirection: 'row', gap: 10 },
  star: { fontSize: 34, color: colors.line },
  starOn: { color: colors.gold },
  stars: { fontSize: 22, color: colors.gold },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderColor: colors.line,
    gap: 12,
  },
});
