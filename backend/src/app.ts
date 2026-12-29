import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import {
  API_PREFIX,
  type DependencyCheck,
  type HealthResponse,
  type ReadyResponse,
} from '@taskerrr/shared-types';
import { LIMITS } from './config/limits.ts';
import { authRoutes } from './modules/auth/auth.routes.ts';
import { createAuthService } from './modules/auth/auth.service.ts';
import type { SmsProvider } from './modules/auth/sms.ts';
import type { TokenService } from './modules/auth/tokens.ts';
import {
  adminVerificationRoutes,
  driverRoutes,
  vehicleTypeRoutes,
} from './modules/drivers/drivers.routes.ts';
import { createDriversService } from './modules/drivers/drivers.service.ts';
import { devStorageRoutes } from './modules/storage/dev-storage.routes.ts';
import { LocalStorageProvider, type StorageProvider } from './modules/storage/storage.ts';
import type { MapsProvider } from './modules/maps/maps.ts';
import { quoteRoutes } from './modules/pricing/quotes.routes.ts';
import { createQuotesService } from './modules/pricing/quotes.service.ts';
import { createDispatchService, type DispatchEvents } from './modules/dispatch/dispatch.service.ts';
import {
  driverOfferRoutes,
  driverTripRoutes,
  rideHistoryRoutes,
  rideRoutes,
} from './modules/rides/rides.routes.ts';
import { createRidesService } from './modules/rides/rides.service.ts';
import { createTripService } from './modules/rides/trip.service.ts';
import { createHistoryService } from './modules/rides/history.service.ts';
import { createRatingsService } from './modules/ratings/ratings.service.ts';
import { adminRatingRoutes, rideRatingRoutes } from './modules/ratings/ratings.routes.ts';
import {
  adminSosRoutes,
  emergencyContactRoutes,
  publicShareRoutes,
  rideSafetyRoutes,
} from './modules/safety/safety.routes.ts';
import { createSafetyService } from './modules/safety/safety.service.ts';
import { FakeGateway, type PaymentGateway } from './modules/payments/gateway.ts';
import {
  devPaymentRoutes,
  earningsRoutes,
  paymentRoutes,
  ridePaymentRoutes,
  type RequestWithRawBody,
  adminPaymentRoutes,
} from './modules/payments/payments.routes.ts';
import { createPaymentsService } from './modules/payments/payments.service.ts';
import { createWalletsService } from './modules/wallets/wallets.service.ts';
import { adminWalletRoutes, walletRoutes } from './modules/wallets/wallets.routes.ts';
import { notificationRoutes } from './modules/notifications/notifications.routes.ts';
import type { NotificationsService } from './modules/notifications/notifications.service.ts';
import { presenceRoutes } from './modules/presence/presence.routes.ts';
import { adminChatRoutes, rideChatRoutes } from './modules/chat/chat.routes.ts';
import { createChatService } from './modules/chat/chat.service.ts';
import { adminSupportRoutes, supportRoutes } from './modules/support/support.routes.ts';
import { createSupportService } from './modules/support/support.service.ts';
import { createPresenceService } from './modules/presence/presence.service.ts';
import type { RealtimePublisher } from './realtime/publisher.ts';
import { adminUserRoutes, meRoutes } from './modules/users/users.routes.ts';
import { errorHandler, notFound, requestId } from './shared/middleware.ts';

export interface AppDeps {
  pool: Pool;
  redis: Redis;
  logger: Logger;
  corsOrigins: string[];
  tokens: TokenService;
  sms: SmsProvider;
  storage: StorageProvider;
  maps: MapsProvider;
  /** After-commit hooks for dispatch and realtime (Phase 4 slice B wires them). */
  events?: DispatchEvents;
  publisher: RealtimePublisher;
  gateway: PaymentGateway;
  /** Shared with the ride events, so offers, ride changes and payments notify through one service. */
  notifications: NotificationsService;
  /** Customer website base URL for share-trip links. */
  webUrl?: string;
  /** Number of proxies in front of the API (for correct client IPs in rate limits). */
  trustProxy?: number;
}

async function check(probe: () => Promise<unknown>): Promise<DependencyCheck> {
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error('timeout')), LIMITS.redis.commandTimeoutMs).unref(),
  );
  try {
    await Promise.race([probe(), timeout]);
    return 'up';
  } catch {
    return 'down';
  }
}

export function createApp({
  pool,
  redis,
  logger,
  corsOrigins,
  tokens,
  sms,
  storage,
  maps,
  events = {},
  publisher,
  gateway,
  notifications,
  webUrl = 'http://localhost:3000',
  trustProxy = 0,
}: AppDeps): Express {
  const app = express();
  app.set('trust proxy', trustProxy);
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: corsOrigins }));
  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const id = requestId(req.headers['x-request-id']);
        res.setHeader('X-Request-Id', id);
        return id;
      },
    }),
  );
  // Keep the exact bytes for webhook signature checks (AI rule R-46).
  app.use(
    express.json({
      limit: LIMITS.http.bodyLimit,
      verify: (req, _res, buf) => {
        (req as RequestWithRawBody).rawBody = Buffer.from(buf);
      },
    }),
  );

  const api = express.Router();

  // Public, no auth: liveness only, reveals nothing.
  api.get('/health', (_req, res) => {
    const body: HealthResponse = {
      status: 'ok',
      service: 'taskerrr-backend',
      time: new Date().toISOString(),
    };
    res.json(body);
  });

  // Public, no auth: readiness of dependencies (up/down only, no details).
  api.get('/ready', async (_req, res) => {
    const [postgres, redisCheck] = await Promise.all([
      check(() => pool.query('SELECT 1')),
      check(() => redis.ping()),
    ]);
    const ready = postgres === 'up' && redisCheck === 'up';
    const body: ReadyResponse = {
      status: ready ? 'ready' : 'not_ready',
      checks: { postgres, redis: redisCheck },
    };
    res.status(ready ? 200 : 503).json(body);
  });

  const auth = createAuthService({ pool, redis, tokens, sms });
  api.use('/auth', authRoutes(auth, tokens));
  api.use('/me', meRoutes(pool, auth, tokens));
  api.use('/admin/users', adminUserRoutes(pool, tokens));

  const drivers = createDriversService({ pool, storage });
  const ratings = createRatingsService({ pool });
  const history = createHistoryService({ pool, scoresOf: ratings.myScores });
  api.use('/drivers/me/trips', driverTripRoutes(history, tokens));
  api.use('/drivers/me/offers', driverOfferRoutes(createDispatchService({ pool, events }), tokens));
  api.use('/drivers/me', presenceRoutes(createPresenceService({ pool, redis, publisher }), tokens));
  api.use('/drivers', driverRoutes(drivers, tokens));
  api.use('/vehicle-types', vehicleTypeRoutes(drivers, tokens));
  api.use('/admin/verification', adminVerificationRoutes(drivers, tokens));
  const quotes = createQuotesService({ pool, redis, maps });
  api.use('/quotes', quoteRoutes(quotes, tokens));
  const safety = createSafetyService({
    pool,
    redis,
    tokens,
    sms,
    publisher,
    webUrl,
    log: (m, d) => logger.warn(d, m),
  });
  api.use('/me/notifications', notificationRoutes(notifications, tokens));
  api.use('/me/emergency-contacts', emergencyContactRoutes(safety, tokens));
  api.use('/rides', rideSafetyRoutes(safety, tokens));
  const payments = createPaymentsService({
    pool,
    gateway,
    publisher,
    onRidePaid: (p) => notifications.paymentReceived(p),
  });
  api.use('/rides', ridePaymentRoutes(payments, tokens));
  api.use('/payments', paymentRoutes(payments, gateway, tokens));
  api.use('/drivers/me/earnings', earningsRoutes(payments, tokens));
  api.use('/admin', adminPaymentRoutes(payments, tokens));
  const wallets = createWalletsService({ pool, payments });
  api.use('/me/wallet', walletRoutes(wallets, tokens));
  api.use('/admin/wallets', adminWalletRoutes(wallets, tokens));
  if (gateway instanceof FakeGateway)
    api.use('/dev-payments', devPaymentRoutes(payments, gateway, tokens));
  api.use('/rides', rideHistoryRoutes(history, tokens));
  api.use('/rides', rideRatingRoutes(ratings, tokens));
  const chat = createChatService({ pool, redis, storage, publisher });
  api.use('/rides', rideChatRoutes(chat, tokens));
  api.use('/admin', adminChatRoutes(chat, tokens));
  api.use('/admin/ratings', adminRatingRoutes(ratings, tokens));
  const support = createSupportService({ pool });
  api.use('/support/tickets', supportRoutes(support, tokens));
  api.use('/admin/support/tickets', adminSupportRoutes(support, tokens));
  api.use('/share', publicShareRoutes(safety, redis));
  api.use('/admin/sos', adminSosRoutes(safety, tokens));
  api.use(
    '/rides',
    rideRoutes(
      createRidesService({ pool, redis, quotes, events }),
      createTripService({
        pool,
        redis,
        tokens,
        events,
        chargeWallet: (customerId, rideId) => payments.payRideFromWallet(customerId, rideId),
      }),
      tokens,
    ),
  );
  // Development stand-in for signed S3 links; only exists with the local provider (env refuses it in production).
  if (storage instanceof LocalStorageProvider) api.use('/dev-storage', devStorageRoutes(storage));

  app.use(API_PREFIX, api);
  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}
