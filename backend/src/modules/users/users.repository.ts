import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Gender, SavedLocation } from '@taskerrr/shared-types';
import type { Db } from '../../db/client.ts';
import { latOf, lngOf, pointSql } from '../../db/geo.ts';
import { savedLocations, userDevices, users } from '../../db/schema.ts';

export interface UserRow {
  id: string;
  phone: string | null;
  fullName: string | null;
  email: string | null;
  gender: string | null;
  isBlocked: boolean;
  deletedAt: Date | null;
}

const userColumns = {
  id: users.id,
  phone: users.phone,
  fullName: users.fullName,
  email: users.email,
  gender: users.gender,
  isBlocked: users.isBlocked,
  deletedAt: users.deletedAt,
};

/** Race-safe: two logins for a new phone at once both end with the same single user. */
export async function upsertVerifiedUserByPhone(
  db: Db,
  phone: string,
): Promise<{ user: UserRow; created: boolean }> {
  const [row] = await db
    .insert(users)
    .values({ phone, isVerified: true })
    .onConflictDoUpdate({ target: users.phone, set: { isVerified: true, updatedAt: sql`NOW()` } })
    .returning({ ...userColumns, created: sql<boolean>`(xmax = 0)` });
  const { created, ...user } = row as UserRow & { created: boolean };
  return { user, created };
}

export async function findActiveUser(db: Db, userId: string): Promise<UserRow | undefined> {
  const [row] = await db
    .select(userColumns)
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deletedAt)));
  return row;
}

/** Lock order rule B1: `users` is first, so per-user serialisation starts here. */
export async function lockActiveUser(db: Db, userId: string): Promise<boolean> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .for('update');
  return rows.length === 1;
}

export async function updateProfile(
  db: Db,
  userId: string,
  patch: {
    fullName?: string | undefined;
    email?: string | null | undefined;
    gender?: Gender | null | undefined;
  },
): Promise<UserRow | undefined> {
  const set: Partial<typeof users.$inferInsert> = { updatedAt: sql`NOW()` as unknown as Date };
  if (patch.fullName !== undefined) set.fullName = patch.fullName;
  if (patch.email !== undefined) set.email = patch.email;
  if (patch.gender !== undefined) set.gender = patch.gender;
  const [row] = await db
    .update(users)
    .set(set)
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .returning(userColumns);
  return row;
}

/** Plan §4.2 #14: keep the row for history, remove personal data. */
export async function anonymiseUser(db: Db, userId: string): Promise<void> {
  await db
    .update(users)
    .set({
      phone: null,
      email: null,
      fullName: null,
      profileImage: null,
      passwordHash: null,
      gender: null,
      deletedAt: sql`NOW()` as unknown as Date,
      updatedAt: sql`NOW()` as unknown as Date,
    })
    .where(eq(users.id, userId));
  await db.delete(savedLocations).where(eq(savedLocations.userId, userId));
  await db.delete(userDevices).where(eq(userDevices.userId, userId));
}

// ---- saved locations ----

const savedLocationColumns = {
  id: savedLocations.id,
  label: savedLocations.label,
  address: savedLocations.address,
  lng: lngOf(savedLocations.location),
  lat: latOf(savedLocations.location),
  createdAt: savedLocations.createdAt,
};

const toSavedLocation = (
  r: { createdAt: Date } & Omit<SavedLocation, 'createdAt'>,
): SavedLocation => ({
  ...r,
  createdAt: r.createdAt.toISOString(),
});

export async function listSavedLocations(db: Db, userId: string): Promise<SavedLocation[]> {
  const rows = await db
    .select(savedLocationColumns)
    .from(savedLocations)
    .where(eq(savedLocations.userId, userId))
    .orderBy(asc(savedLocations.createdAt));
  return rows.map(toSavedLocation);
}

export async function countSavedLocations(db: Db, userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(savedLocations)
    .where(eq(savedLocations.userId, userId));
  return row?.n ?? 0;
}

export async function insertSavedLocation(
  db: Db,
  userId: string,
  input: { label: string; address: string; lng: number; lat: number },
): Promise<SavedLocation> {
  const [row] = await db
    .insert(savedLocations)
    .values({
      userId,
      label: input.label,
      address: input.address,
      location: pointSql(input.lng, input.lat) as unknown as string,
    })
    .returning(savedLocationColumns);
  return toSavedLocation(row as Parameters<typeof toSavedLocation>[0]);
}

export async function updateSavedLocation(
  db: Db,
  userId: string,
  id: string,
  patch: {
    label?: string | undefined;
    address?: string | undefined;
    lng?: number | undefined;
    lat?: number | undefined;
  },
): Promise<SavedLocation | undefined> {
  const set: Partial<typeof savedLocations.$inferInsert> = {};
  if (patch.label !== undefined) set.label = patch.label;
  if (patch.address !== undefined) set.address = patch.address;
  if (patch.lng !== undefined && patch.lat !== undefined) {
    set.location = pointSql(patch.lng, patch.lat) as unknown as string;
  }
  const [row] = await db
    .update(savedLocations)
    .set(set)
    .where(and(eq(savedLocations.id, id), eq(savedLocations.userId, userId)))
    .returning(savedLocationColumns);
  return row ? toSavedLocation(row) : undefined;
}

export async function deleteSavedLocation(db: Db, userId: string, id: string): Promise<boolean> {
  const rows = await db
    .delete(savedLocations)
    .where(and(eq(savedLocations.id, id), eq(savedLocations.userId, userId)))
    .returning({ id: savedLocations.id });
  return rows.length === 1;
}

// ---- push devices ----

/** A token moves to whoever logged in last on that phone. */
export async function upsertDevice(
  db: Db,
  userId: string,
  d: { fcmToken: string; platform: string; app: string; appVersion?: string | undefined },
): Promise<void> {
  await db
    .insert(userDevices)
    .values({
      userId,
      fcmToken: d.fcmToken,
      platform: d.platform,
      app: d.app,
      appVersion: d.appVersion ?? null,
    })
    .onConflictDoUpdate({
      target: userDevices.fcmToken,
      set: {
        userId,
        platform: d.platform,
        app: d.app,
        appVersion: d.appVersion ?? null,
        lastSeenAt: sql`NOW()`,
      },
    });
}

export async function removeDevice(db: Db, userId: string, fcmToken: string): Promise<void> {
  await db
    .delete(userDevices)
    .where(and(eq(userDevices.userId, userId), eq(userDevices.fcmToken, fcmToken)));
}

/** Push tokens of one person's phones for one app (the notifications module sends to these). */
export async function pushTokensOf(db: Db, userId: string, app: string): Promise<string[]> {
  const rows = await db
    .select({ token: userDevices.fcmToken })
    .from(userDevices)
    .where(and(eq(userDevices.userId, userId), eq(userDevices.app, app)));
  return rows.map((r) => r.token);
}

/** Tokens the push provider reported as no longer registered (app removed, token rotated). */
export async function forgetPushTokens(db: Db, userId: string, tokens: string[]): Promise<void> {
  if (tokens.length === 0) return;
  await db
    .delete(userDevices)
    .where(and(eq(userDevices.userId, userId), inArray(userDevices.fcmToken, tokens)));
}
