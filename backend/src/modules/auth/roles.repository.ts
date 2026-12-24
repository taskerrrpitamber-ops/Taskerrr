import { eq } from 'drizzle-orm';
import type { Role } from '@taskerrr/shared-types';
import type { Db } from '../../db/client.ts';
import { userRoles } from '../../db/schema.ts';

export async function rolesOf(db: Db, userId: string): Promise<Role[]> {
  const rows = await db
    .select({ role: userRoles.role })
    .from(userRoles)
    .where(eq(userRoles.userId, userId));
  return rows.map((r) => r.role as Role).sort();
}

export async function grantRole(db: Db, userId: string, role: Role): Promise<void> {
  await db.insert(userRoles).values({ userId, role }).onConflictDoNothing();
}
