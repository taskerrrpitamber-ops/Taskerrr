import { getTableColumns, getTableName } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { allTables } from '../src/db/schema.ts';
import { makePool } from './helpers.ts';

const pool = makePool();
afterAll(() => pool.end());

// The SQL migrations are the source of truth; this catches db/schema.ts falling out of step.
describe('Drizzle schema matches the migrated database', () => {
  for (const table of Object.values(allTables)) {
    const name = getTableName(table);
    it(`${name} has the same columns`, async () => {
      const { rows } = await pool.query<{ column_name: string }>(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
        [name],
      );
      const inDb = rows.map((r) => r.column_name).sort();
      const inCode = Object.values(getTableColumns(table))
        .map((c) => c.name)
        .sort();
      expect(inCode).toEqual(inDb);
    });
  }
});
