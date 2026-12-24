import type { RequestHandler } from 'express';
import { AppError } from '../../shared/errors.ts';
import { rolesGrant, type Permission } from './permissions.ts';
import type { AccessClaims, TokenService } from './tokens.ts';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Express request augmentation
  namespace Express {
    interface Request {
      auth?: AccessClaims;
    }
  }
}

/** Identity comes only from a verified access token (AI rule R-40). */
export function authenticate(tokens: TokenService): RequestHandler {
  return async (req, _res, next) => {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    const claims = token ? await tokens.verifyAccessToken(token) : null;
    if (!claims) return next(new AppError('UNAUTHENTICATED', 'Please log in again'));
    req.auth = claims;
    next();
  };
}

/** Deny by default: every protected route names its permission. */
export function authorize(permission: Permission): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth) return next(new AppError('UNAUTHENTICATED', 'Please log in again'));
    if (!rolesGrant(req.auth.roles, permission))
      return next(new AppError('FORBIDDEN', 'Not allowed'));
    next();
  };
}

export function requireAuth(req: Express.Request): AccessClaims {
  if (!req.auth) throw new AppError('UNAUTHENTICATED', 'Please log in again');
  return req.auth;
}
