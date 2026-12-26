// Background worker process: `pnpm --filter @taskerrr/backend worker`.
import { Worker } from 'bullmq';
import { loadDotEnvIfPresent, loadEnv } from '../config/env.ts';
import { LIMITS } from '../config/limits.ts';
import { createPool } from '../config/postgres.ts';
import { createQueueConnection, createRedis } from '../config/redis.ts';
import { createDispatchService } from '../modules/dispatch/dispatch.service.ts';
import { createDispatcher, type Dispatcher } from '../modules/dispatch/dispatcher.ts';
import { createGateway } from '../modules/payments/gateway.ts';
import { createPaymentsService } from '../modules/payments/payments.service.ts';
import { createPresenceService } from '../modules/presence/presence.service.ts';
import { createRealtimePublisher } from '../realtime/publisher.ts';
import { createRideEvents } from '../realtime/ride-events.ts';
import { createLogger } from '../shared/logger.ts';
import { createBullScheduler, DISPATCH_QUEUE, dispatchProcessor } from './dispatch-queue.ts';
import { expireDocuments } from './document-expiry.ts';
import { createQueue } from './queues.ts';

loadDotEnvIfPresent();
const env = loadEnv();
const logger = createLogger(env.LOG_LEVEL);
const log = (msg: string, data: Record<string, unknown>) => logger.warn(data, msg);
const pool = createPool(env.DATABASE_URL, 'worker');
const redis = createRedis(env.REDIS_URL);
const connection = createQueueConnection(env.REDIS_URL);
const publisher = createRealtimePublisher(redis);

// ---- dispatch: rounds and round timers ----
const dispatchQueue = createQueue(DISPATCH_QUEUE, connection);
const scheduler = createBullScheduler(dispatchQueue);
let dispatcher: Dispatcher | null = null;
const events = createRideEvents({
  pool,
  redis,
  publisher,
  scheduler,
  getDispatcher: () => dispatcher,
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
const dispatchWorker = new Worker(DISPATCH_QUEUE, dispatchProcessor(dispatcher), {
  connection,
  concurrency: 10,
});

// ---- maintenance: schedulers are idempotent (re-running the worker updates, never duplicates) ----
const MAINTENANCE = 'maintenance';
const maintenance = createQueue(MAINTENANCE, connection);
await maintenance.upsertJobScheduler(
  'document-expiry-daily',
  { pattern: '30 0 * * *', tz: 'Asia/Kolkata' },
  { name: 'document-expiry' },
);
await maintenance.upsertJobScheduler(
  'presence-sweep',
  { every: 30_000 },
  { name: 'presence-sweep' },
);
await maintenance.upsertJobScheduler('ride-watchdog', { every: 60_000 }, { name: 'ride-watchdog' });
await maintenance.upsertJobScheduler(
  'payment-reconcile',
  { every: 60_000 },
  { name: 'payment-reconcile' },
);
const payments = createPaymentsService({ pool, gateway: createGateway(env, redis), publisher });
const presence = createPresenceService({ pool, redis, publisher });

const maintenanceWorker = new Worker(
  MAINTENANCE,
  async (job) => {
    if (job.name === 'document-expiry') return { expired: await expireDocuments(pool) };
    if (job.name === 'presence-sweep') return presence.sweep(log);
    if (job.name === 'ride-watchdog') return (dispatcher as Dispatcher).watchdog();
    if (job.name === 'payment-reconcile') return payments.reconcile();
    throw new Error(`Unknown job ${job.name}`);
  },
  { connection, concurrency: 1 },
);

for (const w of [dispatchWorker, maintenanceWorker])
  w.on('failed', (job, err) => logger.error({ job: job?.name, err }, 'job failed'));
logger.info('worker started');

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(1), LIMITS.shutdown.graceMs).unref();
  await Promise.allSettled([dispatchWorker.close(), maintenanceWorker.close()]);
  await Promise.allSettled([dispatchQueue.close(), maintenance.close()]);
  await Promise.allSettled([pool.end(), redis.quit(), connection.quit()]);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
