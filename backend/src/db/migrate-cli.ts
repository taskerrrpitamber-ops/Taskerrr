import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnvIfPresent, loadEnv } from '../config/env.ts';
import { createPool } from '../config/postgres.ts';
import { runMigrations } from './migrate.ts';

loadDotEnvIfPresent();
const env = loadEnv();
const pool = createPool(env.DATABASE_URL, 'worker');
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');

try {
  const applied = await runMigrations(pool, { dir, log: (m) => console.log(m) });
  console.log(
    applied.length === 0 ? 'Database is up to date.' : `Applied ${applied.length} migration(s).`,
  );
} finally {
  await pool.end();
}
