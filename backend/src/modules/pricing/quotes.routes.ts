import { Router } from 'express';
import type { Quote } from '@taskerrr/shared-types';
import { quoteRequestSchema } from '@taskerrr/validation';
import { idParam } from '../../shared/params.ts';
import { authenticate, authorize, requireAuth } from '../auth/middleware.ts';
import type { TokenService } from '../auth/tokens.ts';
import type { QuotesService, StoredQuote } from './quotes.service.ts';

/** Strip server-only fields before answering. */
function publicQuote(stored: StoredQuote): Quote {
  const {
    quoteId,
    expiresInSeconds,
    serviceType,
    distanceMeters,
    durationSeconds,
    options,
    coupon,
    stopCount,
    freeWaitingMinutesPerStop,
  } = stored;
  return {
    quoteId,
    expiresInSeconds,
    serviceType,
    distanceMeters,
    durationSeconds,
    options,
    coupon,
    stopCount,
    freeWaitingMinutesPerStop,
  };
}

export function quoteRoutes(quotes: QuotesService, tokens: TokenService): Router {
  const router = Router();
  router.use(authenticate(tokens));

  router.post('/', authorize('quote:create'), async (req, res) => {
    res
      .status(201)
      .json(await quotes.createQuote(requireAuth(req).userId, quoteRequestSchema.parse(req.body)));
  });

  router.get('/:id', authorize('quote:create'), async (req, res) => {
    res.json(
      publicQuote(await quotes.getStoredQuote(requireAuth(req).userId, idParam(req.params.id))),
    );
  });

  return router;
}
