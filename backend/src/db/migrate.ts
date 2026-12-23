import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from 'pg';
import { withTransaction } from '../shared/transaction.ts';

const MIGRATION_LOCK_KEY = 72_801_001;

export interface MigrateOptions {
  dir: string;
  table?: string;
  log?: (message: string) => void;
}

/**
 * Forward-only SQL migrations (AI rule R-24). Refuses to run if an applied migration file was edited.
 * A session advisory lock stops two runners at once; it never waits (loop rules B8).
 */
export async function runMigrations(
  pool: Pool,
  { dir, table = 'schema_migrations', log = () => {} }: MigrateOptions,
) {
  if (!/^[a-z_]+$/.test(table)) throw new Error(`Invalid migrations table name: ${table}`);
  const files = (await readdir(dir)).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();

  const lockClient = await pool.connect();
  try {
    const { rows } = await lockClient.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [MIGRATION_LOCK_KEY],
    );
    if (!rows[0]?.locked) throw new Error('Another migration run is in progress');

    await pool.query(
      `CREATE TABLE IF NOT EXISTS ${table} (
         name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    );
    const applied = new Map(
      (
        await pool.query<{ name: string; checksum: string }>(`SELECT name, checksum FROM ${table}`)
      ).rows.map((r) => [r.name, r.checksum]),
    );

    const newlyApplied: string[] = [];
    for (const file of files) {
      const sql = await readFile(path.join(dir, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const previous = applied.get(file);
      if (previous !== undefined) {
        if (previous !== checksum) {
          throw new Error(
            `Migration ${file} was edited after it was applied. Write a new migration instead.`,
          );
        }
        continue;
      }
      await withTransaction(pool, async (client) => {
        await client.query(sql);
        await client.query(`INSERT INTO ${table} (name, checksum) VALUES ($1, $2)`, [
          file,
          checksum,
        ]);
      });
      log(`applied ${file}`);
      newlyApplied.push(file);
    }
    return newlyApplied;
  } finally {
    await lockClient
      .query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY])
      .catch(() => undefined);
    lockClient.release();
  }
}
