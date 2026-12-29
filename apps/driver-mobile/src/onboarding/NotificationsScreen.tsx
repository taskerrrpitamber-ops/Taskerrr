import { NotificationsList, Screen, Title } from '@taskerrr/mobile-shared';
import { router } from 'expo-router';

/**
 * Ride requests for this driver (APP_PERMISSIONS.md §10). An offer lives on the home screen while it is open,
 * so a request goes home; anything else about a ride opens the trip.
 */
export function NotificationsScreen() {
  return (
    <Screen>
      <Title>Notifications</Title>
      <NotificationsList
        app="DRIVER"
        onOpen={(n) => {
          if (n.type === 'RIDE_OFFER') router.navigate('/');
          else if (n.rideId) router.push({ pathname: '/trip', params: { id: n.rideId } });
        }}
      />
    </Screen>
  );
}
