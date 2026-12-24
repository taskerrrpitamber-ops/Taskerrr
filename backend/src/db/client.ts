import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';

export type Db = NodePgDatabase<Record<string, never>>;

/** A Drizzle handle over the pool (single statements) or over a withTransaction() client. */
export function dbOf(client: Pool | PoolClient): Db {
  return drizzle(client) as unknown as Db;
}
