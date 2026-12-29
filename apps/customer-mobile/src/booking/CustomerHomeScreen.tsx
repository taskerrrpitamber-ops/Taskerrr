import {
  Button,
  colors,
  Hint,
  Screen,
  Title,
  useRealtime,
  useSession,
  useUnreadNotifications,
} from '@taskerrr/mobile-shared';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useEffect } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

export const ACTIVE_RIDE_KEY = ['active-ride'];

export function CustomerHomeScreen() {
  const { user, authed, logout } = useSession();
  const { resyncTick } = useRealtime();
  const unread = useUnreadNotifications('CUSTOMER');
  const active = useQuery({
    queryKey: ACTIVE_RIDE_KEY,
    queryFn: () => authed((api) => api.activeRide()),
    retry: 2,
  });
  const { refetch } = active;
  useEffect(() => {
    if (resyncTick > 0) void refetch();
  }, [resyncTick, refetch]);
  const ride = active.data?.ride;

  return (
    <Screen>
      <Title>Hi {user?.fullName?.split(' ')[0] ?? 'there'}</Title>
      {ride ? (
        <Pressable
          style={styles.banner}
          onPress={() => router.push({ pathname: '/ride', params: { id: ride.id } })}
        >
          <Text style={styles.bannerText}>
            {ride.status === 'SEARCHING' ? 'Finding your driver…' : 'Your ride is on the way'} — tap
            to view
          </Text>
        </Pressable>
      ) : (
        <Button title="Book a ride" onPress={() => router.push('/book')} />
      )}
      <Hint>Helpers, parcels and rentals are coming soon.</Hint>
      <Button
        title={unread > 0 ? `Notifications (${unread})` : 'Notifications'}
        kind="plain"
        onPress={() => router.push('/notifications')}
      />
      <Button title="Your rides" kind="plain" onPress={() => router.push('/history')} />
      <Button title="Wallet" kind="plain" onPress={() => router.push('/wallet')} />
      <Button title="Saved places" kind="plain" onPress={() => router.push('/saved-places')} />
      <Button title="Help" kind="plain" onPress={() => router.push('/help')} />
      <Button
        title="Emergency contacts"
        kind="plain"
        onPress={() => router.push('/emergency-contacts')}
      />
      <Button title="Edit profile" kind="plain" onPress={() => router.push('/profile')} />
      <Button
        title="Log out"
        kind="plain"
        onPress={() => void logout().then(() => router.replace('/login'))}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  banner: { backgroundColor: colors.surfaceAlt, borderRadius: 10, padding: 14 },
  bannerText: { fontSize: 16, color: colors.ink, fontWeight: '600' },
});
