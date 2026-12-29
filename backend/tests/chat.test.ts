import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChatMessage, ChatPhotoUpload, ChatThread } from '@taskerrr/shared-types';
import { dbOf } from '../src/db/client.ts';
import { grantRole } from '../src/modules/auth/roles.repository.ts';
import { createChatService } from '../src/modules/chat/chat.service.ts';
import { createDispatchService } from '../src/modules/dispatch/dispatch.service.ts';
import { REALTIME_CHANNEL, type RealtimeMessage } from '../src/realtime/publisher.ts';
import {
  bookRide,
  completeRide,
  createZone,
  eastOfPickup,
  goOnline,
  makeApprovedDriver,
  makeCustomer,
} from './fixtures.ts';
import { bearer, login, makeRedis, makeTestApp, waitUntil } from './helpers.ts';

const t = makeTestApp();
const api = () => request(t.app);
const dispatch = createDispatchService({ pool: t.pool });
const subscriber = makeRedis();
const relayed: RealtimeMessage[] = [];
let admin: { token: string; userId: string };
beforeAll(async () => {
  await createZone(t);
  await subscriber.subscribe(REALTIME_CHANNEL);
  subscriber.on('message', (_c, raw: string) => relayed.push(JSON.parse(raw) as RealtimeMessage));
  const first = await login(t);
  await grantRole(dbOf(t.pool), first.user.id, 'ADMIN');
  admin = { token: (await login(t, first.user.phone)).accessToken, userId: first.user.id };
});
afterAll(async () => {
  subscriber.disconnect();
  await t.close();
});

// A tiny valid-looking JPEG header is enough: storage checks type and size, not pixels.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

async function acceptedRide() {
  const c = await makeCustomer(t);
  const { ride } = await bookRide(t, c.token);
  const d = await makeApprovedDriver(t);
  await goOnline(t, d, eastOfPickup(0.05)).expect(200);
  const [offerId] = await dispatch.createOffersForRound(ride.id, 1, [
    { driverId: d.driverId, pickupDistanceMeters: 50 },
  ]);
  await api().post(`/api/v1/drivers/me/offers/${offerId}/accept`).set(bearer(d.token)).expect(200);
  return { c, d, rideId: ride.id };
}

const thread = (token: string, rideId: string) =>
  api().get(`/api/v1/rides/${rideId}/chat`).set(bearer(token));
const say = (token: string, rideId: string, body: object) =>
  api().post(`/api/v1/rides/${rideId}/chat/messages`).set(bearer(token)).send(body);

async function uploadPhoto(token: string, rideId: string): Promise<string> {
  const slot = (
    await api()
      .post(`/api/v1/rides/${rideId}/chat/photo-upload-url`)
      .set(bearer(token))
      .send({ contentType: 'image/jpeg', sizeBytes: JPEG.length })
      .expect(201)
  ).body as ChatPhotoUpload;
  const url = new URL(slot.uploadUrl);
  await api()
    .put(`${url.pathname}${url.search}`)
    .set('Content-Type', 'image/jpeg')
    .send(JPEG)
    .expect(204);
  return slot.photoKey;
}

describe('ride chat (APP_PERMISSIONS.md §12.6)', () => {
  it('lets the customer and the driver talk while the ride is active, and tells the other side', async () => {
    const { c, d, rideId } = await acceptedRide();
    const hi = (await say(c.token, rideId, { body: '  I am at gate 2  ' }).expect(201))
      .body as ChatMessage;
    expect(hi).toMatchObject({
      from: 'CUSTOMER',
      mine: true,
      body: 'I am at gate 2',
      removed: false,
    });
    await say(d.token, rideId, { body: 'Coming in 2 minutes' }).expect(201);

    const seenByDriver = (await thread(d.token, rideId).expect(200)).body as ChatThread;
    expect(seenByDriver.canSend).toBe(true);
    expect(seenByDriver.messages.map((m) => [m.from, m.mine, m.body])).toEqual([
      ['CUSTOMER', false, 'I am at gate 2'],
      ['DRIVER', true, 'Coming in 2 minutes'],
    ]);
    // The socket only says "something new" (no text); each side re-reads over REST.
    await waitUntil(async () =>
      relayed.find((m) => m.room === `driver:${d.driverId}` && m.event === 'chat:message'),
    );
    const toCustomer = await waitUntil(async () =>
      relayed.find((m) => m.room === `user:${c.userId}` && m.event === 'chat:message'),
    );
    expect(Object.keys(toCustomer.payload as object).sort()).toEqual(['messageId', 'rideId']);

    const stranger = await makeCustomer(t);
    await thread(stranger.token, rideId).expect(404);
    await say(stranger.token, rideId, { body: 'hello' }).expect(404);
  });

  it('sends a photo once, through a signed upload, and refuses photos that aren’t the sender’s', async () => {
    const { c, d, rideId } = await acceptedRide();
    const photoKey = await uploadPhoto(c.token, rideId);
    const sent = (await say(c.token, rideId, { photoKey }).expect(201)).body as ChatMessage;
    expect(sent.body).toBeNull();
    const seen = ((await thread(d.token, rideId).expect(200)).body as ChatThread).messages[0];
    const link = new URL(seen?.photoUrl as string);
    const file = await api().get(`${link.pathname}${link.search}`).expect(200);
    expect(Buffer.from(file.body as Buffer).equals(JPEG)).toBe(true);

    expect((await say(c.token, rideId, { photoKey })).status).toBe(409); // same photo twice
    await say(d.token, rideId, { photoKey }).expect(400); // someone else's upload
    const notUploaded = photoKey.replace(
      /[0-9a-f-]{36}\.jpg$/,
      '00000000-0000-4000-8000-000000000000.jpg',
    );
    await say(c.token, rideId, { photoKey: notUploaded }).expect(400);
    for (const body of [{}, { body: '   ' }, { body: 'x'.repeat(1001) }])
      await say(c.token, rideId, body).expect(400);
    await api()
      .post(`/api/v1/rides/${rideId}/chat/photo-upload-url`)
      .set(bearer(c.token))
      .send({ contentType: 'image/gif', sizeBytes: 10 })
      .expect(400);
  });

  it('opens only once a driver accepts, and is read-only for 24 h after the ride ends', async () => {
    const c = await makeCustomer(t);
    const { ride } = await bookRide(t, c.token);
    const searching = (await thread(c.token, ride.id).expect(200)).body as ChatThread;
    expect(searching).toMatchObject({ messages: [], canSend: false, readableUntil: null });
    expect((await say(c.token, ride.id, { body: 'hello?' })).status).toBe(409);

    const done = await completeRide(t);
    const after = (await thread(done.c.token, done.rideId).expect(200)).body as ChatThread;
    expect(after.canSend).toBe(false);
    expect(
      Date.parse(after.readableUntil as string) - Date.parse(done.ride.completedAt as string),
    ).toBe(24 * 3600 * 1000);
    expect((await say(done.d.token, done.rideId, { body: 'Thanks!' })).status).toBe(409);

    const dayLater = createChatService({
      pool: t.pool,
      redis: t.redis,
      storage: t.storage,
      publisher: t.publisher,
      now: () => Date.now() + 24 * 3600 * 1000 + 60_000,
    });
    await expect(dayLater.thread(done.c.userId, done.rideId)).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
  });

  it('shuts a driver who cancelled out of the chat, and the next driver starts fresh', async () => {
    const { c, d, rideId } = await acceptedRide();
    await say(c.token, rideId, { body: 'Please call when near' }).expect(201);
    await api()
      .post(`/api/v1/rides/${rideId}/driver-cancel`)
      .set(bearer(d.token))
      .send({ reason: 'Vehicle problem' })
      .expect(200);
    await thread(d.token, rideId).expect(404);
    expect(((await thread(c.token, rideId).expect(200)).body as ChatThread).messages).toEqual([]);
  });

  it('limits how fast one person sends (Q82 default)', async () => {
    const { c, rideId } = await acceptedRide();
    const chat = createChatService({
      pool: t.pool,
      redis: t.redis,
      storage: t.storage,
      publisher: t.publisher,
      limits: { readableAfterEndSec: 86_400, maxMessagesPerConversation: 500, sendPerMinute: 2 },
    });
    await t.redis.del(`ratelimit:chat:${c.userId}`);
    await chat.send(c.userId, rideId, { body: 'one' });
    await chat.send(c.userId, rideId, { body: 'two' });
    await expect(chat.send(c.userId, rideId, { body: 'three' })).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
  });
});

describe('chat moderation (admins)', () => {
  it('reads any chat (audited) and removes an abusive message without changing it', async () => {
    const { c, d, rideId } = await acceptedRide();
    const rude = (await say(d.token, rideId, { body: 'rude words' }).expect(201))
      .body as ChatMessage;
    await api().get(`/api/v1/admin/rides/${rideId}/chat`).set(bearer(c.token)).expect(403);
    const view = await api()
      .get(`/api/v1/admin/rides/${rideId}/chat`)
      .set(bearer(admin.token))
      .expect(200);
    expect(view.body.items).toEqual([
      expect.objectContaining({ id: rude.id, body: 'rude words', driverId: d.driverId }),
    ]);

    const remove = () =>
      api()
        .post(`/api/v1/admin/chat-messages/${rude.id}/remove`)
        .set(bearer(admin.token))
        .send({ reason: 'Abusive language' });
    await remove().expect(204);
    await remove().expect(204);
    const seen = ((await thread(c.token, rideId).expect(200)).body as ChatThread).messages[0];
    expect(seen).toMatchObject({ removed: true, body: null, photoUrl: null });

    const { rows } = await t.pool.query(
      `SELECT action FROM audit_logs WHERE entity_id IN ($1, $2) ORDER BY created_at`,
      [rideId, rude.id],
    );
    expect(rows.map((r) => r.action)).toEqual(['CHAT_VIEWED', 'CHAT_MESSAGE_REMOVED']);
    await expect(
      t.pool.query(`UPDATE chat_messages SET body = 'nice words' WHERE id = $1`, [rude.id]),
    ).rejects.toThrow(/append-only/);
    await expect(
      t.pool.query('DELETE FROM chat_message_removals WHERE message_id = $1', [rude.id]),
    ).rejects.toThrow(/append-only/);
  });
});
