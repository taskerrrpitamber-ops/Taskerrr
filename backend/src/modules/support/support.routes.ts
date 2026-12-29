import { Router } from 'express';
import {
  adminTicketsQuerySchema,
  assignTicketSchema,
  createTicketSchema,
  historyQuerySchema,
  ticketMessageSchema,
  ticketStatusSchema,
} from '@taskerrr/validation';
import { idParam } from '../../shared/params.ts';
import { authenticate, authorize, requireAuth } from '../auth/middleware.ts';
import type { TokenService } from '../auth/tokens.ts';
import type { SupportService } from './support.service.ts';

const requestIdOf = (req: { id?: unknown }) => (typeof req.id === 'string' ? req.id : undefined);

/** Mounted on /support/tickets (APP_PERMISSIONS.md §8: create, view and reply to own; blocked users too). */
export function supportRoutes(support: SupportService, tokens: TokenService): Router {
  const router = Router();
  router.use(authenticate(tokens), authorize('support:manage_own'));
  router.post('/', async (req, res) => {
    const input = createTicketSchema.parse(req.body);
    res.status(201).json(await support.create(requireAuth(req).userId, input));
  });
  router.get('/', async (req, res) => {
    res.json(await support.listMine(requireAuth(req).userId, historyQuerySchema.parse(req.query)));
  });
  router.get('/:id', async (req, res) => {
    res.json(await support.getMine(requireAuth(req).userId, idParam(req.params.id)));
  });
  router.post('/:id/messages', async (req, res) => {
    const { body } = ticketMessageSchema.parse(req.body);
    res
      .status(201)
      .json(await support.replyAsUser(requireAuth(req).userId, idParam(req.params.id), body));
  });
  return router;
}

/** Mounted on /admin/support/tickets (APP_PERMISSIONS.md §8: view all, assign, reply, change status). */
export function adminSupportRoutes(support: SupportService, tokens: TokenService): Router {
  const router = Router();
  router.use(authenticate(tokens), authorize('support:manage_any'));
  router.get('/', async (req, res) => {
    res.json(await support.list(requireAuth(req).userId, adminTicketsQuerySchema.parse(req.query)));
  });
  router.get('/:id', async (req, res) => {
    res.json(await support.get(idParam(req.params.id)));
  });
  router.post('/:id/messages', async (req, res) => {
    const { body } = ticketMessageSchema.parse(req.body);
    res
      .status(201)
      .json(
        await support.replyAsSupport(
          requireAuth(req).userId,
          idParam(req.params.id),
          body,
          requestIdOf(req),
        ),
      );
  });
  router.post('/:id/status', async (req, res) => {
    const { status } = ticketStatusSchema.parse(req.body);
    res.json(
      await support.setStatus(
        requireAuth(req).userId,
        idParam(req.params.id),
        status,
        requestIdOf(req),
      ),
    );
  });
  router.post('/:id/assign', async (req, res) => {
    const { adminId } = assignTicketSchema.parse(req.body);
    res.json(
      await support.assign(
        requireAuth(req).userId,
        idParam(req.params.id),
        adminId,
        requestIdOf(req),
      ),
    );
  });
  return router;
}
