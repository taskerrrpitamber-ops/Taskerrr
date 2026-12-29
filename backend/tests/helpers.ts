import { randomInt, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import type { LoginResponse } from '@taskerrr/shared-types';
import { createApp } from '../src/app.ts';
import { loadEnv } from '../src/config/env.ts';
import { createPool } from '../src/config/postgres.ts';
import { createRedis } from '../src/config/redis.ts';
import { MemorySmsProvider } from '../src/modules/auth/sms.ts';
import { createTokenService } from '../src/modules/auth/tokens.ts';
import { FakeMapsProvider } from '../src/modules/maps/maps.ts';
import { createNotificationsService } from '../src/modules/notifications/notifications.service.ts';
import { MemoryPushProvider } from '../src/modules/notifications/push.ts';
import { LocalStorageProvider } from '../src/modules/storage/storage.ts';
import { createRealtimePublisher } from '../src/realtime/publisher.ts';
import { FakeGateway } from '../src/modules/payments/gateway.ts';
import { createRideEvents } from '../src/realtime/ride-events.ts';
import type { DispatchScheduler } from '../src/modules/dispatch/dispatcher.ts';
import { createLogger } from '../src/shared/logger.ts';

// vitest.config.ts points these at the taskerrr_test database and Redis db 1.
export const testEnv = loadEnv();
export const makePool = () => createPool(testEnv.DATABASE_URL);
export const makeRedis = () => createRedis(testEnv.REDIS_URL);
export const testLogger = createLogger('silent');

/** Generated fake numbers only (AI rule R-47); the memory SMS provider never texts anyone. */
export const fakePhone = () => `+919${randomInt(100_000_000, 999_999_999)}`;
export const fakeDeviceId = () => `test-${randomUUID()}`;

/** Bounded wait for after-commit effects (never an unbounded loop, loop rules A4). */
export async function waitUntil<T>(
  check: () => Promise<T | undefined | false | null>,
  timeoutMs = 5000,
): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (let i = 0; i < 200 && Date.now() < until; i++) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('condition not met in time');
}

/** `events: true` wires the real after-commit handlers with a scheduler that only records what it was asked. */
export function makeTestApp(options: { events?: boolean } = {}) {
  const pool = makePool();
  const redis = makeRedis();
  const sms = new MemorySmsProvider();
  const tokens = createTokenService(testEnv.JWT_SECRET);
  const storageDir = mkdtempSync(path.join(tmpdir(), 'taskerrr-storage-'));
  const storage = new LocalStorageProvider(storageDir, testEnv.JWT_SECRET, 'http://api.test');
  const maps = new FakeMapsProvider();
  const publisher = createRealtimePublisher(redis);
  const scheduled: string[] = [];
  const scheduler: DispatchScheduler = {
    startRound: async (rideId, round, cycle) =>
      void scheduled.push(`start:${rideId}:${round}:${cycle}`),
    scheduleRoundTimeout: async (rideId, round, cycle) =>
      void scheduled.push(`timeout:${rideId}:${round}:${cycle}`),
    fireRoundTimeoutNow: async (rideId, round, cycle) =>
      void scheduled.push(`fire:${rideId}:${round}:${cycle}`),
  };
  const push = new MemoryPushProvider();
  const notifications = createNotificationsService({ pool, push });
  const events = options.events
    ? createRideEvents({
        pool,
        redis,
        publisher,
        scheduler,
        getDispatcher: () => null,
        notifications,
      })
    : {};
  const gateway = new FakeGateway('test-fake-gateway-secret-0123456789', redis);
  const app = createApp({
    pool,
    redis,
    logger: testLogger,
    corsOrigins: [],
    tokens,
    sms,
    storage,
    maps,
    publisher,
    events,
    gateway,
    notifications,
  });
  return {
    app,
    pool,
    redis,
    sms,
    tokens,
    storage,
    maps,
    publisher,
    scheduled,
    gateway,
    push,
    notifications,
    events,
    close: async () => {
      await pool.end();
      redis.disconnect();
      rmSync(storageDir, { recursive: true, force: true });
    },
  };
}

export type TestApp = ReturnType<typeof makeTestApp>;

/** Full OTP login through the public API. */
export async function login(
  t: TestApp,
  phone = fakePhone(),
  deviceId = fakeDeviceId(),
): Promise<LoginResponse> {
  await request(t.app)
    .post('/api/v1/auth/otp/request')
    .set('X-Device-Id', deviceId)
    .send({ phone })
    .expect(200);
  const code = t.sms.sent.get(phone);
  if (!code) throw new Error('no OTP captured');
  const res = await request(t.app)
    .post('/api/v1/auth/otp/verify')
    .set('X-Device-Id', deviceId)
    .send({ phone, code })
    .expect(200);
  return res.body as LoginResponse;
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
