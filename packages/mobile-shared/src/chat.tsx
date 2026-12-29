import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ApiClient } from '@taskerrr/api-client';
import { MAX_CHAT_PHOTO_BYTES, type ChatMessage } from '@taskerrr/shared-types';
import { useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Image, StyleSheet, Text, View } from 'react-native';
import { when } from './history.tsx';
import { useRealtime, useRealtimeEvent } from './realtime.tsx';
import { errorMessage, useSession } from './session.tsx';
import { Button, colors, ErrorText, Field, Hint } from './ui.tsx';

/** A photo the app picked (each app brings its own picker; the customer app has none yet). */
export interface PickedPhoto {
  uri: string;
  mimeType?: string | null | undefined;
}

export const chatKey = (rideId: string) => ['chat', rideId];
/** Loop rules B8: app requests time out after 15 s. */
const UPLOAD_TIMEOUT_MS = 15_000;

/** Signed-link upload (AI rule R-10): ask for a link, PUT the photo to storage, then send its key. */
async function sendPhoto(
  authed: <T>(call: (api: ApiClient) => Promise<T>) => Promise<T>,
  rideId: string,
  photo: PickedPhoto,
): Promise<ChatMessage> {
  const contentType = photo.mimeType === 'image/png' ? 'image/png' : 'image/jpeg';
  if (photo.mimeType && !['image/png', 'image/jpeg'].includes(photo.mimeType))
    throw new Error('Please choose a JPEG or PNG photo.');
  const file = await (await fetch(photo.uri)).blob();
  if (file.size > MAX_CHAT_PHOTO_BYTES) throw new Error('This photo is larger than 5 MB.');
  const slot = await authed((api) =>
    api.chatPhotoUploadUrl(rideId, { contentType, sizeBytes: file.size }),
  );
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const put = await fetch(slot.uploadUrl, {
      method: slot.method,
      headers: slot.headers,
      body: file,
      signal: controller.signal,
    });
    if (!put.ok) throw new Error('The photo did not upload. Please try again.');
  } finally {
    clearTimeout(timer);
  }
  return authed((api) => api.sendChatMessage(rideId, { photoKey: slot.photoKey }));
}

/**
 * The booking's chat (APP_PERMISSIONS.md §12.6). New messages arrive as a socket nudge and are read over REST;
 * after a reconnect the chat is read again (R-53). No polling.
 */
export function ChatView({
  rideId,
  otherSide,
  pickPhoto,
}: {
  rideId: string;
  otherSide: string;
  pickPhoto?: () => Promise<PickedPhoto | null>;
}) {
  const { authed } = useSession();
  const { resyncTick } = useRealtime();
  const queryClient = useQueryClient();
  const chat = useQuery({
    queryKey: chatKey(rideId),
    queryFn: () => authed((api) => api.rideChat(rideId)),
    retry: 2,
  });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: chatKey(rideId) });
  useRealtimeEvent('chat:message', (e) => {
    if (e.rideId === rideId) refresh();
  });
  // After a reconnect, missed nudges are possible: read the chat again (R-53).
  useEffect(() => {
    if (resyncTick > 0) void queryClient.invalidateQueries({ queryKey: chatKey(rideId) });
  }, [resyncTick, queryClient, rideId]);

  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: async (photo?: PickedPhoto) =>
      photo
        ? sendPhoto(authed, rideId, photo)
        : authed((api) => api.sendChatMessage(rideId, { body: text.trim() })),
    onSuccess: (_m, photo) => {
      if (!photo) setText('');
      refresh();
    },
    onError: (e) => setError(e instanceof Error && !('status' in e) ? e.message : errorMessage(e)),
  });

  const t = chat.data;
  if (!t)
    return chat.error ? <ErrorText message={errorMessage(chat.error)} /> : <ActivityIndicator />;
  return (
    <FlatList
      data={t.messages}
      keyExtractor={(m) => m.id}
      refreshing={chat.isRefetching}
      onRefresh={() => void chat.refetch()}
      ListEmptyComponent={<Hint>No messages yet. Say hello to {otherSide}.</Hint>}
      renderItem={({ item }) => (
        <View style={[styles.bubble, item.mine ? styles.mine : styles.theirs]}>
          {item.removed ? (
            <Text style={styles.removed}>This message was removed by Taskerrr support.</Text>
          ) : (
            <>
              {item.photoUrl ? (
                <Image source={{ uri: item.photoUrl }} style={styles.photo} resizeMode="cover" />
              ) : null}
              {item.body ? <Text style={styles.body}>{item.body}</Text> : null}
            </>
          )}
          <Text style={styles.time}>{when(item.createdAt)}</Text>
        </View>
      )}
      ListFooterComponent={
        t.canSend ? (
          <View style={{ gap: 8, marginTop: 8 }}>
            <Field label="Message" value={text} onChangeText={setText} maxLength={1000} multiline />
            <ErrorText message={error} />
            <Button
              title="Send"
              busy={send.isPending}
              onPress={() => {
                setError(null);
                if (text.trim()) send.mutate(undefined);
              }}
            />
            {pickPhoto ? (
              <Button
                title="Send a photo"
                kind="plain"
                onPress={() => {
                  setError(null);
                  void pickPhoto().then((photo) => {
                    if (photo) send.mutate(photo);
                  });
                }}
              />
            ) : null}
          </View>
        ) : (
          <Hint>
            {t.readableUntil
              ? `The ride has ended. You can read this chat until ${when(t.readableUntil)}.`
              : 'Chat opens once a driver accepts the ride.'}
          </Hint>
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  bubble: { borderRadius: 12, padding: 10, gap: 4, marginVertical: 4, maxWidth: '85%' },
  mine: { backgroundColor: colors.mineBubble, alignSelf: 'flex-end' },
  theirs: { backgroundColor: colors.surfaceAlt, alignSelf: 'flex-start' },
  body: { fontSize: 16, color: colors.ink },
  removed: { fontSize: 15, fontStyle: 'italic', color: colors.muted },
  time: { fontSize: 12, color: colors.muted },
  photo: { width: 220, height: 220, borderRadius: 8 },
});
