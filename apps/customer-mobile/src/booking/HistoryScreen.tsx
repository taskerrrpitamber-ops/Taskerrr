import { RideHistoryList, Screen, Title } from '@taskerrr/mobile-shared';
import { router } from 'expo-router';

/** Your rides, newest first (APP_PERMISSIONS.md §5: own history). */
export function HistoryScreen() {
  return (
    <Screen>
      <Title>Your rides</Title>
      <RideHistoryList
        kind="customer"
        onOpen={(ride) => router.push({ pathname: '/receipt', params: { id: ride.id } })}
      />
    </Screen>
  );
}
