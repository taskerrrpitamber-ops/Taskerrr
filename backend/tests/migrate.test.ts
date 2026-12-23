import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.ts';
import { makePool } from './helpers.ts';

const pool = makePool();
let dir: string;
const table = 'schema_migrations_selftest';

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'taskerrr-migrations-'));
  await pool.query(`DROP TABLE IF EXISTS ${table}, mig_selftest`);
});

afterAll(async () => {
  await pool.query(`DROP TABLE IF EXISTS ${table}, mig_selftest`);
  await pool.end();
  await rm(dir, { recursive: true, force: true });
});

describe('migration runner (AI rule R-24)', () => {
  it('applies new files once, in order', async () => {
    await writeFile(path.join(dir, '0001_create.sql'), 'CREATE TABLE mig_selftest (id INT);');
    await writeFile(path.join(dir, '0002_seed.sql'), 'INSERT INTO mig_selftest VALUES (1);');
    expect(await runMigrations(pool, { dir, table })).toEqual(['0001_create.sql', '0002_seed.sql']);
    expect(await runMigrations(pool, { dir, table })).toEqual([]);
  });

  it('refuses to run when an applied migration was edited', async () => {
    await writeFile(path.join(dir, '0001_create.sql'), 'CREATE TABLE mig_selftest (id BIGINT);');
    await expect(runMigrations(pool, { dir, table })).rejects.toThrow(
      /was edited after it was applied/,
    );
  });

  it('applies the real migrations, including PostGIS', async () => {
    const realDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
    await runMigrations(pool, { dir: realDir });
    const { rows } = await pool.query(
      'SELECT ST_AsText(ST_SetSRID(ST_MakePoint(72.8777, 19.076), 4326)::geography) AS mumbai',
    );
    expect(rows[0].mumbai).toBe('POINT(72.8777 19.076)');
  });
});
