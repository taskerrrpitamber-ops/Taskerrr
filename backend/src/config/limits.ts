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
  /** Loop rules B4: OTP send/verify limits. */
  otp: {
    length: 6,
    ttlSec: 300,
    maxVerifyAttempts: 5,
    lockSec: 900,
    sendPerPhone: { limit: 3, windowSec: 600 },
    /** "Per device or IP": keyed by X-Device-Id when sent, else by IP (see report on mobile carrier NAT). */
    sendPerDeviceOrIp: { limit: 10, windowSec: 86_400 },
  },
  auth: {
    accessTokenTtlSec: 900,
    refreshTokenTtlSec: 30 * 86_400,
    /** A rotated refresh token re-sent within this window is treated as a client retry, not theft. */
    refreshReuseGraceSec: 10,
  },
  account: { maxSavedLocations: 20 },
  storage: {
    uploadUrlTtlSec: 600,
    /** AI rule R-44: private document links live at most 5 minutes. */
    viewUrlTtlSec: 300,
    /** Unfinished upload slots per driver per 24 h, so upload-url can't create rows without end. */
    maxUnfinishedUploadsPerDay: 10,
  },
  documentExpiry: { batchSize: 500, maxBatches: 100 },
  /** Quotes are stored server-side so a booking can only use a server price (AI rule R-21). */
  quotes: { ttlSec: 600, perUserPerMinute: 30 },
  maps: { routeCacheTtlSec: 600 },
  /** Loop rules B3 / plan §5.2 (Q17 defaults). */
  dispatch: {
    offerTtlSec: 20,
    radiiKm: [3, 5, 8],
    driversPerRound: 5,
    candidatesPerSearch: 20,
    /** The round timer fires 1 s after the offers expire. */
    roundTimerSlackMs: 1000,
  },
  /** Plan §5.4 and loop rules C / B3. */
  presence: {
    /** Heartbeat older than this: no new offers. */
    freshSec: 15,
    /** Heartbeat older than this: removed from the GEO search. */
    staleSec: 30,
    /** No heartbeat for this long: set OFFLINE in Postgres (unless on a ride, then alert). */
    offlineAfterSec: 600,
    /** Faster than this between two points is GPS noise or spoofing: drop the update. */
    maxSpeedKmh: 150,
    /** Lifetime of the per-driver online marker; refreshed by every heartbeat (loop rules B6: every key has a TTL). */
    onlineMarkerTtlSec: 12 * 3600,
  },
  /** Phase 5 trip rules (plan §5.1, §5.5, Q11, Q16 defaults). */
  trip: {
    arriveRadiusM: 200,
    rideOtpDigits: 4,
    rideOtpMaxAttempts: 5,
    noShowWaitSec: 300,
    /** Re-price from actual distance/time only when either runs more than 20% over the estimate. */
    recalcThresholdBps: 2000,
    maxReassignments: 2,
    pathMaxPoints: 5000,
    pathTtlSec: 86_400,
  },
  /** Phase 5 slice B (Q23 default). */
  safety: { maxEmergencyContacts: 3, shareLinkMaxTtlSec: 12 * 3600 },
  /** Loop rules B4: PENDING payments are checked at 5, 15 and 60 minutes, then NEEDS_REVIEW. */
  payments: { reconcileAfterMin: [5, 15, 60], reconcileBatch: 100, orphanAfterMin: 5 },
  /** Closed wallet, usable only for Taskerrr (Q76: amounts are my picks). */
  wallet: {
    minTopupPaise: 1000,
    maxTopupPaise: 1_000_000,
    maxBalancePaise: 1_000_000,
    recentTransactions: 30,
  },
  /** Support tickets (Q81: numbers are my picks). Caps keep one person from flooding the queue or a thread. */
  support: { maxOpenTicketsPerUser: 5, maxMessagesPerTicket: 200 },
  /** In-app chat (APP_PERMISSIONS.md §12.6: readable 24 h after the booking ends; Q82: the other numbers are my picks). */
  chat: {
    readableAfterEndSec: 24 * 3600,
    maxMessagesPerConversation: 500,
    sendPerMinute: 20,
  },
  /**
   * Scheduled bookings (V1_SERVICES.md §2, Q55 default): 30 minutes to 7 days ahead, at most 3 upcoming, the search
   * starts 15 minutes before. A booking still not started 10 minutes after its time is cancelled (Q86).
   */
  scheduled: {
    minLeadSec: 30 * 60,
    maxLeadSec: 7 * 24 * 3600,
    maxUpcomingPerCustomer: 3,
    searchLeadSec: 15 * 60,
    giveUpAfterSec: 10 * 60,
    batchSize: 100,
  },
  /** Multi-stop (Q56 default): up to 3 stops (MAX_RIDE_STOPS in validation), 3 free waiting minutes at each. */
  stops: { freeWaitingSec: 3 * 60 },
  /** Royal tier (Q84 default): which cars and drivers qualify. */
  royal: { vehicleTypeCode: 'ROYAL', minModelYear: 2021, minDriverRating: 4.8, minRatedRides: 50 },
  /** Loop rules B4: outgoing provider calls. */
  providerCalls: {
    attempts: 3,
    backoffMs: [300, 1000, 3000],
    timeoutMs: 5000,
    breakerFailures: 5,
    breakerCooldownMs: 30_000,
  },
  /** Loop rules B3: stuck-ride watchdog. */
  watchdog: {
    searchingMaxSec: 180,
    alertAfterSec: {
      ACCEPTED: 1800,
      DRIVER_ARRIVING: 1800,
      DRIVER_ARRIVED: 1200,
      IN_PROGRESS: 21_600,
    },
  },
} as const;
