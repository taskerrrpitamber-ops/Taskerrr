import { Router } from 'express';
import type { Pool } from 'pg';
import {
  deviceRegisterSchema,
  deviceRemoveSchema,
  profileUpdateSchema,
  savedLocationInputSchema,
  savedLocationUpdateSchema,
} from '@taskerrr/validation';
import { LIMITS } from '../../config/limits.ts';
import { dbOf } from '../../db/client.ts';
import { AppError } from '../../shared/errors.ts';
import { idParam } from '../../shared/params.ts';
import { isUniqueViolation } from '../../shared/pg-errors.ts';
import { withTransaction } from '../../shared/transaction.ts';
import { buildAuthUser, type AuthService } from '../auth/auth.service.ts';
import { authenticate, authorize, requireAuth } from '../auth/middleware.ts';
import type { TokenService } from '../auth/tokens.ts';
import * as repo from './users.repository.ts';

/** Everything under /me is the caller's own data, so ownership is built into every query. */
export function meRoutes(pool: Pool, auth: AuthService, tokens: TokenService): Router {
  const router = Router();
  const db = dbOf(pool);
  router.use(authenticate(tokens));

  router.get('/', authorize('profile:read_own'), async (req, res) => {
    res.json(await buildAuthUser(db, requireAuth(req).userId));
  });

  router.patch('/', authorize('profile:update_own'), async (req, res) => {
    const { userId } = requireAuth(req);
    const patch = profileUpdateSchema.parse(req.body);
    try {
      if (!(await repo.updateProfile(db, userId, patch)))
        throw new AppError('NOT_FOUND', 'Account not found');
    } catch (error) {
      if (isUniqueViolation(error))
        throw new AppError('CONFLICT', 'This email is already used by another account');
      throw error;
    }
    res.json(await buildAuthUser(db, userId));
  });

  router.delete('/', authorize('account:delete_own'), async (req, res) => {
    await auth.deleteAccount(requireAuth(req).userId);
    res.status(204).end();
  });

  // ---- saved places ----
  router.get('/saved-locations', authorize('saved_location:manage_own'), async (req, res) => {
    res.json({ items: await repo.listSavedLocations(db, requireAuth(req).userId) });
  });

  router.post('/saved-locations', authorize('saved_location:manage_own'), async (req, res) => {
    const { userId } = requireAuth(req);
    const input = savedLocationInputSchema.parse(req.body);
    // Lock the user row first (lock order B1) so two parallel adds can't pass the limit together.
    const created = await withTransaction(pool, async (client) => {
      const tx = dbOf(client);
      if (!(await repo.lockActiveUser(tx, userId)))
        throw new AppError('NOT_FOUND', 'Account not found');
      if ((await repo.countSavedLocations(tx, userId)) >= LIMITS.account.maxSavedLocations) {
        throw new AppError(
          'LIMIT_REACHED',
          `You can save up to ${LIMITS.account.maxSavedLocations} places`,
        );
      }
      return repo.insertSavedLocation(tx, userId, input);
    });
    res.status(201).json(created);
  });

  router.patch('/saved-locations/:id', authorize('saved_location:manage_own'), async (req, res) => {
    const updated = await repo.updateSavedLocation(
      db,
      requireAuth(req).userId,
      idParam(req.params.id),
      savedLocationUpdateSchema.parse(req.body),
    );
    if (!updated) throw new AppError('NOT_FOUND', 'Not found');
    res.json(updated);
  });

  router.delete(
    '/saved-locations/:id',
    authorize('saved_location:manage_own'),
    async (req, res) => {
      if (!(await repo.deleteSavedLocation(db, requireAuth(req).userId, idParam(req.params.id)))) {
        throw new AppError('NOT_FOUND', 'Not found');
      }
      res.status(204).end();
    },
  );

  // ---- push devices ----
  router.put('/devices', authorize('device:manage_own'), async (req, res) => {
    await repo.upsertDevice(db, requireAuth(req).userId, deviceRegisterSchema.parse(req.body));
    res.status(204).end();
  });

  router.delete('/devices', authorize('device:manage_own'), async (req, res) => {
    await repo.removeDevice(
      db,
      requireAuth(req).userId,
      deviceRemoveSchema.parse(req.body).fcmToken,
    );
    res.status(204).end();
  });

  return router;
}

/** Admin: read any user (APP_PERMISSIONS.md §3). */
export function adminUserRoutes(pool: Pool, tokens: TokenService): Router {
  const router = Router();
  router.use(authenticate(tokens), authorize('user:read_any'));
  router.get('/:id', async (req, res) => {
    res.json(
      await buildAuthUser(dbOf(pool), idParam(req.params.id)).catch(() => {
        throw new AppError('NOT_FOUND', 'Not found');
      }),
    );
  });
  return router;
}
