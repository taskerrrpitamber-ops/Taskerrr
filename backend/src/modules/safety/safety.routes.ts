import { Router } from 'express';
import type { Redis } from 'ioredis';
import {
  emergencyContactSchema,
  raiseSosSchema,
  resolveSosSchema,
  sosQueueQuerySchema,
} from '@taskerrr/validation';
import { AppError } from '../../shared/errors.ts';
import { idParam } from '../../shared/params.ts';
import { consumeRateLimit } from '../../shared/rate-limit.ts';
import { authenticate, authorize, requireAuth } from '../auth/middleware.ts';
import type { TokenService } from '../auth/tokens.ts';
import type { SafetyService } from './safety.service.ts';

export function emergencyContactRoutes(safety: SafetyService, tokens: TokenService): Router {
  const router = Router();
  router.use(authenticate(tokens), authorize('emergency_contact:manage_own'));
  router.get('/', async (req, res) =>
    res.json({ items: await safety.listContacts(requireAuth(req).userId) }),
  );
  router.post('/', async (req, res) =>
    res
      .status(201)
      .json(
        await safety.addContact(requireAuth(req).userId, emergencyContactSchema.parse(req.body)),
      ),
  );
  router.delete('/:id', async (req, res) => {
    await safety.deleteContact(requireAuth(req).userId, idParam(req.params.id));
    res.status(204).end();
  });
  return router;
}

/** Mounted on /rides before the main ride routes. */
export function rideSafetyRoutes(safety: SafetyService, tokens: TokenService): Router {
  const router = Router();
  router.post('/:id/sos', authenticate(tokens), authorize('ride:sos'), async (req, res) => {
    const { alert, created } = await safety.raiseSos(
      requireAuth(req).userId,
      idParam(req.params.id),
      raiseSosSchema.parse(req.body ?? {}),
    );
    res.status(created ? 201 : 200).json(alert);
  });
  router.post('/:id/share', authenticate(tokens), authorize('ride:share'), async (req, res) => {
    res.status(201).json(await safety.shareLink(requireAuth(req).userId, idParam(req.params.id)));
  });
  return router;
}

/** Public, no login: the share-trip page polls this (at most every 5 s, loop rules B7). */
export function publicShareRoutes(safety: SafetyService, redis: Redis): Router {
  const router = Router();
  router.get('/:token', async (req, res) => {
    await consumeRateLimit(redis, `rate:share:${req.ip}`, 120, 60);
    const token = req.params.token;
    if (typeof token !== 'string' || token.length > 400)
      throw new AppError('NOT_FOUND', 'This trip link has ended');
    res.setHeader('Cache-Control', 'no-store');
    res.json(await safety.sharedTrip(token));
  });
  return router;
}

export function adminSosRoutes(safety: SafetyService, tokens: TokenService): Router {
  const router = Router();
  router.use(authenticate(tokens), authorize('sos:manage'));
  const requestIdOf = (req: { id?: unknown }) => (typeof req.id === 'string' ? req.id : undefined);
  router.get('/', async (req, res) =>
    res.json({ items: await safety.sosQueue(sosQueueQuerySchema.parse(req.query).status) }),
  );
  router.post('/:id/acknowledge', async (req, res) =>
    res.json(
      await safety.acknowledgeSos(
        requireAuth(req).userId,
        idParam(req.params.id),
        requestIdOf(req),
      ),
    ),
  );
  router.post('/:id/resolve', async (req, res) => {
    const { note } = resolveSosSchema.parse(req.body);
    res.json(
      await safety.resolveSos(
        requireAuth(req).userId,
        idParam(req.params.id),
        note,
        requestIdOf(req),
      ),
    );
  });
  return router;
}
