import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';
import { ROLES, type Role } from '@taskerrr/shared-types';
import { LIMITS } from '../../config/limits.ts';

const ISSUER = 'taskerrr';
const AUDIENCE = 'taskerrr-api';

export interface AccessClaims {
  userId: string;
  sessionId: string;
  roles: Role[];
}

export function createTokenService(jwtSecret: string) {
  const key = new TextEncoder().encode(jwtSecret);
  const otpKey = createHash('sha256').update(`otp:${jwtSecret}`).digest();
  const rideOtpKey = createHash('sha256').update(`ride-otp:${jwtSecret}`).digest();
  const shareKey = createHash('sha256').update(`share:${jwtSecret}`).digest();

  return {
    async signAccessToken(claims: AccessClaims): Promise<string> {
      return new SignJWT({ sid: claims.sessionId, roles: claims.roles })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(claims.userId)
        .setIssuer(ISSUER)
        .setAudience(AUDIENCE)
        .setIssuedAt()
        .setExpirationTime(`${LIMITS.auth.accessTokenTtlSec}s`)
        .sign(key);
    },

    /** Returns null for any invalid, expired or malformed token. */
    async verifyAccessToken(token: string): Promise<AccessClaims | null> {
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: ['HS256'],
          issuer: ISSUER,
          audience: AUDIENCE,
        });
        const roles = Array.isArray(payload.roles) ? payload.roles : [];
        if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') return null;
        if (!roles.every((r): r is Role => (ROLES as readonly unknown[]).includes(r))) return null;
        return { userId: payload.sub, sessionId: payload.sid, roles };
      } catch {
        return null;
      }
    },

    /** OTPs are stored only as a keyed hash (AI rule R-45). */
    hashOtp(phone: string, code: string): string {
      return createHmac('sha256', otpKey).update(`${phone}:${code}`).digest('hex');
    },

    /**
     * The ride OTP (plan Phase 5): derived, never stored in plain text (AI rule R-45). The customer can always
     * fetch it again; bumping `version` (admin regenerate) changes it.
     */
    rideOtp(rideId: string, version: number): string {
      const digest = createHmac('sha256', rideOtpKey).update(`${rideId}:${version}`).digest();
      return (digest.readUInt32BE(0) % 10 ** LIMITS.trip.rideOtpDigits)
        .toString()
        .padStart(LIMITS.trip.rideOtpDigits, '0');
    },

    /** Share-trip link token: ride id + expiry, HMAC-signed; compared as exact text (D-053). */
    signShareToken(rideId: string, expiresAtSec: number): string {
      const payload = Buffer.from(JSON.stringify({ r: rideId, e: expiresAtSec })).toString(
        'base64url',
      );
      return `${payload}.${createHmac('sha256', shareKey).update(payload).digest('base64url')}`;
    },

    verifyShareToken(token: string): string | null {
      const [payload, signature] = token.split('.');
      if (!payload || !signature) return null;
      const expected = Buffer.from(
        createHmac('sha256', shareKey).update(payload).digest('base64url'),
      );
      const actual = Buffer.from(signature);
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
      try {
        const { r, e } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
          r: unknown;
          e: unknown;
        };
        return typeof r === 'string' && typeof e === 'number' && e > Date.now() / 1000 ? r : null;
      } catch {
        return null;
      }
    },

    rideOtpMatches(rideId: string, version: number, code: string): boolean {
      const expected = Buffer.from(this.rideOtp(rideId, version));
      const actual = Buffer.from(code);
      return expected.length === actual.length && timingSafeEqual(expected, actual);
    },

    otpMatches(expectedHash: string, phone: string, code: string): boolean {
      const actual = Buffer.from(this.hashOtp(phone, code), 'hex');
      const expected = Buffer.from(expectedHash, 'hex');
      return actual.length === expected.length && timingSafeEqual(actual, expected);
    },
  };
}

export type TokenService = ReturnType<typeof createTokenService>;

export const generateOtp = () =>
  randomInt(0, 10 ** LIMITS.otp.length)
    .toString()
    .padStart(LIMITS.otp.length, '0');
export const generateRefreshToken = () => randomBytes(32).toString('base64url');
export const hashRefreshToken = (token: string) => createHash('sha256').update(token).digest('hex');
/** Redis keys never contain a raw phone number (R-43). */
export const phoneKey = (phone: string) =>
  createHash('sha256').update(phone).digest('hex').slice(0, 32);
