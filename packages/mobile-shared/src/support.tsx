import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SupportTicket, TicketStatus } from '@taskerrr/shared-types';
import { useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { when } from './history.tsx';
import { errorMessage, useSession } from './session.tsx';
import { Button, colors, ErrorText, Field, Hint } from './ui.tsx';

const STATUS_TEXT: Record<TicketStatus, string> = {
  OPEN: 'Waiting for support',
  IN_PROGRESS: 'Support is on it',
  RESOLVED: 'Resolved',
};
const ticketsKey = (userId: string | undefined) => ['support-tickets', userId];
const ticketKey = (ticketId: string) => ['support-ticket', ticketId];

/** Own help requests, newest first (APP_PERMISSIONS.md §8). Pull to refresh; no polling. */
export function SupportTicketList({
  onOpen,
  onNew,
}: {
  onOpen: (ticket: SupportTicket) => void;
  onNew: () => void;
}) {
  const { authed, user } = useSession();
  const list = useInfiniteQuery({
    queryKey: ticketsKey(user?.id),
    queryFn: ({ pageParam }) => authed((api) => api.supportTickets(pageParam)),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: 2,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <FlatList
      data={items}
      keyExtractor={(x) => x.id}
      refreshing={list.isRefetching}
      onRefresh={() => void list.refetch()}
      onEndReached={() => {
        if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
      }}
      ListHeaderComponent={<Button title="New help request" onPress={onNew} />}
      ListEmptyComponent={
        list.isLoading ? (
          <ActivityIndicator />
        ) : list.error ? (
          <ErrorText message={errorMessage(list.error)} />
        ) : (
          <Hint>No help requests yet.</Hint>
        )
      }
      ListFooterComponent={list.isFetchingNextPage ? <ActivityIndicator /> : undefined}
      renderItem={({ item }) => (
        <Pressable
          accessibilityRole="button"
          onPress={() => onOpen(item)}
          style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}
        >
          <Text style={styles.label}>{item.subject}</Text>
          <Text style={styles.sub}>
            {when(item.createdAt)} · {STATUS_TEXT[item.status]}
          </Text>
        </Pressable>
      )}
    />
  );
}

/** A new help request, optionally about one ride (the server checks it was yours). */
export function NewTicketForm({
  rideId,
  onCreated,
}: {
  rideId?: string | undefined;
  onCreated: (ticket: SupportTicket) => void;
}) {
  const { authed, user } = useSession();
  const queryClient = useQueryClient();
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () =>
      authed((api) =>
        api.createSupportTicket({
          subject: subject.trim(),
          description: description.trim(),
          ...(rideId ? { rideId } : {}),
        }),
      ),
    onSuccess: (ticket) => {
      void queryClient.invalidateQueries({ queryKey: ticketsKey(user?.id) });
      onCreated(ticket);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const ready = subject.trim().length >= 3 && description.trim().length >= 10;
  return (
    <View style={{ gap: 12 }}>
      {rideId ? (
        <Hint>This request is about your ride, so support can see its details.</Hint>
      ) : null}
      <Field label="Subject" value={subject} onChangeText={setSubject} maxLength={120} />
      <Field
        label="What happened?"
        value={description}
        onChangeText={setDescription}
        maxLength={2000}
        multiline
        style={[styles.input, { minHeight: 120, textAlignVertical: 'top' }]}
      />
      <ErrorText message={error} />
      <Button
        title="Send"
        busy={create.isPending}
        onPress={() => {
          setError(null);
          if (!ready) setError('Please add a subject and a few words about what happened.');
          else create.mutate();
        }}
      />
    </View>
  );
}

/** One request with its replies; a reply box while it isn't resolved (Q81 default: resolved = closed). */
export function TicketThread({ ticketId }: { ticketId: string }) {
  const { authed, user } = useSession();
  const queryClient = useQueryClient();
  const ticket = useQuery({
    queryKey: ticketKey(ticketId),
    queryFn: () => authed((api) => api.supportTicket(ticketId)),
    retry: 2,
  });
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: () => authed((api) => api.replySupportTicket(ticketId, body.trim())),
    onSuccess: () => {
      setBody('');
      void queryClient.invalidateQueries({ queryKey: ticketKey(ticketId) });
      void queryClient.invalidateQueries({ queryKey: ticketsKey(user?.id) });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const t = ticket.data;
  if (!t)
    return ticket.error ? (
      <ErrorText message={errorMessage(ticket.error)} />
    ) : (
      <ActivityIndicator />
    );
  return (
    <FlatList
      data={t.messages}
      keyExtractor={(m) => m.id}
      refreshing={ticket.isRefetching}
      onRefresh={() => void ticket.refetch()}
      ListHeaderComponent={
        <View style={{ gap: 6, marginBottom: 8 }}>
          <Text style={styles.label}>{t.subject}</Text>
          <Text style={styles.sub}>
            {when(t.createdAt)} · {STATUS_TEXT[t.status]}
          </Text>
          <Text style={styles.body}>{t.description}</Text>
        </View>
      }
      renderItem={({ item }) => (
        <View style={[styles.bubble, item.from === 'SUPPORT' ? styles.support : styles.mine]}>
          <Text style={styles.from}>{item.from === 'SUPPORT' ? 'Taskerrr support' : 'You'}</Text>
          <Text style={styles.body}>{item.body}</Text>
          <Text style={styles.sub}>{when(item.createdAt)}</Text>
        </View>
      )}
      ListFooterComponent={
        t.status === 'RESOLVED' ? (
          <Hint>This request is resolved. Open a new one if you still need help.</Hint>
        ) : (
          <View style={{ gap: 8, marginTop: 8 }}>
            <Field label="Reply" value={body} onChangeText={setBody} maxLength={2000} multiline />
            <ErrorText message={error} />
            <Button
              title="Send reply"
              busy={send.isPending}
              onPress={() => {
                setError(null);
                if (body.trim()) send.mutate();
              }}
            />
          </View>
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  row: { paddingVertical: 12, borderBottomWidth: 1, borderColor: colors.line, gap: 2 },
  label: { fontSize: 16, fontWeight: '600', color: colors.ink },
  sub: { fontSize: 13, color: colors.muted },
  body: { fontSize: 15, color: colors.ink },
  from: { fontSize: 13, fontWeight: '700', color: colors.ink },
  input: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 10,
    padding: 14,
    fontSize: 17,
    color: colors.ink,
  },
  bubble: { borderRadius: 12, padding: 12, gap: 4, marginVertical: 4 },
  mine: { backgroundColor: colors.mineBubble, marginLeft: 32 },
  support: { backgroundColor: colors.surfaceAlt, marginRight: 32 },
});
