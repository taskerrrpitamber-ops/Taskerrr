import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppNotification, NotificationApp } from '@taskerrr/shared-types';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { when } from './history.tsx';
import { errorMessage, useSession } from './session.tsx';
import { Button, colors, ErrorText, Hint } from './ui.tsx';

export const notificationsKey = (app: NotificationApp, userId: string | undefined) => [
  'notifications',
  app,
  userId,
];

/** Unread count for a home-screen button. Fetched when the screen mounts; no polling (loop rules B7). */
export function useUnreadNotifications(app: NotificationApp): number {
  const { authed, user } = useSession();
  const unread = useQuery({
    queryKey: [...notificationsKey(app, user?.id), 'unread'],
    queryFn: () => authed((api) => api.notifications(app)).then((p) => p.unreadCount),
    retry: 2,
  });
  return unread.data ?? 0;
}

/**
 * Own notifications for one app, newest first, a page at a time (APP_PERMISSIONS.md §10).
 * Tapping one marks it read and opens what it is about; pull to refresh.
 */
export function NotificationsList({
  app,
  onOpen,
}: {
  app: NotificationApp;
  onOpen: (n: AppNotification) => void;
}) {
  const { authed, user } = useSession();
  const queryClient = useQueryClient();
  const key = notificationsKey(app, user?.id);
  const list = useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => authed((api) => api.notifications(app, pageParam)),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: 2,
  });
  const markRead = useMutation({
    mutationFn: (ids?: string[]) => authed((api) => api.markNotificationsRead(app, ids)),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: key }),
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const unread = list.data?.pages[0]?.unreadCount ?? 0;

  return (
    <FlatList
      data={items}
      keyExtractor={(n) => n.id}
      refreshing={list.isRefetching}
      onRefresh={() => void list.refetch()}
      onEndReached={() => {
        if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
      }}
      ListHeaderComponent={
        unread > 0 ? (
          <Button
            title={`Mark all ${unread} as read`}
            kind="plain"
            busy={markRead.isPending}
            onPress={() => markRead.mutate(undefined)}
          />
        ) : undefined
      }
      ListEmptyComponent={
        list.isLoading ? (
          <ActivityIndicator />
        ) : list.error ? (
          <ErrorText message={errorMessage(list.error)} />
        ) : (
          <Hint>Nothing here yet. Ride updates and payments will show up here.</Hint>
        )
      }
      ListFooterComponent={list.isFetchingNextPage ? <ActivityIndicator /> : undefined}
      renderItem={({ item }) => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${item.isRead ? '' : 'Unread. '}${item.title}. ${item.message}`}
          onPress={() => {
            if (!item.isRead) markRead.mutate([item.id]);
            onOpen(item);
          }}
          style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}
        >
          <View style={[styles.dot, item.isRead && { backgroundColor: 'transparent' }]} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.title, item.isRead && { fontWeight: '500' }]}>{item.title}</Text>
            <Text style={styles.message}>{item.message}</Text>
            <Text style={styles.time}>{when(item.createdAt)}</Text>
          </View>
        </Pressable>
      )}
    />
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderColor: colors.line,
    gap: 10,
  },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: 7, backgroundColor: colors.accent },
  title: { fontSize: 16, fontWeight: '700', color: colors.ink },
  message: { fontSize: 15, color: colors.ink },
  time: { fontSize: 13, color: colors.muted },
});
