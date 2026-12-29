/** Phase 7: the key events that create an in-app notification and a push (IMPLEMENTATION_PLAN.md Phase 7). */
export const NOTIFICATION_TYPES = [
  'RIDE_OFFER',
  'DRIVER_ASSIGNED',
  'DRIVER_ARRIVED',
  'RIDE_COMPLETED',
  'PAYMENT_RECEIVED',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** Which app a notification belongs to: one person can use both apps with the same phone number. */
export const NOTIFICATION_APPS = ['CUSTOMER', 'DRIVER'] as const;
export type NotificationApp = (typeof NOTIFICATION_APPS)[number];

export interface AppNotification {
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  rideId: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface NotificationPage {
  items: AppNotification[];
  /** Pass back as `cursor` for the next (older) page; null on the last page. */
  nextCursor: string | null;
  unreadCount: number;
}
