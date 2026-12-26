import { Router } from 'express';
import { walletAdjustSchema, walletTopupSchema } from '@taskerrr/validation';
import { idParam } from '../../shared/params.ts';
import { authenticate, authorize, requireAuth } from '../auth/middleware.ts';
import type { TokenService } from '../auth/tokens.ts';
import { idempotencyKeyOf } from '../payments/payments.routes.ts';
import type { WalletsService } from './wallets.service.ts';

const requestIdOf = (req: { id?: unknown }) => (typeof req.id === 'string' ? req.id : undefined);

/** Mounted on /me/wallet (APP_PERMISSIONS.md §7: own wallet, view and top up). */
export function walletRoutes(wallets: WalletsService, tokens: TokenService): Router {
  const router = Router();
  router.get('/', authenticate(tokens), authorize('wallet:manage_own'), async (req, res) => {
    res.json(await wallets.wallet(requireAuth(req).userId));
  });
  router.post('/topup', authenticate(tokens), authorize('wallet:manage_own'), async (req, res) => {
    const { amountPaise } = walletTopupSchema.parse(req.body);
    res
      .status(201)
      .json(await wallets.topup(requireAuth(req).userId, amountPaise, idempotencyKeyOf(req)));
  });
  return router;
}

/** Mounted on /admin/wallets. */
export function adminWalletRoutes(wallets: WalletsService, tokens: TokenService): Router {
  const router = Router();
  router.get('/:userId', authenticate(tokens), authorize('wallet:view_any'), async (req, res) => {
    res.json(await wallets.wallet(idParam(req.params.userId)));
  });
  router.post(
    '/:userId/adjust',
    authenticate(tokens),
    authorize('wallet:adjust'),
    async (req, res) => {
      const { amountPaise, reason } = walletAdjustSchema.parse(req.body);
      res.json(
        await wallets.adjust(
          requireAuth(req).userId,
          idParam(req.params.userId),
          amountPaise,
          reason,
          idempotencyKeyOf(req),
          requestIdOf(req),
        ),
      );
    },
  );
  return router;
}
