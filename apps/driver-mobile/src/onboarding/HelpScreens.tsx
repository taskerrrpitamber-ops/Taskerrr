import {
  NewTicketForm,
  Screen,
  SupportTicketList,
  TicketThread,
  Title,
} from '@taskerrr/mobile-shared';
import { router, useLocalSearchParams } from 'expo-router';
import { ScrollView } from 'react-native';

/** Help requests (APP_PERMISSIONS.md §8: create, view and reply to own). */
export function HelpScreen() {
  return (
    <Screen>
      <Title>Help</Title>
      <SupportTicketList
        onNew={() => router.push('/help-new')}
        onOpen={(t) => router.push({ pathname: '/help-ticket', params: { id: t.id } })}
      />
    </Screen>
  );
}

/** `rideId` comes from a ride's screen ("Get help with this ride"). */
export function NewHelpScreen() {
  const { rideId } = useLocalSearchParams<{ rideId?: string }>();
  return (
    <ScrollView keyboardShouldPersistTaps="handled">
      <Screen>
        <Title>New help request</Title>
        <NewTicketForm
          rideId={rideId}
          onCreated={(t) => router.replace({ pathname: '/help-ticket', params: { id: t.id } })}
        />
      </Screen>
    </ScrollView>
  );
}

export function HelpTicketScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <Screen>
      <TicketThread ticketId={id} />
    </Screen>
  );
}
