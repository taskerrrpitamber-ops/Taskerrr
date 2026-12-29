import {
  Button,
  ErrorText,
  errorMessage,
  Hint,
  RateRide,
  ReceiptCard,
  RideHistoryList,
  Screen,
  Title,
  useSession,
} from '@taskerrr/mobile-shared';
import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, ScrollView } from 'react-native';

/** Trips this driver drove (APP_PERMISSIONS.md §5: own trips), newest first. */
export function TripsScreen() {
  return (
    <Screen>
      <Title>Your trips</Title>
      <RideHistoryList
        kind="driver"
        onOpen={(ride) => router.push({ pathname: '/trip', params: { id: ride.id } })}
      />
    </Screen>
  );
}

/** One past trip: the fare lines and the customer rating (Q20). */
export function TripDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { authed } = useSession();
  const ride = useQuery({
    queryKey: ['trip', id],
    queryFn: () => authed((api) => api.ride(id)),
    retry: 2,
  });
  const r = ride.data;
  if (!r)
    return (
      <Screen>
        {ride.error ? <ErrorText message={errorMessage(ride.error)} /> : <ActivityIndicator />}
      </Screen>
    );
  return (
    <ScrollView>
      <Screen>
        <Title>Trip</Title>
        <ReceiptCard ride={r} />
        {r.status === 'COMPLETED' ? (
          <RateRide rideId={r.id} who="the customer" />
        ) : r.cancellationReason ? (
          <Hint>{r.cancellationReason}</Hint>
        ) : null}
        <Button
          title="View chat"
          kind="plain"
          onPress={() => router.push({ pathname: '/chat', params: { rideId: r.id } })}
        />
        <Button
          title="Get help with this trip"
          kind="plain"
          onPress={() => router.push({ pathname: '/help-new', params: { rideId: r.id } })}
        />
      </Screen>
    </ScrollView>
  );
}
