// Every runtime limit lives here (AI rule R-17), mirroring docs/ai/LOOP_AND_DEADLOCK_RULES.md.
// Changing any value is a YELLOW action: ask the owner first.
export const LIMITS = {
  db: {
    lockTimeoutMs: 3_000,
    statementTimeoutMs: 10_000,
    workerStatementTimeoutMs: 30_000,
    idleInTransactionTimeoutMs: 15_000,
    connectionTimeoutMs: 5_000,
    poolMax: 20,
    /** B1: deadlock / serialization failure: 3 attempts in total. */
    txMaxAttempts: 3,
    txBackoffMs: [50, 200, 800],
    /** B1: lock_timeout: retry once. */
    lockTimeoutMaxAttempts: 2,
  },
  redis: { commandTimeoutMs: 1_000, reconnectMaxDelayMs: 30_000 },
  http: { requestTimeoutMs: 15_000, bodyLimit: '100kb' },
  socket: { pingIntervalMs: 25_000, pingTimeoutMs: 20_000 },
  jobs: { attempts: 5, backoffBaseMs: 2_000 },
  shutdown: { graceMs: 20_000 },
} as const;
