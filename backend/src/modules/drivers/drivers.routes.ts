import { Router } from 'express';
import {
  completeUploadSchema,
  driverApplySchema,
  reviewSchema,
  uploadUrlRequestSchema,
  vehicleInputSchema,
  vehicleUpdateSchema,
  verificationQueueQuerySchema,
} from '@taskerrr/validation';
import { idParam } from '../../shared/params.ts';
import { authenticate, authorize, requireAuth } from '../auth/middleware.ts';
import type { TokenService } from '../auth/tokens.ts';
import type { DriversService } from './drivers.service.ts';

/** Driver side (APP_PERMISSIONS.md §4). Ownership is enforced in the service: everything is "own". */
export function driverRoutes(drivers: DriversService, tokens: TokenService): Router {
  const router = Router();
  router.use(authenticate(tokens));

  // Any logged-in user may apply. The DRIVER role shows up in the token after the next refresh.
  router.post('/apply', authorize('driver:apply'), async (req, res) => {
    const { licenceNumber } = driverApplySchema.parse(req.body);
    res.status(201).json(await drivers.apply(requireAuth(req).userId, licenceNumber));
  });

  router.get('/me', authorize('driver_profile:manage_own'), async (req, res) => {
    res.json(await drivers.profileForUser(requireAuth(req).userId));
  });

  router.post('/me/vehicles', authorize('driver_profile:manage_own'), async (req, res) => {
    res
      .status(201)
      .json(await drivers.addVehicle(requireAuth(req).userId, vehicleInputSchema.parse(req.body)));
  });

  router.patch('/me/vehicles/:id', authorize('driver_profile:manage_own'), async (req, res) => {
    res.json(
      await drivers.updateVehicle(
        requireAuth(req).userId,
        idParam(req.params.id),
        vehicleUpdateSchema.parse(req.body),
      ),
    );
  });

  router.post(
    '/me/documents/upload-url',
    authorize('driver_profile:manage_own'),
    async (req, res) => {
      res
        .status(201)
        .json(
          await drivers.createUploadUrl(
            requireAuth(req).userId,
            uploadUrlRequestSchema.parse(req.body),
          ),
        );
    },
  );

  router.post(
    '/me/documents/:id/complete',
    authorize('driver_profile:manage_own'),
    async (req, res) => {
      const { expiryDate } = completeUploadSchema.parse(req.body ?? {});
      res.json(
        await drivers.completeUpload(requireAuth(req).userId, idParam(req.params.id), expiryDate),
      );
    },
  );

  router.get(
    '/me/documents/:id/view-url',
    authorize('driver_profile:manage_own'),
    async (req, res) => {
      res.json(await drivers.ownViewUrl(requireAuth(req).userId, idParam(req.params.id)));
    },
  );

  return router;
}

export function vehicleTypeRoutes(drivers: DriversService, tokens: TokenService): Router {
  const router = Router();
  router.get('/', authenticate(tokens), authorize('vehicle_type:read'), async (_req, res) => {
    res.json({ items: await drivers.listVehicleTypes() });
  });
  return router;
}

/** Admin verification (APP_PERMISSIONS.md §4). Every write is audited inside the service. */
export function adminVerificationRoutes(drivers: DriversService, tokens: TokenService): Router {
  const router = Router();
  router.use(authenticate(tokens));
  const ctx = (req: Parameters<typeof requireAuth>[0] & { id?: unknown }) => ({
    adminId: requireAuth(req).userId,
    requestId: typeof req.id === 'string' ? req.id : undefined,
  });

  router.get('/drivers', authorize('driver_verification:review'), async (req, res) => {
    const q = verificationQueueQuerySchema.parse(req.query);
    res.json(await drivers.verificationQueue(q.status, q.limit, q.cursor));
  });

  router.get('/drivers/:id', authorize('driver_verification:review'), async (req, res) => {
    res.json(await drivers.driverDetail(idParam(req.params.id)));
  });

  router.post('/drivers/:id/review', authorize('driver_verification:review'), async (req, res) => {
    const { decision, reason } = reviewSchema.parse(req.body);
    res.json(await drivers.reviewDriver(ctx(req), idParam(req.params.id), decision, reason));
  });

  router.post('/vehicles/:id/review', authorize('driver_verification:review'), async (req, res) => {
    const { decision, reason } = reviewSchema.parse(req.body);
    res.json(await drivers.reviewVehicle(ctx(req), idParam(req.params.id), decision, reason));
  });

  router.post(
    '/documents/:id/review',
    authorize('driver_verification:review'),
    async (req, res) => {
      const { decision, reason } = reviewSchema.parse(req.body);
      res.json(await drivers.reviewDocument(ctx(req), idParam(req.params.id), decision, reason));
    },
  );

  router.get('/documents/:id/view-url', authorize('driver_document:view_any'), async (req, res) => {
    res.json(await drivers.adminViewUrl(ctx(req), idParam(req.params.id)));
  });

  return router;
}
