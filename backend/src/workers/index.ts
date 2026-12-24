// Background worker process: `pnpm --filter @taskerrr/backend worker`.
import { Worker } from 'bullmq';
import { loadDotEnvIfPresent, loadEnv } from '../config/env.ts';
import { LIMITS } from '../config/limits.ts';
import { createPool } from '../config/postgres.ts';
import { createQueueConnection } from '../config/redis.ts';
import { createLogger } from '../shared/logger.ts';
import { expireDocuments } from './document-expiry.ts';
import { createQueue } from './queues.ts';

loadDotEnvIfPresent();
const env = loadEnv();
const logger = createLogger(env.LOG_LEVEL);
const pool = createPool(env.DATABASE_URL, 'worker');
const connection = createQueueConnection(env.REDIS_URL);

const MAINTENANCE = 'maintenance';
const maintenance = createQueue(MAINTENANCE, connection);
// Idempotent: re-running the worker updates the same scheduler instead of adding a second one.
await maintenance.upsertJobScheduler(
  'document-expiry-daily',
  { pattern: '30 0 * * *', tz: 'Asia/Kolkata' },
  { name: 'document-expiry' },
);

const worker = new Worker(
  MAINTENANCE,
  async (job) => {
    if (job.name === 'document-expiry') {
      const expired = await expireDocuments(pool);
      logger.info({ expired }, 'document expiry run finished');
      return { expired };
    }
    throw new Error(`Unknown job ${job.name}`);
  },
  { connection, concurrency: 1 },
);
worker.on('failed', (job, err) => logger.error({ job: job?.name, err }, 'job failed'));
logger.info('worker started');

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(1), LIMITS.shutdown.graceMs).unref();
  await worker.close();
  await maintenance.close();
  await Promise.allSettled([pool.end(), connection.quit()]);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
