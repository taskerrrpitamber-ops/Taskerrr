import type { Pool } from 'pg';
import type {
  AppNotification,
  NotificationApp,
  NotificationPage,
  PaymentMethod,
  Ride,
  RideOffer,
} from '@taskerrr/shared-types';
import { LIMITS } from '../../config/limits.ts';
import { dbOf } from '../../db/client.ts';
import { decodeCursor, encodeCursor } from '../../shared/cursor.ts';
import { userIdOfDriver } from '../drivers/drivers.repository.ts';
import { forgetPushTokens, pushTokensOf } from '../users/users.repository.ts';
import * as repo from './notifications.repository.ts';
import type { PushProvider } from './push.ts';

const rupees = (paise: number) =>
  paise % 100 === 0 ? `₹${paise / 100}` : `₹${(paise / 100).toFixed(2)}`;
const km = (meters: number) => `${(meters / 1000).toFixed(1)} km`;
const METHOD_LABEL: Record<PaymentMethod, string> = {
  CASH: 'in cash',
  UPI: 'by UPI',
  CARD: 'by card',
  WALLET: 'from your wallet',
};

/** The customer-facing message for a ride status, or null when that status isn't a key event. */
function rideMessage(ride: Ride): Omit<repo.NewNotification, 'userId' | 'dedupeKey'> | null {
  // Royal bookings speak of a chauffeur (Q85 default); every other booking of a driver.
  const role = ride.vehicleTypeCode === LIMITS.royal.vehicleTypeCode ? 'chauffeur' : 'driver';
  const who = ride.driver?.firstName ?? `Your ${role}`;
  const base = { app: 'CUSTOMER' as const, rideId: ride.id };
  if (ride.status === 'ACCEPTED') {
    const v = ride.driver?.vehicle;
    return {
      ...base,
      type: 'DRIVER_ASSIGNED',
      title: `Your ${role} is on the way`,
      message: v
        ? `${who} is coming in a ${v.color} ${v.brand} ${v.model} (${v.registrationNumber}).`
        : `${who} is coming to pick you up.`,
    };
  }
  if (ride.status === 'DRIVER_ARRIVED')
    return {
      ...base,
      type: 'DRIVER_ARRIVED',
      title: `Your ${role} has arrived`,
      message: `${who} is at the pickup point. Share your ride code to start the trip.`,
    };
  if (ride.status === 'COMPLETED')
    return {
      ...base,
      type: 'RIDE_COMPLETED',
      title: 'Trip complete',
      message: `You have reached your drop point. Total ${rupees(ride.totalPaise)}.`,
    };
  return null;
}

/**
 * Notifications (APP_PERMISSIONS.md §10: everyone reads and marks their own). Each key event becomes one row,
 * and the push goes out only when that row is new, so retried events never push twice (loop rules B5).
 * Called after commit (AI rule R-31); push failures are logged and never fail the caller.
 */
export function createNotificationsService(deps: {
  pool: Pool;
  push: PushProvider;
  log?: (msg: string, data: Record<string, unknown>) => void;
}) {
  const { pool, push, log = () => {} } = deps;
  const db = dbOf(pool);

  async function sendPush(userId: string, app: NotificationApp, n: AppNotification) {
    const tokens = await pushTokensOf(db, userId, app);
    if (tokens.length === 0) return;
    try {
      const { invalidTokens } = await push.send(tokens, {
        title: n.title,
        body: n.message,
        data: { notificationId: n.id, type: n.type, ...(n.rideId ? { rideId: n.rideId } : {}) },
      });
      await forgetPushTokens(db, userId, invalidTokens);
    } catch (err) {
      // The in-app row is already saved, so the person still sees it next time they open the app.
      log('push failed', { notificationId: n.id, err: String(err) });
    }
  }

  async function notify(input: repo.NewNotification): Promise<AppNotification | null> {
    const created = await repo.insertNotification(db, input);
    if (created) await sendPush(input.userId, input.app, created);
    return created;
  }

  return {
    notify,

    /** Driver assigned, driver arrived and ride completed, to the customer. One per status version. */
    async rideChanged(ride: Ride, customerId: string): Promise<AppNotification | null> {
      const message = rideMessage(ride);
      if (!message) return null;
      return notify({
        ...message,
        userId: customerId,
        dedupeKey: `ride:${ride.id}:v${ride.statusVersion}`,
      });
    },

    /** A new offer, to the driver's app. A driver is offered a ride at most once, so one key per pair. */
    async offerCreated(driverId: string, offer: RideOffer): Promise<AppNotification | null> {
      const userId = await userIdOfDriver(db, driverId);
      if (!userId) return null;
      return notify({
        userId,
        app: 'DRIVER',
        type: 'RIDE_OFFER',
        title: 'New ride request',
        message: `${rupees(offer.offeredFarePaise)} for a ${km(offer.tripDistanceMeters)} trip, pickup ${km(offer.pickupDistanceMeters)} away. Open the app to accept.`,
        rideId: offer.rideId,
        dedupeKey: `offer:${offer.offerId}`,
      });
    },

    /** A ride payment that succeeded, to the customer. */
    async paymentReceived(p: {
      paymentId: string;
      rideId: string;
      customerId: string;
      amountPaise: number;
      method: PaymentMethod;
    }): Promise<AppNotification | null> {
      return notify({
        userId: p.customerId,
        app: 'CUSTOMER',
        type: 'PAYMENT_RECEIVED',
        title: 'Payment received',
        message: `${rupees(p.amountPaise)} paid ${METHOD_LABEL[p.method]} for your ride. Thank you!`,
        rideId: p.rideId,
        dedupeKey: `payment:${p.paymentId}`,
      });
    },

    async list(
      userId: string,
      query: { app: NotificationApp; cursor?: string | undefined; limit: number },
    ): Promise<NotificationPage> {
      const [{ items, next }, unread] = await Promise.all([
        repo.listNotifications(db, userId, query.app, {
          before: decodeCursor(query.cursor),
          limit: query.limit,
        }),
        repo.unreadCount(db, userId, query.app),
      ]);
      return { items, nextCursor: next ? encodeCursor(next) : null, unreadCount: unread };
    },

    async markRead(
      userId: string,
      input: { app: NotificationApp; ids?: string[] | undefined },
    ): Promise<{ unreadCount: number }> {
      await repo.markRead(db, userId, input.app, input.ids);
      return { unreadCount: await repo.unreadCount(db, userId, input.app) };
    },
  };
}

export type NotificationsService = ReturnType<typeof createNotificationsService>;
