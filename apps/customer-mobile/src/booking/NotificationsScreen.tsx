import { NotificationsList, Screen, Title } from '@taskerrr/mobile-shared';
import { router } from 'expo-router';

/** Ride updates and payments (APP_PERMISSIONS.md §10). A ride notification opens that ride's receipt. */
export function NotificationsScreen() {
  return (
    <Screen>
      <Title>Notifications</Title>
      <NotificationsList
        app="CUSTOMER"
        onOpen={(n) => {
          if (n.rideId) router.push({ pathname: '/receipt', params: { id: n.rideId } });
        }}
      />
    </Screen>
  );
}
