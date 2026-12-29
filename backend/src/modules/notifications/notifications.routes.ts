import { Router } from 'express';
import { markNotificationsReadSchema, notificationsQuerySchema } from '@taskerrr/validation';
import { authenticate, authorize, requireAuth } from '../auth/middleware.ts';
import type { TokenService } from '../auth/tokens.ts';
import type { NotificationsService } from './notifications.service.ts';

/** Mounted on /me/notifications (APP_PERMISSIONS.md §10: own notifications only, read and mark as read). */
export function notificationRoutes(
  notifications: NotificationsService,
  tokens: TokenService,
): Router {
  const router = Router();
  router.use(authenticate(tokens), authorize('notification:read_own'));
  router.get('/', async (req, res) => {
    res.json(
      await notifications.list(requireAuth(req).userId, notificationsQuerySchema.parse(req.query)),
    );
  });
  router.post('/read', async (req, res) => {
    const input = markNotificationsReadSchema.parse(req.body);
    res.json(await notifications.markRead(requireAuth(req).userId, input));
  });
  return router;
}
