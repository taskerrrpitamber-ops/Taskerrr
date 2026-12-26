import { Router, type Request } from 'express';
import { idempotencyKeySchema, payRideSchema, verifyPaymentSchema } from '@taskerrr/validation';
import { AppError } from '../../shared/errors.ts';
import { idParam } from '../../shared/params.ts';
import { authenticate, authorize, requireAuth } from '../auth/middleware.ts';
import type { TokenService } from '../auth/tokens.ts';
import { FakeGateway, type PaymentGateway } from './gateway.ts';
import type { PaymentsService } from './payments.service.ts';

export type RequestWithRawBody = Request & { rawBody?: Buffer };

function idempotencyKeyOf(req: Request): string {
  const parsed = idempotencyKeySchema.safeParse(req.headers['idempotency-key']);
  if (!parsed.success)
    throw new AppError('VALIDATION_FAILED', 'Send an Idempotency-Key header (16–128 characters)');
  return parsed.data;
}

/** Mounted on /rides before the main ride routes. */
export function ridePaymentRoutes(payments: PaymentsService, tokens: TokenService): Router {
  const router = Router();
  router.get('/:id/payment', authenticate(tokens), authorize('ride:read_own'), async (req, res) => {
    res.json(await payments.ridePayment(requireAuth(req).userId, idParam(req.params.id)));
  });
  router.post('/:id/pay', authenticate(tokens), authorize('ride:pay'), async (req, res) => {
    const { method } = payRideSchema.parse(req.body);
    res
      .status(201)
      .json(
        await payments.payRide(
          requireAuth(req).userId,
          idParam(req.params.id),
          method,
          idempotencyKeyOf(req),
        ),
      );
  });
  router.post(
    '/:id/cash-collected',
    authenticate(tokens),
    authorize('trip:drive'),
    async (req, res) => {
      res.json(await payments.confirmCash(requireAuth(req).userId, idParam(req.params.id)));
    },
  );
  return router;
}

export function paymentRoutes(
  payments: PaymentsService,
  gateway: PaymentGateway,
  tokens: TokenService,
): Router {
  const router = Router();

  // Public: the gateway calls this. Signature over the raw body is checked before anything else (AI rule R-46).
  router.post('/webhooks/:gateway', async (req: RequestWithRawBody, res) => {
    if (req.params.gateway !== gateway.name || !req.rawBody)
      throw new AppError('NOT_FOUND', 'Not found');
    const ok = await payments.handleWebhook(req.rawBody, req.headers);
    if (!ok) throw new AppError('VALIDATION_FAILED', 'Invalid signature');
    res.status(200).json({ received: true });
  });

  router.post('/:id/verify', authenticate(tokens), authorize('ride:pay'), async (req, res) => {
    const { gatewayPaymentId, signature } = verifyPaymentSchema.parse(req.body);
    res.json(
      await payments.verifyCheckout(
        requireAuth(req).userId,
        idParam(req.params.id),
        gatewayPaymentId,
        signature,
      ),
    );
  });
  return router;
}

export function earningsRoutes(payments: PaymentsService, tokens: TokenService): Router {
  const router = Router();
  router.get('/', authenticate(tokens), authorize('earnings:read_own'), async (req, res) => {
    res.json(await payments.driverEarnings(requireAuth(req).userId));
  });
  return router;
}

/**
 * Development and tests only (mounted only with the fake gateway, which env refuses in production, AI rule R-49).
 * Plays the gateway: the customer's own pending payment is settled through the real signed-webhook path.
 */
export function devPaymentRoutes(
  payments: PaymentsService,
  gateway: FakeGateway,
  tokens: TokenService,
): Router {
  const router = Router();
  router.post(
    '/:orderId/:outcome',
    authenticate(tokens),
    authorize('ride:pay'),
    async (req, res) => {
      const outcome =
        req.params.outcome === 'fail' ? 'FAILED' : req.params.outcome === 'succeed' ? 'PAID' : null;
      const orderId = req.params.orderId;
      if (!outcome || typeof orderId !== 'string' || !orderId.startsWith('order_fake_'))
        throw new AppError('NOT_FOUND', 'Not found');
      const webhook = await gateway.simulate(orderId, outcome).catch(() => {
        throw new AppError('NOT_FOUND', 'Not found');
      });
      await payments.handleWebhook(Buffer.from(webhook.body), {
        'x-fake-signature': webhook.signature,
      });
      res.json({ simulated: outcome });
    },
  );
  return router;
}
