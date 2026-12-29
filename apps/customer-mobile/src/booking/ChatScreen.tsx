import { ChatView, Screen, Title } from '@taskerrr/mobile-shared';
import { useLocalSearchParams } from 'expo-router';

/** Text chat with the driver. Sending photos needs a photo picker in this app (waiting on approval). */
export function ChatScreen() {
  const { rideId } = useLocalSearchParams<{ rideId: string }>();
  return (
    <Screen>
      <Title>Chat with your driver</Title>
      <ChatView rideId={rideId} otherSide="your driver" />
    </Screen>
  );
}
