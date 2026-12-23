import { loadEnv } from '../src/config/env.ts';
import { createPool } from '../src/config/postgres.ts';
import { createRedis } from '../src/config/redis.ts';
import { createLogger } from '../src/shared/logger.ts';

// vitest.config.ts points these at the taskerrr_test database and Redis db 1.
export const testEnv = loadEnv();
export const makePool = () => createPool(testEnv.DATABASE_URL);
export const makeRedis = () => createRedis(testEnv.REDIS_URL);
export const testLogger = createLogger('silent');
