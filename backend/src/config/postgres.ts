import pg from 'pg';
import { LIMITS } from './limits.ts';

export type DbRole = 'api' | 'worker';

/** Every pool session gets the timeouts from loop rules B1 / B8, so nothing waits forever. */
export function createPool(connectionString: string, role: DbRole = 'api'): pg.Pool {
  return new pg.Pool({
    connectionString,
    max: LIMITS.db.poolMax,
    connectionTimeoutMillis: LIMITS.db.connectionTimeoutMs,
    lock_timeout: LIMITS.db.lockTimeoutMs,
    statement_timeout:
      role === 'api' ? LIMITS.db.statementTimeoutMs : LIMITS.db.workerStatementTimeoutMs,
    idle_in_transaction_session_timeout: LIMITS.db.idleInTransactionTimeoutMs,
  });
}
