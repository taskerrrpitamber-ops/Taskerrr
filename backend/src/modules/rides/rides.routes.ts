import { Router, type Request } from 'express';
import {
  bookRideSchema,
  cancelRideSchema,
  driverCancelSchema,
  historyQuerySchema,
  idempotencyKeySchema,
  verifyRideOtpSchema,
} from '@taskerrr/validation';
import { AppError } from '../../shared/errors.ts';
import { idParam } from '../../shared/params.ts';
import { authenticate, authorize, requireAuth } from '../auth/middleware.ts';
import type { TokenService } from '../auth/tokens.ts';
import type { DispatchService } from '../dispatch/dispatch.service.ts';
import type { HistoryService } from './history.service.ts';
import type { RidesService } from './rides.service.ts';
import type { TripService } from './trip.service.ts';

function idempotencyKeyOf(req: Request): string {
  const parsed = idempotencyKeySchema.safeParse(req.headers['idempotency-key']);
  if (!parsed.success)
    throw new AppError('VALIDATION_FAILED', 'Send an Idempotency-Key header (16–128 characters)');
  return parsed.data;
}

export function rideRoutes(rides: RidesService, trip: TripService, tokens: TokenService): Router {
  const router = Router();
  router.use(authenticate(tokens));

  // 201 for a new ride, 200 when the same Idempotency-Key is replayed (loop rules B5).
  router.post('/', authorize('ride:book'), async (req, res) => {
    const { ride, created } = await rides.book(
      requireAuth(req).userId,
      idempotencyKeyOf(req),
      bookRideSchema.parse(req.body),
    );
    res.status(created ? 201 : 200).json(ride);
  });

  // REST resync after reconnect (AI rule R-53).
  router.get('/active', authorize('ride:read_own'), async (req, res) => {
    res.json({ ride: await rides.activeRide(requireAuth(req).userId) });
  });

  // Upcoming bookings (Phase 8). Before '/:id' so "scheduled" isn't read as a ride id.
  router.get('/scheduled', authorize('ride:read_own'), async (req, res) => {
    res.json({ items: await rides.scheduledRides(requireAuth(req).userId) });
  });

  router.get('/:id', authorize('ride:read_own'), async (req, res) => {
    const auth = requireAuth(req);
    res.json(await rides.getRideFor(auth.userId, auth.roles, idParam(req.params.id)));
  });

  router.post('/:id/cancel', authorize('ride:cancel_own'), async (req, res) => {
    const { reason } = cancelRideSchema.parse(req.body);
    res.json(await rides.cancelByCustomer(requireAuth(req).userId, idParam(req.params.id), reason));
  });

  // ---- Phase 5: the trip (APP_PERMISSIONS.md §5) ----
  router.get('/:id/otp', authorize('ride:read_otp'), async (req, res) => {
    res.json(await trip.customerOtp(requireAuth(req).userId, idParam(req.params.id)));
  });
  router.post('/:id/start-pickup', authorize('trip:drive'), async (req, res) => {
    res.json(await trip.startPickup(requireAuth(req).userId, idParam(req.params.id)));
  });
  router.post('/:id/arrived', authorize('trip:drive'), async (req, res) => {
    res.json(await trip.arrived(requireAuth(req).userId, idParam(req.params.id)));
  });
  router.post('/:id/verify-otp', authorize('trip:drive'), async (req, res) => {
    const { otp } = verifyRideOtpSchema.parse(req.body);
    res.json(await trip.verifyOtp(requireAuth(req).userId, idParam(req.params.id), otp));
  });
  router.post('/:id/complete', authorize('trip:drive'), async (req, res) => {
    res.json(await trip.complete(requireAuth(req).userId, idParam(req.params.id)));
  });
  router.post('/:id/driver-cancel', authorize('trip:drive'), async (req, res) => {
    res.json(
      await trip.driverCancel(
        requireAuth(req).userId,
        idParam(req.params.id),
        driverCancelSchema.parse(req.body),
      ),
    );
  });

  return router;
}

export function driverOfferRoutes(dispatch: DispatchService, tokens: TokenService): Router {
  const router = Router();
  router.use(authenticate(tokens), authorize('offer:respond'));

  router.get('/', async (req, res) => {
    res.json({ items: await dispatch.pendingOffers(requireAuth(req).userId) });
  });

  // The driver's current ride (REST resync, AI rule R-53). Lives here: same permission as answering offers.
  router.get('/active-ride', async (req, res) => {
    res.json({ ride: await dispatch.activeRide(requireAuth(req).userId) });
  });

  router.post('/:id/accept', async (req, res) => {
    res.json(await dispatch.acceptOffer(requireAuth(req).userId, idParam(req.params.id)));
  });

  router.post('/:id/decline', async (req, res) => {
    await dispatch.declineOffer(requireAuth(req).userId, idParam(req.params.id));
    res.status(204).end();
  });

  return router;
}

/** Mounted on /rides before the main ride routes: GET /rides is the customer's own history. */
export function rideHistoryRoutes(history: HistoryService, tokens: TokenService): Router {
  const router = Router();
  router.get('/', authenticate(tokens), authorize('ride:read_own'), async (req, res) => {
    res.json(
      await history.customerHistory(requireAuth(req).userId, historyQuerySchema.parse(req.query)),
    );
  });
  return router;
}

/** Mounted on /drivers/me/trips: the trips this driver drove. */
export function driverTripRoutes(history: HistoryService, tokens: TokenService): Router {
  const router = Router();
  router.get('/', authenticate(tokens), authorize('trip:drive'), async (req, res) => {
    res.json(
      await history.driverTrips(requireAuth(req).userId, historyQuerySchema.parse(req.query)),
    );
  });
  return router;
}
