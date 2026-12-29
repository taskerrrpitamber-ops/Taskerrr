import { Router } from 'express';
import {
  chatMessageSchema,
  chatPhotoUploadSchema,
  hideChatMessageSchema,
} from '@taskerrr/validation';
import { idParam } from '../../shared/params.ts';
import { authenticate, authorize, requireAuth } from '../auth/middleware.ts';
import type { TokenService } from '../auth/tokens.ts';
import type { ChatService } from './chat.service.ts';

const requestIdOf = (req: { id?: unknown }) => (typeof req.id === 'string' ? req.id : undefined);

/** Mounted on /rides before the main ride routes (APP_PERMISSIONS.md §12.6). */
export function rideChatRoutes(chat: ChatService, tokens: TokenService): Router {
  const router = Router();
  const guard = [authenticate(tokens), authorize('ride:chat')];
  router.get('/:id/chat', ...guard, async (req, res) => {
    res.json(await chat.thread(requireAuth(req).userId, idParam(req.params.id)));
  });
  router.post('/:id/chat/photo-upload-url', ...guard, async (req, res) => {
    const input = chatPhotoUploadSchema.parse(req.body);
    res
      .status(201)
      .json(await chat.photoUploadUrl(requireAuth(req).userId, idParam(req.params.id), input));
  });
  router.post('/:id/chat/messages', ...guard, async (req, res) => {
    const input = chatMessageSchema.parse(req.body);
    res.status(201).json(await chat.send(requireAuth(req).userId, idParam(req.params.id), input));
  });
  return router;
}

/** Mounted on /admin: read any chat for disputes, remove abusive messages (both audited). */
export function adminChatRoutes(chat: ChatService, tokens: TokenService): Router {
  const router = Router();
  router.use(authenticate(tokens), authorize('chat:moderate'));
  router.get('/rides/:id/chat', async (req, res) => {
    res.json({
      items: await chat.adminThread(
        requireAuth(req).userId,
        idParam(req.params.id),
        requestIdOf(req),
      ),
    });
  });
  router.post('/chat-messages/:id/remove', async (req, res) => {
    const { reason } = hideChatMessageSchema.parse(req.body);
    await chat.remove(requireAuth(req).userId, idParam(req.params.id), reason, requestIdOf(req));
    res.status(204).end();
  });
  return router;
}
