import { createServer } from 'node:http';
import { Redis } from 'ioredis';
import { createApp } from './app.ts';
import { loadDotEnvIfPresent, loadEnv } from './config/env.ts';
import { LIMITS } from './config/limits.ts';
import { createPool } from './config/postgres.ts';
import { createQueueConnection, createRedis } from './config/redis.ts';
import { dbOf } from './db/client.ts';
import { createSmsProvider } from './modules/auth/sms.ts';
import { createTokenService } from './modules/auth/tokens.ts';
import { createDispatchService } from './modules/dispatch/dispatch.service.ts';
import { createDispatcher, type Dispatcher } from './modules/dispatch/dispatcher.ts';
import { findDriverForDispatch } from './modules/drivers/drivers.repository.ts';
import { CachedMapsProvider, FakeMapsProvider } from './modules/maps/maps.ts';
import { createGateway } from './modules/payments/gateway.ts';
import { createNotificationsService } from './modules/notifications/notifications.service.ts';
import { createPushProvider } from './modules/notifications/push.ts';
import { createPresenceService } from './modules/presence/presence.service.ts';
import { LocalStorageProvider } from './modules/storage/storage.ts';
import { createRealtimePublisher } from './realtime/publisher.ts';
import { createRideEvents } from './realtime/ride-events.ts';
import { attachSocketServer } from './realtime/socket.ts';
import { createLogger } from './shared/logger.ts';
import { createBullScheduler, DISPATCH_QUEUE } from './workers/dispatch-queue.ts';
import { createQueue } from './workers/queues.ts';

loadDotEnvIfPresent();
const env = loadEnv();
const logger = createLogger(env.LOG_LEVEL);
const log = (msg: string, data: Record<string, unknown>) => logger.warn(data, msg);
const pool = createPool(env.DATABASE_URL);
const redis = createRedis(env.REDIS_URL);
const queueConnection = createQueueConnection(env.REDIS_URL);
const subscriber = new Redis(env.REDIS_URL);

const tokens = createTokenService(env.JWT_SECRET);
const sms = createSmsProvider(env.SMS_PROVIDER);
const storage = new LocalStorageProvider(
  env.LOCAL_STORAGE_DIR,
  env.JWT_SECRET,
  env.PUBLIC_API_URL ?? `http://localhost:${env.PORT}`,
);
const publisher = createRealtimePublisher(redis);

// The API only enqueues dispatch jobs; the worker process runs them.
const dispatchQueue = createQueue(DISPATCH_QUEUE, queueConnection);
const scheduler = createBullScheduler(dispatchQueue);
let dispatcher: Dispatcher | null = null;
const notifications = createNotificationsService({
  pool,
  push: createPushProvider(env.PUSH_PROVIDER),
  log,
});
const events = createRideEvents({
  pool,
  redis,
  publisher,
  scheduler,
  getDispatcher: () => dispatcher,
  notifications,
  log,
});
dispatcher = createDispatcher({
  pool,
  redis,
  dispatch: createDispatchService({ pool, events }),
  scheduler,
  events,
  log,
});

const app = createApp({
  pool,
  redis,
  logger,
  corsOrigins: env.CORS_ORIGINS,
  tokens,
  sms,
  storage,
  maps: new CachedMapsProvider(new FakeMapsProvider(), redis),
  events,
  publisher,
  gateway: createGateway(env, redis),
  notifications,
  webUrl: env.PUBLIC_WEB_URL,
  trustProxy: env.TRUST_PROXY,
});
const server = createServer(app);
server.requestTimeout = LIMITS.http.requestTimeoutMs;
const presence = createPresenceService({ pool, redis, publisher });
const io = attachSocketServer(server, {
  tokens,
  corsOrigins: env.CORS_ORIGINS,
  subscriber,
  resolveDriverId: async (userId) => (await findDriverForDispatch(dbOf(pool), userId))?.id ?? null,
  onDriverLocation: (userId, update) => presence.updateLocation(userId, update),
});

server.listen(env.PORT, () => logger.info({ port: env.PORT }, 'backend listening'));

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  // Loop rules B8: graceful shutdown gets 20 s, then we force exit.
  setTimeout(() => process.exit(1), LIMITS.shutdown.graceMs).unref();
  await io.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await dispatchQueue.close();
  await Promise.allSettled([pool.end(), redis.quit(), queueConnection.quit(), subscriber.quit()]);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
