import type { Redis } from 'ioredis';
import { AppError } from './errors.ts';

/**
 * Fixed-window counter in Redis. Every key has a TTL (loop rules B6).
 * Throws 429 RATE_LIMITED with retryAfterSeconds when the window is used up.
 */
export async function consumeRateLimit(
  redis: Redis,
  key: string,
  limit: number,
  windowSec: number,
): Promise<void> {
  const results = await redis.multi().incr(key).expire(key, windowSec, 'NX').ttl(key).exec();
  const count = Number(results?.[0]?.[1] ?? 0);
  if (count > limit) {
    const ttl = Number(results?.[2]?.[1] ?? windowSec);
    throw new AppError('RATE_LIMITED', 'Too many attempts, please try again later', {
      retryAfterSeconds: ttl > 0 ? ttl : windowSec,
    });
  }
}
