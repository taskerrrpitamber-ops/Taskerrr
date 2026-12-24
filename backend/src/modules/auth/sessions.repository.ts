import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { authSessions } from '../../db/schema.ts';
import { LIMITS } from '../../config/limits.ts';

export interface NewSession {
  userId: string;
  familyId: string;
  refreshTokenHash: string;
  deviceId?: string | undefined;
  userAgent?: string | undefined;
}

export async function insertSession(db: Db, s: NewSession): Promise<string> {
  const [row] = await db
    .insert(authSessions)
    .values({
      userId: s.userId,
      familyId: s.familyId,
      refreshTokenHash: s.refreshTokenHash,
      deviceId: s.deviceId ?? null,
      userAgent: s.userAgent?.slice(0, 300) ?? null,
      expiresAt: sql`NOW() + make_interval(secs => ${LIMITS.auth.refreshTokenTtlSec})`,
    })
    .returning({ id: authSessions.id });
  return (row as { id: string }).id;
}

/** Row-locks the session so two refreshes with the same token are serialized. */
export async function lockSessionByTokenHash(db: Db, refreshTokenHash: string) {
  const [row] = await db
    .select({
      id: authSessions.id,
      userId: authSessions.userId,
      familyId: authSessions.familyId,
      deviceId: authSessions.deviceId,
      userAgent: authSessions.userAgent,
      revokedAt: authSessions.revokedAt,
      expired: sql<boolean>`${authSessions.expiresAt} <= NOW()`,
      revokedSecondsAgo: sql<
        number | null
      >`EXTRACT(EPOCH FROM NOW() - ${authSessions.revokedAt})`.mapWith((v) =>
        v === null ? null : Number(v),
      ),
      replacedBy: authSessions.replacedBy,
    })
    .from(authSessions)
    .where(eq(authSessions.refreshTokenHash, refreshTokenHash))
    .for('update');
  return row;
}

export async function markRotated(db: Db, sessionId: string, replacedBy: string): Promise<void> {
  await db
    .update(authSessions)
    .set({ revokedAt: sql`NOW()`, replacedBy })
    .where(and(eq(authSessions.id, sessionId), isNull(authSessions.revokedAt)));
}

export async function revokeFamily(db: Db, familyId: string): Promise<void> {
  await db
    .update(authSessions)
    .set({ revokedAt: sql`NOW()` })
    .where(and(eq(authSessions.familyId, familyId), isNull(authSessions.revokedAt)));
}

export async function revokeSession(db: Db, sessionId: string, userId: string): Promise<void> {
  await db
    .update(authSessions)
    .set({ revokedAt: sql`NOW()` })
    .where(
      and(
        eq(authSessions.id, sessionId),
        eq(authSessions.userId, userId),
        isNull(authSessions.revokedAt),
      ),
    );
}

export async function revokeAllForUser(db: Db, userId: string): Promise<void> {
  await db
    .update(authSessions)
    .set({ revokedAt: sql`NOW()` })
    .where(and(eq(authSessions.userId, userId), isNull(authSessions.revokedAt)));
}
