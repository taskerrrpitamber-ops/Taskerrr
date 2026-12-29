import {
  Button,
  ErrorText,
  errorMessage,
  Hint,
  RateRide,
  ReceiptCard,
  Screen,
  Title,
  useSession,
} from '@taskerrr/mobile-shared';
import { isTerminalRideStatus } from '@taskerrr/shared-types';
import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, ScrollView } from 'react-native';
import { PaymentPanel } from './PaymentPanel.tsx';

/** A past ride: receipt, payment and rating. An open ride sends you to its live screen instead. */
export function ReceiptScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { authed } = useSession();
  const ride = useQuery({
    queryKey: ['ride', id],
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
        <Title>
          {r.status === 'COMPLETED'
            ? 'Receipt'
            : r.status === 'CANCELLED'
              ? 'Cancelled ride'
              : 'Ride'}
        </Title>
        {!isTerminalRideStatus(r.status) ? (
          <Button
            title="Open live ride"
            onPress={() => router.replace({ pathname: '/ride', params: { id: r.id } })}
          />
        ) : null}
        <ReceiptCard ride={r} />
        {r.status === 'CANCELLED' && r.cancellationReason ? (
          <Hint>{r.cancellationReason}</Hint>
        ) : null}
        {r.status === 'COMPLETED' ? (
          <>
            <PaymentPanel ride={r} />
            <RateRide rideId={r.id} who="your driver" />
          </>
        ) : null}
        {r.driver && isTerminalRideStatus(r.status) ? (
          <Button
            title="View chat"
            kind="plain"
            onPress={() => router.push({ pathname: '/chat', params: { rideId: r.id } })}
          />
        ) : null}
        <Button
          title="Get help with this ride"
          kind="plain"
          onPress={() => router.push({ pathname: '/help-new', params: { rideId: r.id } })}
        />
      </Screen>
    </ScrollView>
  );
}
