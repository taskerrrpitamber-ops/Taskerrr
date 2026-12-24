import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import type { AuthUser, Gender, LoginResponse, OtpRequestResponse } from '@taskerrr/shared-types';
import { LIMITS } from '../../config/limits.ts';
import { dbOf, type Db } from '../../db/client.ts';
import { AppError } from '../../shared/errors.ts';
import { consumeRateLimit } from '../../shared/rate-limit.ts';
import { withTransaction } from '../../shared/transaction.ts';
import * as usersRepo from '../users/users.repository.ts';
import { grantRole, rolesOf } from './roles.repository.ts';
import * as sessions from './sessions.repository.ts';
import type { SmsProvider } from './sms.ts';
import {
  generateOtp,
  generateRefreshToken,
  hashRefreshToken,
  phoneKey,
  type TokenService,
} from './tokens.ts';

export interface AuthDeps {
  pool: Pool;
  redis: Redis;
  tokens: TokenService;
  sms: SmsProvider;
}

export interface ClientMeta {
  deviceId?: string | undefined;
  userAgent?: string | undefined;
}

const otpKey = (phone: string) => `otp:login:${phoneKey(phone)}`;
const otpLockKey = (phone: string) => `otp:lock:${phoneKey(phone)}`;

export async function buildAuthUser(db: Db, userId: string): Promise<AuthUser> {
  const user = await usersRepo.findActiveUser(db, userId);
  if (!user || user.phone === null) throw new AppError('SESSION_INVALID', 'Please log in again');
  return {
    id: user.id,
    phone: user.phone,
    fullName: user.fullName,
    email: user.email,
    gender: user.gender as Gender | null,
    roles: await rolesOf(db, userId),
    isBlocked: user.isBlocked,
    profileIncomplete: user.fullName === null,
  };
}

export function createAuthService({ pool, redis, tokens, sms }: AuthDeps) {
  async function issueTokens(userId: string, sessionId: string, refreshToken: string) {
    const roles = await rolesOf(dbOf(pool), userId);
    return {
      accessToken: await tokens.signAccessToken({ userId, sessionId, roles }),
      accessTokenExpiresInSeconds: LIMITS.auth.accessTokenTtlSec,
      refreshToken,
      refreshTokenExpiresInSeconds: LIMITS.auth.refreshTokenTtlSec,
    };
  }

  return {
    async requestOtp(phone: string, deviceOrIp: string): Promise<OtpRequestResponse> {
      if (await redis.exists(otpLockKey(phone))) {
        throw new AppError('OTP_LOCKED', 'Too many wrong codes. Try again in 15 minutes.');
      }
      const { sendPerPhone, sendPerDeviceOrIp } = LIMITS.otp;
      await consumeRateLimit(
        redis,
        `rate:otp:phone:${phoneKey(phone)}`,
        sendPerPhone.limit,
        sendPerPhone.windowSec,
      );
      await consumeRateLimit(
        redis,
        `rate:otp:src:${deviceOrIp}`,
        sendPerDeviceOrIp.limit,
        sendPerDeviceOrIp.windowSec,
      );

      const code = generateOtp();
      await redis
        .multi()
        .hset(otpKey(phone), { hash: tokens.hashOtp(phone, code), attempts: 0 })
        .expire(otpKey(phone), LIMITS.otp.ttlSec)
        .exec();
      try {
        await sms.sendLoginOtp(phone, code);
      } catch {
        await redis.del(otpKey(phone));
        throw new AppError('SERVICE_UNAVAILABLE', 'Could not send the code, please try again');
      }
      return { expiresInSeconds: LIMITS.otp.ttlSec };
    },

    async verifyOtp(phone: string, code: string, meta: ClientMeta): Promise<LoginResponse> {
      if (await redis.exists(otpLockKey(phone))) {
        throw new AppError('OTP_LOCKED', 'Too many wrong codes. Try again in 15 minutes.');
      }
      const stored = await redis.hget(otpKey(phone), 'hash');
      if (!stored) throw new AppError('OTP_INVALID', 'The code has expired. Request a new one.');

      if (!tokens.otpMatches(stored, phone, code)) {
        const attempts = await redis.hincrby(otpKey(phone), 'attempts', 1);
        if (attempts >= LIMITS.otp.maxVerifyAttempts) {
          await redis
            .multi()
            .del(otpKey(phone))
            .set(otpLockKey(phone), '1', 'EX', LIMITS.otp.lockSec)
            .exec();
          throw new AppError('OTP_LOCKED', 'Too many wrong codes. Try again in 15 minutes.');
        }
        throw new AppError('OTP_INVALID', 'Wrong code', {
          attemptsLeft: LIMITS.otp.maxVerifyAttempts - attempts,
        });
      }
      // Single use: only the request that actually deletes the key may log in.
      if ((await redis.del(otpKey(phone))) !== 1) {
        throw new AppError('OTP_INVALID', 'The code has already been used. Request a new one.');
      }

      const refreshToken = generateRefreshToken();
      const { userId, sessionId, created } = await withTransaction(pool, async (client) => {
        const db = dbOf(client);
        const { user, created } = await usersRepo.upsertVerifiedUserByPhone(db, phone);
        await grantRole(db, user.id, 'CUSTOMER');
        const sessionId = await sessions.insertSession(db, {
          userId: user.id,
          familyId: randomUUID(),
          refreshTokenHash: hashRefreshToken(refreshToken),
          deviceId: meta.deviceId,
          userAgent: meta.userAgent,
        });
        return { userId: user.id, sessionId, created };
      });

      return {
        ...(await issueTokens(userId, sessionId, refreshToken)),
        user: await buildAuthUser(dbOf(pool), userId),
        isNewUser: created,
      };
    },

    async refresh(refreshToken: string) {
      const newToken = generateRefreshToken();
      const outcome = await withTransaction(pool, async (client) => {
        const db = dbOf(client);
        const session = await sessions.lockSessionByTokenHash(db, hashRefreshToken(refreshToken));
        if (!session || session.expired) return { kind: 'invalid' as const };
        if (session.revokedAt) {
          const isClientRetry =
            session.replacedBy !== null &&
            session.revokedSecondsAgo !== null &&
            session.revokedSecondsAgo <= LIMITS.auth.refreshReuseGraceSec;
          if (isClientRetry) return { kind: 'retry' as const };
          // A rotated token came back later: treat as stolen and end every session in the family.
          await sessions.revokeFamily(db, session.familyId);
          return { kind: 'reused' as const };
        }
        if (!(await usersRepo.findActiveUser(db, session.userId)))
          return { kind: 'invalid' as const };
        const newId = await sessions.insertSession(db, {
          userId: session.userId,
          familyId: session.familyId,
          refreshTokenHash: hashRefreshToken(newToken),
          deviceId: session.deviceId ?? undefined,
          userAgent: session.userAgent ?? undefined,
        });
        await sessions.markRotated(db, session.id, newId);
        return { kind: 'rotated' as const, userId: session.userId, sessionId: newId };
      });

      if (outcome.kind === 'retry') {
        throw new AppError('CONFLICT', 'This refresh token was just used. Use the newest tokens.');
      }
      if (outcome.kind !== 'rotated') throw new AppError('SESSION_INVALID', 'Please log in again');
      return issueTokens(outcome.userId, outcome.sessionId, newToken);
    },

    async logout(userId: string, sessionId: string): Promise<void> {
      await sessions.revokeSession(dbOf(pool), sessionId, userId);
    },

    /** Plan §4.2 #14. Later phases add checks (no active ride, no unpaid dues, no pending payout). */
    async deleteAccount(userId: string): Promise<void> {
      await withTransaction(pool, async (client) => {
        const db = dbOf(client);
        if (!(await usersRepo.lockActiveUser(db, userId)))
          throw new AppError('NOT_FOUND', 'Account not found');
        await usersRepo.anonymiseUser(db, userId);
        await sessions.revokeAllForUser(db, userId);
      });
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
