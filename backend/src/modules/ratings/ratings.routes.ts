import { Router } from 'express';
import { adminRatingsQuerySchema, hideRatingSchema, rateRideSchema } from '@taskerrr/validation';
import { idParam } from '../../shared/params.ts';
import { authenticate, authorize, requireAuth } from '../auth/middleware.ts';
import type { TokenService } from '../auth/tokens.ts';
import type { RatingsService } from './ratings.service.ts';

const requestIdOf = (req: { id?: unknown }) => (typeof req.id === 'string' ? req.id : undefined);

/** Mounted on /rides before the main ride routes. */
export function rideRatingRoutes(ratings: RatingsService, tokens: TokenService): Router {
  const router = Router();
  router.post('/:id/rating', authenticate(tokens), authorize('ride:rate'), async (req, res) => {
    const input = rateRideSchema.parse(req.body);
    res
      .status(201)
      .json(await ratings.rate(requireAuth(req).userId, idParam(req.params.id), input));
  });
  router.get('/:id/rating', authenticate(tokens), authorize('ride:rate'), async (req, res) => {
    res.json(await ratings.mine(requireAuth(req).userId, idParam(req.params.id)));
  });
  return router;
}

/** Mounted on /admin/ratings (APP_PERMISSIONS.md §5: view all; hide abusive comments, audited). */
export function adminRatingRoutes(ratings: RatingsService, tokens: TokenService): Router {
  const router = Router();
  router.use(authenticate(tokens), authorize('rating:moderate'));
  router.get('/', async (req, res) => {
    res.json({ items: await ratings.list(adminRatingsQuerySchema.parse(req.query)) });
  });
  router.post('/:id/hide', async (req, res) => {
    const { reason } = hideRatingSchema.parse(req.body);
    await ratings.hide(requireAuth(req).userId, idParam(req.params.id), reason, requestIdOf(req));
    res.status(204).end();
  });
  return router;
}
