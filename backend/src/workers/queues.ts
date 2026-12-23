import { Queue, type QueueOptions } from 'bullmq';
import type { Redis } from 'ioredis';
import { LIMITS } from '../config/limits.ts';

/** Loop rules B4: 5 attempts, exponential backoff, failed jobs are kept for alerts and never re-enqueued. */
export const DEFAULT_JOB_OPTIONS: NonNullable<QueueOptions['defaultJobOptions']> = {
  attempts: LIMITS.jobs.attempts,
  backoff: { type: 'exponential', delay: LIMITS.jobs.backoffBaseMs },
  removeOnComplete: 1_000,
  removeOnFail: false,
};

export function createQueue(name: string, connection: Redis): Queue {
  return new Queue(name, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });
}
