import { createServer } from 'node:http';
import { createApp } from './app.ts';
import { loadDotEnvIfPresent, loadEnv } from './config/env.ts';
import { LIMITS } from './config/limits.ts';
import { createPool } from './config/postgres.ts';
import { createRedis } from './config/redis.ts';
import { createSmsProvider } from './modules/auth/sms.ts';
import { createTokenService } from './modules/auth/tokens.ts';
import { CachedMapsProvider, FakeMapsProvider } from './modules/maps/maps.ts';
import { LocalStorageProvider } from './modules/storage/storage.ts';
import { attachSocketServer } from './realtime/socket.ts';
import { createLogger } from './shared/logger.ts';

loadDotEnvIfPresent();
const env = loadEnv();
const logger = createLogger(env.LOG_LEVEL);
const pool = createPool(env.DATABASE_URL);
const redis = createRedis(env.REDIS_URL);

const tokens = createTokenService(env.JWT_SECRET);
const sms = createSmsProvider(env.SMS_PROVIDER);
const storage = new LocalStorageProvider(
  env.LOCAL_STORAGE_DIR,
  env.JWT_SECRET,
  env.PUBLIC_API_URL ?? `http://localhost:${env.PORT}`,
);
const app = createApp({
  pool,
  redis,
  logger,
  corsOrigins: env.CORS_ORIGINS,
  tokens,
  sms,
  storage,
  maps: new CachedMapsProvider(new FakeMapsProvider(), redis),
  trustProxy: env.TRUST_PROXY,
});
const server = createServer(app);
server.requestTimeout = LIMITS.http.requestTimeoutMs;
const io = attachSocketServer(server, { tokens, corsOrigins: env.CORS_ORIGINS });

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
  await Promise.allSettled([pool.end(), redis.quit()]);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
