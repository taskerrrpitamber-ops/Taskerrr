# Loop, Deadlock and Retry Rules — Taskerrr

**For:** AI agents and developers.
**Owner:** the human project owner. Changing any number here is a YELLOW action (ask first).

- **Part A:** how an AI agent avoids getting stuck in loops while working.
- **Part B:** how the code we write avoids infinite loops, retry storms and database deadlocks.
- **Part C:** the tolerance table: what we can live with and what we can't.
- **Part D:** signals to watch in production.

Runtime numbers in Part B live in one place in code, `backend/src/config/limits.ts`, never scattered as magic numbers.

---

## Part A — AI agent working rules

### A1. Hard budgets

| Situation                                               | Limit                                        | Then                                          |
| ------------------------------------------------------- | -------------------------------------------- | --------------------------------------------- |
| Same command fails with the same error                  | 3 attempts in total, each with a real change | Stop and write a Stuck Report                 |
| One bug: different hypotheses tried                     | 3 hypotheses                                 | Stop and write a Stuck Report                 |
| Edit → test cycles on one task with no new test passing | 5 cycles                                     | Stop and write a Stuck Report                 |
| Dependency install or build-tool errors                 | 2 attempts                                   | Stop and ask. Don't start swapping packages   |
| Waiting for something (server up, container healthy)    | 10 checks, 2 minutes in total                | Stop and report what you saw                  |
| Re-reading the same file without new progress           | 3 times                                      | Summarize what you know, then decide or ask   |
| Clarifying questions on the same topic                  | 1 round                                      | Use the default from QUESTIONS.md and note it |

### A2. Loop signals: stop immediately if

- You're about to re-apply a change you reverted earlier in this task (A → B → A).
- Fixing error X causes Y, and fixing Y brings back X.
- You keep switching between two designs or libraries. Check DECISIONS.md; if it isn't decided there, ask once.
- You're changing a test to match broken code.
- The diff keeps growing but the number of passing tests doesn't.
- You're editing files outside the task to make the task work.

### A3. What to do instead

1. Stop editing.
2. Get the repo back to a state that compiles. Revert your half-finished change if needed; never leave it broken.
3. Write a Stuck Report (template below).
4. Ask the owner one focused question with options. Continue with any independent work meanwhile.

### A4. Never

- Write unbounded `while (true)` loops, recursion without a depth limit, or retries without a cap, in code or scripts.
- Leave processes running that you started.
- Spawn sub-agents that spawn more sub-agents.
- Escape a loop by quietly lowering the bar: skipping a test, disabling lint, casting to `any`.

### Stuck Report template

```
Goal:            <what I was trying to do>
Tried:           1) <change> → <result>
                 2) <change> → <result>
                 3) <change> → <result>
Exact error:     <shortest relevant snippet>
My best guess:   <what I think is wrong>
I need:          <a decision / access / information>
Repo state:      <builds? tests? files touched>
```

---

## Part B — Rules for the code we write

### B1. Database deadlocks

**Global lock order.** Any transaction that locks more than one of these must lock them in this order:

1. `users`
2. `rides`
3. `ride_stops`: several rows in ascending `seq` order
4. `ride_tasks`: several rows in ascending `seq` order
5. `task_purchases`
6. `parcel_details`
7. `ride_requests`: several rows in ascending `driver_id` order
8. `drivers`: several rows in ascending `id` order
9. `vehicles`
10. `coupons`
11. `payments`
12. `wallets`: several rows in ascending `id` order (e.g. a customer and a driver wallet)

Items 3–6 are child rows of a ride. Lock them only after their ride row, even when the action starts from the child (e.g. a helper ending a task locks the ride first, then the task).
(Updated 2026-12-24 with owner approval, decision D-031.)

Append-only tables (`ride_status_history`, `wallet_transactions`, `payment_events`, `audit_logs`, `notifications`, `chat_messages`) can be inserted at any point after these.

Lock the earlier item first even when the action "starts" from a later one. Example: an admin blocks a driver who has an active ride. Lock the ride, then the driver.

**Why: the accept race.** Suppose accept locked the driver's offer first and the ride second:

```
Driver A: locks offer(A) → locks ride → withdraws other offers → needs offer(B) ... waits for B
Driver B: locks offer(B) → needs ride ... waits for A
→ DEADLOCK
```

With the ride locked first, B waits at step 1. When A commits, B sees `driver_id IS NOT NULL`, updates 0 rows, and gets a clean `409 RIDE_NOT_AVAILABLE`. (Full SQL is in IMPLEMENTATION_PLAN.md §5.3.)

**Other rules**

- **Short transactions:** usually under 100 ms. Never call the network inside one: no HTTP, Redis, socket emits, push, SMS, S3 or payment gateway. The pattern is `BEGIN → database writes → COMMIT → side effects` (enqueue jobs, emit sockets, send push).
- **Conditional updates** instead of SELECT-then-UPDATE: `UPDATE … WHERE id = $1 AND ride_status = 'SEARCHING'`, then check the row count.
- Use `SELECT … FOR UPDATE` only when you must read before deciding (e.g. a wallet balance). Never lock a range without `ORDER BY id`.
- **Batches are sorted by key.** For example, insert a round's offers ordered by `driver_id`, so two rides offering to overlapping drivers can't deadlock each other.
- **Don't clean up other aggregates inside your transaction.** For example, a dispatch for ride Y must not expire offers belonging to ride X. Skip that driver this round (`ON CONFLICT DO NOTHING`) and let X's own timer handle it.
- **Postgres timeouts** for the API connection pool: `lock_timeout = 3s`, `statement_timeout = 10s`, `idle_in_transaction_session_timeout = 15s`. Workers may use `statement_timeout = 30s`.

**When to retry a transaction.** Always retry the whole transaction through `withTransaction()`, never a single statement.

| Postgres error                            | Meaning                                     | Action                                                                                   |
| ----------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `40P01` deadlock_detected                 | Lost a deadlock                             | Retry: 3 attempts in total, backoff 50 → 200 → 800 ms with ±50% jitter, then 503 and log |
| `40001` serialization_failure             | Concurrent conflict                         | Same as above                                                                            |
| `55P03` lock_not_available (lock_timeout) | Waited too long                             | Retry once, then 503                                                                     |
| `23505` unique_violation                  | A business answer, e.g. driver already busy | **Do not retry.** Map to a 409 error code                                                |
| Anything else                             | Bug or bad input                            | Do not retry                                                                             |

### B2. Ride state machine: no state loops

- Every transition is defined in one table (`packages/shared-types`, mirrored in IMPLEMENTATION_PLAN.md §5.1) and enforced by `rides/state-machine.ts` with a conditional UPDATE.
- **Terminal states are final:** `COMPLETED`, `CANCELLED`, `NO_DRIVER_FOUND`. To try again, the customer creates a new ride.
- **Only one backward edge exists:** ACCEPTED / DRIVER_ARRIVING / DRIVER_ARRIVED → SEARCHING after a driver cancels. It is bounded by `reassignment_count ≤ 2`, and every driver already offered this ride is excluded. At the limit, the ride becomes CANCELLED with a reason, and the customer is told to rebook.
- Every transition increments `status_version` and writes one `ride_status_history` row.
- A handler reacting to a status change must **not** call `transition()` for the same ride. A follow-up step such as OTP_VERIFIED → IN_PROGRESS belongs to the same command, not to a chain of listeners.

### B3. Dispatch loops

- At most 3 search rounds (3 km, 5 km, 8 km), 5 drivers per round, a 20-second offer window, then NO_DRIVER_FOUND. The worst case is about 1 minute of searching.
- Each round's timer is a BullMQ delayed job with jobId `timeout-{rideId}-{cycle}-{n}`, where cycle = the ride's reassignment count (BullMQ removes duplicates; BullMQ 6 rejects `:` in custom ids, so ids use `-`. Owner-approved wording changes, 2026-12-25 and 2026-12-26). When it fires it also checks the cycle, so a timer from before a driver cancelled does nothing. When it fires, it first checks `ride_status = 'SEARCHING' AND search_round = n`. If either check fails, it does nothing, so late or duplicate timers are harmless.
- A driver holds at most one PENDING offer (a partial unique index enforces it). A driver who declined, timed out or cancelled is never offered the same ride again.
- **Stuck-ride watchdog** (runs every minute): a ride in SEARCHING for more than 3 minutes becomes NO_DRIVER_FOUND. Other states past their limits raise an alert to admins and are never auto-retried:

| State                      | Alert after |
| -------------------------- | ----------- |
| ACCEPTED / DRIVER_ARRIVING | 30 min      |
| DRIVER_ARRIVED             | 20 min      |
| IN_PROGRESS                | 6 h         |

- A driver with no heartbeat for 10 minutes is set OFFLINE in Postgres, unless they have an active ride; then admins get an alert instead.

### B4. Retry table

| Where                                              | Attempts                                            | Backoff                     | After the last attempt                                                              |
| -------------------------------------------------- | --------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------------- |
| DB transaction (deadlock or serialization failure) | 3                                                   | 50 / 200 / 800 ms + jitter  | 503, logged                                                                         |
| App HTTP GET                                       | 3                                                   | 1 s, 2 s, 4 s + jitter      | Error message with a Retry button                                                   |
| App HTTP POST (book, accept, pay)                  | 2, only with the **same** Idempotency-Key           | 1 s, 3 s                    | Error message; re-fetch state                                                       |
| Socket.IO reconnect                                | Unlimited, but backoff is capped                    | 1 s → 30 s max, with jitter | On reconnect, re-fetch state over REST                                              |
| BullMQ job                                         | 5                                                   | Exponential, 2 s base       | Moves to the failed set with an alert. Never auto re-enqueued                       |
| Outgoing provider call (maps, SMS, push, gateway)  | 3, 5 s timeout each                                 | 300 ms, 1 s, 3 s            | Fail gracefully. After 5 failures in a row, a circuit breaker pauses calls for 30 s |
| Payment reconciliation                             | Checks at 5, 15 and 60 min                          | —                           | NEEDS_REVIEW for an admin                                                           |
| Login OTP send                                     | 3 per 10 min per phone; 10 per day per device or IP | —                           | 429                                                                                 |
| Login OTP verify                                   | 5 attempts                                          | —                           | Locked for 15 min                                                                   |
| Ride OTP verify                                    | 5 attempts                                          | —                           | Ride stays DRIVER_ARRIVED; contact support                                          |

**Retry rules**

- Retry only idempotent operations (B5).
- Always add jitter, so 10,000 phones don't reconnect at the same millisecond.
- Never retry a 4xx response, except 408 and 429 (respect `Retry-After`).
- **Never nest retries.** A retrying function that calls another retrying function multiplies attempts: 3 × 3 × 3 = 27. Retry at one layer only, the outermost.

### B5. Idempotency, so retries are safe

- `POST /rides` and the payment and wallet endpoints take an `Idempotency-Key`, stored under a unique constraint. A repeat returns the first result.
- Accept is naturally idempotent: if the ride is already assigned to the same driver, return success.
- Webhooks: `INSERT INTO payment_events (gateway_event_id, …) ON CONFLICT DO NOTHING`. If no row was inserted, the event was already handled: return 200 and do nothing.
- Jobs: deterministic jobIds, and the processor re-checks current state before acting.
- Clients: ignore socket events whose `statusVersion` is not newer than the last one seen. De-duplicate notifications by id.

### B6. Redis keys and locks

- Every key has a TTL, except GEO sets and `lastseen` sorted sets (cleaned by a job every 30 s) and BullMQ's own keys.
- Prefer Postgres constraints over Redis locks. When a Redis lock is really needed:
  - acquire with `SET key <random-token> NX PX <ttl>`, with TTL ≤ 10 s
  - release with a compare-and-delete Lua script, so you never delete someone else's lock
  - never wait for a lock longer than 2 s; fail fast with 409 or 503
  - if you hold both kinds of lock, always take Redis first, then the database, never the reverse

### B7. Code-level and client loops

- No circular imports. CI checks this with `madge --circular` or `import/no-cycle`.
- No service call cycles (A → B → A). Move the shared logic into a lower module or use an event.
- An event handler must never emit the event type it handles.
- The server never echoes a client's event back as one the client would re-send (no ping-pong).
- **React and React Native:**
  - No `useEffect` that sets state that is in its own dependency list without a guard.
  - Fetch data with TanStack Query and its retry limits.
  - No interval polling while the socket is connected. Fallback polling is at most every 5 s and stops when the screen loses focus or the app goes to the background.
- Every loop over external input has a cap: page size ≤ 100, batch size ≤ 500, recursion depth ≤ 10.

### B8. Timeouts: nothing waits forever

| What                              | Timeout               |
| --------------------------------- | --------------------- |
| Server request handling           | 15 s                  |
| Outgoing provider HTTP            | 5 s                   |
| DB statement (API) / (worker)     | 10 s / 30 s           |
| DB lock wait                      | 3 s                   |
| Idle in transaction               | 15 s                  |
| Redis command                     | 1 s                   |
| Socket.IO ping interval / timeout | 25 s / 20 s           |
| App request                       | 15 s                  |
| Graceful shutdown                 | 20 s, then force exit |

---

## Part C — Tolerance table: what we can live with

| Situation                                        | Tolerable?                            | How it's handled                                       |
| ------------------------------------------------ | ------------------------------------- | ------------------------------------------------------ |
| Lost driver location updates                     | Yes                                   | The next update replaces it; nothing waits on them     |
| Out-of-order location updates                    | Yes                                   | Drop updates older than the last accepted timestamp    |
| Driver position up to 15 s old                   | Yes                                   | Over 15 s: no new offers. Over 30 s: removed from GEO  |
| Duplicate push notification                      | Yes (at-least-once)                   | Clients de-duplicate by notification id                |
| Duplicate or missed socket event                 | Yes                                   | `statusVersion` check, plus REST re-fetch on reconnect |
| Offer sent to a driver who just went offline     | Yes                                   | Expires in 20 s; the next round continues              |
| Rare deadlock that is auto-retried               | Yes, under ~1 per 10,000 transactions | Alert if the rate rises (Part D)                       |
| Payment PENDING for up to 1 h                    | Yes                                   | Reconciliation, then NEEDS_REVIEW                      |
| Two drivers assigned to one ride                 | **No**                                | Conditional UPDATE in the accept transaction           |
| One driver on two active rides                   | **No**                                | `one_active_ride_per_driver` index                     |
| One customer with two active rides               | **No**                                | `one_active_ride_per_customer` index                   |
| Double charge or double wallet debit             | **No**                                | Idempotency keys and unique gateway ids                |
| Negative wallet balance                          | **No**                                | `CHECK (balance_paise >= 0)` + `FOR UPDATE`            |
| Ride stuck in a non-terminal state forever       | **No**                                | Watchdog (B3)                                          |
| Ride or payment state lost after a Redis restart | **No**                                | Postgres is the source of truth; Redis is rebuilt      |
| A loop with no upper bound, anywhere             | **No**                                | Rules R-33 and B7                                      |

---

## Part D — Signals to watch (alerts)

- `pg_stat_database.deadlocks` increasing, or lock waits over 1 s
- Any failed job in the dispatch queue; any queue whose depth keeps growing
- Rides in SEARCHING for over 3 minutes (should always be 0); the NO_DRIVER_FOUND rate
- Payments PENDING for over 15 minutes; count of NEEDS_REVIEW
- A spike in socket reconnects per minute (a reconnect storm)
- 5xx rate over 1%; p95 latency of the accept endpoint over 500 ms
