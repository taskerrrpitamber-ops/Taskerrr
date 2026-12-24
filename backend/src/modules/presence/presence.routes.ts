import { Router } from 'express';
import { goOnlineSchema, locationUpdateSchema } from '@taskerrr/validation';
import { authenticate, authorize, requireAuth } from '../auth/middleware.ts';
import type { TokenService } from '../auth/tokens.ts';
import type { PresenceService } from './presence.service.ts';

export function presenceRoutes(presence: PresenceService, tokens: TokenService): Router {
  const router = Router();
  router.use(authenticate(tokens), authorize('presence:manage_own'));
  router.get('/presence', async (req, res) =>
    res.json(await presence.state(requireAuth(req).userId)),
  );
  router.post('/online', async (req, res) =>
    res.json(await presence.goOnline(requireAuth(req).userId, goOnlineSchema.parse(req.body))),
  );
  router.post('/offline', async (req, res) =>
    res.json(await presence.goOffline(requireAuth(req).userId)),
  );
  router.post('/location', async (req, res) =>
    res.json(
      await presence.updateLocation(requireAuth(req).userId, locationUpdateSchema.parse(req.body)),
    ),
  );
  return router;
}
