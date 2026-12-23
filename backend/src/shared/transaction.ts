import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient } from 'pg';
import { LIMITS } from '../config/limits.ts';
import { AppError } from './errors.ts';
import { sleep, withJitter } from './sleep.ts';

const DEADLOCK = '40P01';
const SERIALIZATION_FAILURE = '40001';
const LOCK_NOT_AVAILABLE = '55P03';

const insideTransaction = new AsyncLocalStorage<true>();

function sqlState(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

function maxAttemptsFor(code: string | undefined): number {
  if (code === DEADLOCK || code === SERIALIZATION_FAILURE) return LIMITS.db.txMaxAttempts;
  if (code === LOCK_NOT_AVAILABLE) return LIMITS.db.lockTimeoutMaxAttempts;
  return 1; // Unique violations and everything else are business answers or bugs: never retried.
}

export interface TransactionOptions {
  onRetry?: (info: { attempt: number; code: string }) => void;
}

/**
 * The only way to run a database transaction (AI rule R-34).
 * Retries the WHOLE transaction on deadlock / serialization failure / lock timeout (loop rules B1).
 * `fn` must contain database work only: no HTTP, Redis, sockets or push (AI rule R-31),
 * and it may be executed more than once, so it must not have side effects outside the transaction.
 */
export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  if (insideTransaction.getStore()) {
    // Nested retries multiply attempts (loop rules B4); pass the client down instead.
    throw new Error('withTransaction() called inside another transaction');
  }

  for (let attempt = 1; ; attempt++) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await insideTransaction.run(true, () => fn(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      const code = sqlState(error);
      if (attempt >= maxAttemptsFor(code)) {
        if (maxAttemptsFor(code) > 1) {
          throw new AppError('SERVICE_UNAVAILABLE', 'The database is busy, please try again', {
            sqlState: code,
          });
        }
        throw error;
      }
      options.onRetry?.({ attempt, code: code as string });
      await sleep(withJitter(LIMITS.db.txBackoffMs[attempt - 1] ?? 800));
    } finally {
      client.release();
    }
  }
}
