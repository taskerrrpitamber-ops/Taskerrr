import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import {
  CHAT_PHOTO_CONTENT_TYPES,
  DRIVER_ACTIVE_RIDE_STATUSES,
  isTerminalRideStatus,
  MAX_CHAT_PHOTO_BYTES,
  type AdminChatMessage,
  type ChatMessage,
  type ChatPhotoContentType,
  type ChatPhotoUpload,
  type ChatThread,
} from '@taskerrr/shared-types';
import { LIMITS } from '../../config/limits.ts';
import { dbOf } from '../../db/client.ts';
import type { RealtimePublisher } from '../../realtime/publisher.ts';
import { AppError } from '../../shared/errors.ts';
import { consumeRateLimit } from '../../shared/rate-limit.ts';
import { withTransaction } from '../../shared/transaction.ts';
import { recordAudit } from '../audit/audit.repository.ts';
import { findRide, type RideRecord } from '../rides/rides.repository.ts';
import type { StorageProvider } from '../storage/storage.ts';
import * as repo from './chat.repository.ts';

type Side = 'CUSTOMER' | 'DRIVER';
const notFound = () => new AppError('NOT_FOUND', 'Not found');
const photoPrefix = (rideId: string, userId: string) => `chat-photos/${rideId}/${userId}/`;

/**
 * In-app chat (APP_PERMISSIONS.md §12.6). The booking's customer and its current driver send text and photos
 * while the booking is active, and can read the conversation until 24 hours after it ends. Admins read any chat
 * for disputes (audited) and remove abusive messages (audited; rows are never changed).
 */
export function createChatService(deps: {
  pool: Pool;
  redis: Redis;
  storage: StorageProvider;
  publisher: RealtimePublisher;
  limits?: {
    readableAfterEndSec: number;
    maxMessagesPerConversation: number;
    sendPerMinute: number;
  };
  now?: () => number;
}) {
  const { pool, redis, storage, publisher, limits = LIMITS.chat, now = Date.now } = deps;
  const db = dbOf(pool);

  /** Which side the caller is on; anyone else (including a driver who cancelled) gets 404 (R-41). */
  async function access(
    userId: string,
    rideId: string,
  ): Promise<{ record: RideRecord; side: Side }> {
    const record = await findRide(db, rideId);
    if (record?.customerId === userId) return { record, side: 'CUSTOMER' };
    if (record && record.driverUserId === userId) return { record, side: 'DRIVER' };
    throw notFound();
  }

  function windowOf(record: RideRecord) {
    const canSend =
      record.driverId !== null && DRIVER_ACTIVE_RIDE_STATUSES.some((s) => s === record.ride.status);
    const ended = record.ride.completedAt ?? record.ride.cancelledAt;
    const readableUntil =
      isTerminalRideStatus(record.ride.status) && ended
        ? new Date(new Date(ended).getTime() + limits.readableAfterEndSec * 1000).toISOString()
        : null;
    return { canSend, readableUntil };
  }

  const photoUrl = async (key: string | null) =>
    key ? (await storage.createViewUrl(key)).url : null;

  async function toMessage(row: repo.ChatRow, userId: string): Promise<ChatMessage> {
    const removed = row.removed_reason !== null;
    return {
      id: row.id,
      from: row.sender_role,
      mine: row.sender_id === userId,
      body: removed ? null : row.body,
      photoUrl: removed ? null : await photoUrl(row.image_storage_key),
      removed,
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  function requireOpen(record: RideRecord) {
    if (!windowOf(record).canSend)
      throw new AppError('INVALID_STATE', 'Chat is open only while the ride is active');
  }

  return {
    async thread(userId: string, rideId: string): Promise<ChatThread> {
      const { record } = await access(userId, rideId);
      const { canSend, readableUntil } = windowOf(record);
      if (readableUntil && now() > Date.parse(readableUntil))
        throw new AppError('INVALID_STATE', 'This chat closed 24 hours after the ride ended');
      if (!record.driverId) return { rideId, messages: [], canSend: false, readableUntil };
      const rows = await repo.listConversation(
        db,
        rideId,
        record.driverId,
        limits.maxMessagesPerConversation,
      );
      return {
        rideId,
        messages: await Promise.all(rows.map((r) => toMessage(r, userId))),
        canSend,
        readableUntil,
      };
    },

    /** A signed upload link for one photo; the key carries the ride and the sender, so only they can send it. */
    async photoUploadUrl(
      userId: string,
      rideId: string,
      input: { contentType: ChatPhotoContentType; sizeBytes: number },
    ): Promise<ChatPhotoUpload> {
      const { record } = await access(userId, rideId);
      requireOpen(record);
      const ext = input.contentType === 'image/png' ? 'png' : 'jpg';
      const photoKey = `${photoPrefix(rideId, userId)}${randomUUID()}.${ext}`;
      const target = await storage.createUploadUrl({
        key: photoKey,
        contentType: input.contentType,
        maxBytes: MAX_CHAT_PHOTO_BYTES,
      });
      return {
        photoKey,
        uploadUrl: target.url,
        method: target.method,
        headers: target.headers,
        expiresInSeconds: target.expiresInSeconds,
      };
    },

    async send(
      userId: string,
      rideId: string,
      input: { body?: string | undefined; photoKey?: string | undefined },
    ): Promise<ChatMessage> {
      const { record, side } = await access(userId, rideId);
      requireOpen(record);
      const driverId = record.driverId as string;
      await consumeRateLimit(redis, `ratelimit:chat:${userId}`, limits.sendPerMinute, 60);
      if (input.photoKey) {
        if (!input.photoKey.startsWith(photoPrefix(rideId, userId)))
          throw new AppError('VALIDATION_FAILED', 'Unknown photo');
        const stored = await storage.stat(input.photoKey);
        if (
          !stored ||
          stored.sizeBytes > MAX_CHAT_PHOTO_BYTES ||
          !CHAT_PHOTO_CONTENT_TYPES.some((t) => t === stored.contentType)
        )
          throw new AppError('VALIDATION_FAILED', 'The photo has not finished uploading');
      }
      // A soft cap: the read is capped too, so a few messages over it under a race do no harm.
      if ((await repo.countConversation(db, rideId, driverId)) >= limits.maxMessagesPerConversation)
        throw new AppError('LIMIT_REACHED', 'This chat is full');
      const row = await repo.insertMessage(db, {
        rideId,
        driverId,
        senderId: userId,
        senderRole: side,
        body: input.body ?? null,
        photoKey: input.photoKey ?? null,
      });
      if (!row) throw new AppError('CONFLICT', 'This photo was already sent');
      // After the insert (R-31): tell the other side; it fetches the chat over REST (R-53).
      const room = side === 'CUSTOMER' ? `driver:${driverId}` : `user:${record.customerId}`;
      await publisher.publish(room, 'chat:message', { rideId, messageId: row.id });
      return toMessage(row, userId);
    },

    // ---- admin ----

    /** Every conversation of a ride, removed messages included. Each read is audited (disputes only). */
    async adminThread(
      adminId: string,
      rideId: string,
      requestId?: string,
    ): Promise<AdminChatMessage[]> {
      if (!(await findRide(db, rideId))) throw notFound();
      await recordAudit(db, {
        actorId: adminId,
        action: 'CHAT_VIEWED',
        entityType: 'ride',
        entityId: rideId,
        requestId: requestId ?? null,
      });
      const rows = await repo.listRideMessages(db, rideId, limits.maxMessagesPerConversation * 3);
      return Promise.all(
        rows.map(async (r) => ({
          id: r.id,
          rideId: r.ride_id,
          driverId: r.driver_id,
          senderId: r.sender_id,
          from: r.sender_role,
          body: r.body,
          photoUrl: await photoUrl(r.image_storage_key),
          removed: r.removed_reason !== null,
          removedReason: r.removed_reason,
          createdAt: new Date(r.created_at).toISOString(),
        })),
      );
    },

    async remove(
      adminId: string,
      messageId: string,
      reason: string,
      requestId?: string,
    ): Promise<void> {
      await withTransaction(pool, async (client) => {
        const tx = dbOf(client);
        if (!(await repo.findMessage(tx, messageId))) throw notFound();
        if (await repo.insertRemoval(tx, messageId, adminId, reason))
          await recordAudit(tx, {
            actorId: adminId,
            action: 'CHAT_MESSAGE_REMOVED',
            entityType: 'chat_message',
            entityId: messageId,
            reason,
            requestId: requestId ?? null,
          });
      });
    },
  };
}

export type ChatService = ReturnType<typeof createChatService>;
