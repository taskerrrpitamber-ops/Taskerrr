import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../src/shared/errors.ts';
import { withTransaction } from '../src/shared/transaction.ts';
import { makePool } from './helpers.ts';

const pool = makePool();

beforeAll(async () => {
  await pool.query('DROP TABLE IF EXISTS tx_test_rows');
  await pool.query('CREATE TABLE tx_test_rows (id INT PRIMARY KEY, n INT NOT NULL DEFAULT 0)');
  await pool.query('INSERT INTO tx_test_rows (id) VALUES (1), (2)');
});

afterAll(async () => {
  await pool.query('DROP TABLE IF EXISTS tx_test_rows');
  await pool.end();
});

function barrier(parties: number) {
  let arrived = 0;
  let release!: () => void;
  const all = new Promise<void>((resolve) => (release = resolve));
  return async () => {
    arrived += 1;
    if (arrived === parties) release();
    await all;
  };
}

describe('withTransaction (loop rules B1)', () => {
  it('commits on success and rolls back on error', async () => {
    await withTransaction(pool, (c) => c.query('UPDATE tx_test_rows SET n = 10 WHERE id = 1'));
    await expect(
      withTransaction(pool, async (c) => {
        await c.query('UPDATE tx_test_rows SET n = 99 WHERE id = 1');
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const { rows } = await pool.query('SELECT n FROM tx_test_rows WHERE id = 1');
    expect(rows[0].n).toBe(10);
  });

  it('survives a real deadlock by retrying the losing transaction', async () => {
    const bothHoldFirstLock = barrier(2);
    const retries: string[] = [];
    const lockInOrder = (first: number, second: number) => {
      let attempt = 0;
      return withTransaction(
        pool,
        async (c) => {
          attempt += 1;
          await c.query('UPDATE tx_test_rows SET n = n + 1 WHERE id = $1', [first]);
          if (attempt === 1) await bothHoldFirstLock(); // force opposite lock order on the first try only
          await c.query('UPDATE tx_test_rows SET n = n + 1 WHERE id = $1', [second]);
        },
        { onRetry: ({ code }) => retries.push(code) },
      );
    };

    await Promise.all([lockInOrder(1, 2), lockInOrder(2, 1)]);

    expect(retries).toEqual(['40P01']); // exactly one loser, retried once
    const { rows } = await pool.query('SELECT id, n FROM tx_test_rows ORDER BY id');
    expect(rows).toEqual([
      { id: 1, n: 12 },
      { id: 2, n: 2 },
    ]);
  });

  it('does not retry a unique violation (it is a business answer)', async () => {
    let calls = 0;
    const error = await withTransaction(pool, async (c) => {
      calls += 1;
      await c.query('INSERT INTO tx_test_rows (id) VALUES (1)');
    }).catch((e: unknown) => e);
    expect(calls).toBe(1);
    expect((error as { code?: string }).code).toBe('23505');
  });

  it('gives up with SERVICE_UNAVAILABLE after 3 serialization failures', async () => {
    let calls = 0;
    const error = await withTransaction(pool, async () => {
      calls += 1;
      throw Object.assign(new Error('could not serialize access'), { code: '40001' });
    }).catch((e: unknown) => e);
    expect(calls).toBe(3);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('SERVICE_UNAVAILABLE');
  });

  it('refuses nested transactions (no nested retries, loop rules B4)', async () => {
    await expect(withTransaction(pool, () => withTransaction(pool, async () => 1))).rejects.toThrow(
      /inside another transaction/,
    );
  });

  it('applies lock_timeout so lock waits cannot hang', async () => {
    const { rows } = await pool.query("SELECT current_setting('lock_timeout') AS v");
    expect(rows[0].v).toBe('3s');
  });
});

describe('withTransaction with Drizzle-wrapped errors', () => {
  it('still sees the SQLSTATE through the wrapper', async () => {
    const { pgErrorCode } = await import('../src/shared/pg-errors.ts');
    const wrapped = Object.assign(new Error('Failed query'), { cause: { code: '40P01' } });
    expect(pgErrorCode(wrapped)).toBe('40P01');
    expect(pgErrorCode(new Error('plain'))).toBeUndefined();
  });
});
