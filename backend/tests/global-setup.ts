import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../src/config/env.ts';
import { createPool } from '../src/config/postgres.ts';
import { createRedis } from '../src/config/redis.ts';
import { runMigrations } from '../src/db/migrate.ts';

/** Bring the test database up to date and start every run with an empty test Redis (db 1). */
export async function setup() {
  const env = loadEnv();
  if (!env.DATABASE_URL.endsWith('/taskerrr_test'))
    throw new Error('Tests must use the taskerrr_test database');
  const pool = createPool(env.DATABASE_URL, 'worker');
  const redis = createRedis(env.REDIS_URL);
  try {
    await runMigrations(pool, {
      dir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations'),
    });
    await redis.flushdb();
    // Start every run from empty data tables so leftovers (e.g. overlapping service areas) can't leak between
    // runs. Keeps migrations, the vehicle-type seed rows and PostGIS's own spatial_ref_sys.
    const { rows } = await pool.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'
         AND tablename NOT LIKE 'schema_migrations%' AND tablename NOT IN ('vehicle_types', 'spatial_ref_sys')`,
    );
    if (rows.length > 0) {
      await pool.query(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(', ')} CASCADE`);
    }
  } finally {
    await pool.end();
    redis.disconnect();
  }
}
