import { Redis } from 'ioredis';
import { LIMITS } from './limits.ts';

const reconnectDelay = (times: number) => Math.min(times * 200, LIMITS.redis.reconnectMaxDelayMs);

/** App client: commands fail after 1 s instead of hanging (loop rules B8). */
export function createRedis(url: string): Redis {
  return new Redis(url, {
    commandTimeout: LIMITS.redis.commandTimeoutMs,
    maxRetriesPerRequest: 1,
    retryStrategy: reconnectDelay,
    lazyConnect: false,
  });
}

/** BullMQ needs blocking commands, so no command timeout and no per-request retry cap. */
export function createQueueConnection(url: string): Redis {
  return new Redis(url, { maxRetriesPerRequest: null, retryStrategy: reconnectDelay });
}
