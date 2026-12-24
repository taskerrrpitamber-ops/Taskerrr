import express, { Router } from 'express';
import { MAX_UPLOAD_BYTES } from '@taskerrr/shared-types';
import { AppError } from '../../shared/errors.ts';
import type { LocalStorageProvider } from './storage.ts';

/** Stands in for S3's signed URLs during development. Mounted only with the local provider. */
export function devStorageRoutes(storage: LocalStorageProvider): Router {
  const router = Router();

  router.put(
    '/object',
    express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }),
    async (req, res) => {
      const claims = storage.verify(req.query.token);
      if (!claims || claims.op !== 'put' || !claims.ct) {
        throw new AppError('FORBIDDEN', 'This upload link is invalid or expired');
      }
      if (req.headers['content-type'] !== claims.ct) {
        throw new AppError('VALIDATION_FAILED', 'Content-Type does not match the upload link');
      }
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (body.length === 0 || body.length > (claims.max ?? MAX_UPLOAD_BYTES)) {
        throw new AppError('VALIDATION_FAILED', 'File is empty or larger than allowed');
      }
      await storage.write(claims.key, body, claims.ct);
      res.status(204).end();
    },
  );

  router.get('/object', async (req, res) => {
    const claims = storage.verify(req.query.token);
    if (!claims || claims.op !== 'get')
      throw new AppError('FORBIDDEN', 'This link is invalid or expired');
    const object = await storage.read(claims.key);
    if (!object) throw new AppError('NOT_FOUND', 'Not found');
    res.setHeader('Cache-Control', 'no-store');
    res.type(object.contentType).send(object.body);
  });

  return router;
}
