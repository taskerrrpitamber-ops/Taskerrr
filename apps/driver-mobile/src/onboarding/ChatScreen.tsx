import { ChatView, Screen, Title, type PickedPhoto } from '@taskerrr/mobile-shared';
import * as ImagePicker from 'expo-image-picker';
import { useLocalSearchParams } from 'expo-router';

async function pickPhoto(): Promise<PickedPhoto | null> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) return null;
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: 'images', quality: 0.6 });
  const asset = result.canceled ? undefined : result.assets[0];
  return asset ? { uri: asset.uri, mimeType: asset.mimeType } : null;
}

/** Text and photo chat with the customer (APP_PERMISSIONS.md §12.6). */
export function ChatScreen() {
  const { rideId } = useLocalSearchParams<{ rideId: string }>();
  return (
    <Screen>
      <Title>Chat with the customer</Title>
      <ChatView rideId={rideId} otherSide="the customer" pickPhoto={pickPhoto} />
    </Screen>
  );
}
