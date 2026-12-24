import { Router, type Request } from 'express';
import { otpRequestSchema, otpVerifySchema, refreshSchema } from '@taskerrr/validation';
import { authenticate, requireAuth } from './middleware.ts';
import type { AuthService } from './auth.service.ts';
import type { TokenService } from './tokens.ts';

const DEVICE_ID = /^[A-Za-z0-9_-]{8,100}$/;

function deviceIdOf(req: Request): string | undefined {
  const value = req.headers['x-device-id'];
  return typeof value === 'string' && DEVICE_ID.test(value) ? value : undefined;
}

export function authRoutes(auth: AuthService, tokens: TokenService): Router {
  const router = Router();

  // Public: request a login code.
  router.post('/otp/request', async (req, res) => {
    const { phone } = otpRequestSchema.parse(req.body);
    const source = deviceIdOf(req) ? `device:${deviceIdOf(req)}` : `ip:${req.ip}`;
    res.json(await auth.requestOtp(phone, source));
  });

  // Public: exchange the code for tokens.
  router.post('/otp/verify', async (req, res) => {
    const body = otpVerifySchema.parse(req.body);
    res.json(
      await auth.verifyOtp(body.phone, body.code, {
        deviceId: body.deviceId ?? deviceIdOf(req),
        userAgent: req.headers['user-agent'],
      }),
    );
  });

  // Public: rotate the refresh token.
  router.post('/refresh', async (req, res) => {
    const { refreshToken } = refreshSchema.parse(req.body);
    res.json(await auth.refresh(refreshToken));
  });

  // Any logged-in user: end this session.
  router.post('/logout', authenticate(tokens), async (req, res) => {
    const { userId, sessionId } = requireAuth(req);
    await auth.logout(userId, sessionId);
    res.status(204).end();
  });

  return router;
}
