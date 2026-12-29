# Decision Log — Taskerrr

**For:** the owner and AI agents. One row per decision, so nobody (human or AI) keeps re-arguing the same choice.

- **Accepted:** final. Only the owner can change it, by adding a new row that supersedes it.
- **Proposed:** a recommended default, waiting for the owner. AI agents may add Proposed rows, never Accepted ones.
- Answered questions from [QUESTIONS.md](QUESTIONS.md) land here as Accepted.

| ID    | Date       | Decision                                                                                                                                                         | Status              | Source / reason                                  |
| ----- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | ------------------------------------------------ |
| D-001 | 2026-12-18 | One shared PostgreSQL + PostGIS database for all four clients                                                                                                    | Accepted            | PDF p.1                                          |
| D-002 | 2026-12-18 | Redis for live positions, presence, offers, OTPs, caches and queues; it holds only data that is safe to lose                                                     | Accepted            | PDF p.1, p.6                                     |
| D-003 | 2026-12-18 | Backend: Node.js + Express + TypeScript, Socket.IO for live updates, BullMQ for jobs                                                                             | Accepted            | PDF p.1, p.7                                     |
| D-004 | 2026-12-18 | Mobile: React Native + Expo for the customer and driver apps                                                                                                     | Accepted            | PDF p.7                                          |
| D-005 | 2026-12-18 | Web: Next.js + Tailwind CSS for the customer website and admin dashboard                                                                                         | Accepted            | PDF p.7                                          |
| D-006 | 2026-12-18 | Defer MongoDB and a separate analytics database                                                                                                                  | Accepted            | PDF p.1                                          |
| D-007 | 2026-12-18 | Ride assignment by conditional UPDATE on rides + `one_active_ride_per_driver` partial unique index                                                               | Accepted            | PDF p.5                                          |
| D-008 | 2026-12-18 | Global lock order: users → rides → ride_requests → drivers → vehicles → coupons → payments → wallets                                                             | Superseded by D-031 | Required to avoid deadlocks (loop rules B1)      |
| D-009 | 2026-12-18 | Postgres is the source of truth for ride state and money; no network calls inside DB transactions                                                                | Accepted            | PDF p.5 ("commit before notifying")              |
| D-010 | 2026-12-18 | Monorepo with pnpm workspaces + Turborepo                                                                                                                        | Proposed            | Q34                                              |
| D-011 | 2026-12-18 | Drizzle ORM, with raw SQL for PostGIS                                                                                                                            | Proposed            | Q28                                              |
| D-012 | 2026-12-18 | Money stored as integer paise (BIGINT)                                                                                                                           | Proposed            | Q33                                              |
| D-013 | 2026-12-18 | Status columns are VARCHAR + CHECK, not Postgres ENUM (easier to change)                                                                                         | Proposed            | Plan §4.2                                        |
| D-014 | 2026-12-18 | Phone OTP login; JWT access token 15 min + rotating refresh token 30 days                                                                                        | Proposed            | Plan Phase 1                                     |
| D-015 | 2026-12-18 | Dispatch: 3 rounds (3/5/8 km), 5 drivers per round, 20 s offer window                                                                                            | Proposed            | Q17                                              |
| D-016 | 2026-12-18 | Driver cancellation re-searches at most 2 times, then the ride is cancelled                                                                                      | Proposed            | Q16                                              |
| D-017 | 2026-12-18 | Upfront fare, recalculated only past 20% deviation or a drop change                                                                                              | Proposed            | Q11                                              |
| D-018 | 2026-12-24 | Product name Taskerrr; first launch city **Mumbai**                                                                                                              | Accepted            | Owner, Q1 + Q3                                   |
| D-019 | 2026-12-24 | Build as a real product; legal and payout automation in Phase 14                                                                                                 | Accepted            | Owner, Q2                                        |
| D-020 | 2026-12-24 | Launch vehicle types: Bike, Auto, Mini cab. Sedan and SUV enabled later from admin                                                                               | Accepted            | Owner, Q4                                        |
| D-021 | 2026-12-24 | v1 includes scheduled rides, multi-stop, book for someone else, rentals, parcels                                                                                 | Accepted            | Owner, Q5                                        |
| D-022 | 2026-12-24 | Customer website: info + login + booking + history, after the mobile apps                                                                                        | Accepted            | Owner, Q6                                        |
| D-023 | 2026-12-24 | English UI with translation files (Hindi later)                                                                                                                  | Accepted            | Owner, Q7                                        |
| D-024 | 2026-12-24 | **Taskerrr Helper**: helpers do tasks for customers; the customer pays for products, the helper fee is based on time spent; tasks added at booking and later     | Accepted            | Owner, Q8                                        |
| D-025 | 2026-12-24 | All services share one `rides` table with `service_type` (RIDE, HELPER, PARCEL, RENTAL) and small child tables                                                   | Proposed            | V1_SERVICES.md                                   |
| D-026 | 2026-12-24 | New `SCHEDULED` ride state; dispatch starts 15 min before the scheduled time                                                                                     | Proposed            | Q55                                              |
| D-027 | 2026-12-24 | Helper item cost paid by the customer straight to the shop by UPI; Taskerrr never holds item money                                                               | Accepted            | Owner, Q41                                       |
| D-028 | 2026-12-24 | Helpers are existing approved bike drivers who switch on helper mode                                                                                             | Superseded by D-032 |
| D-029 | 2026-12-24 | Helper price is based on task time, distance and area traffic                                                                                                    | Accepted            | Owner, Q42 (formula: V1_SERVICES.md §1.3)        |
| D-030 | 2026-12-24 | A helper booking can carry goods only, or goods and the customer                                                                                                 | Accepted            | Owner, Q50                                       |
| D-031 | 2026-12-24 | Global lock order: users → rides → ride_stops → ride_tasks → task_purchases → parcel_details → ride_requests → drivers → vehicles → coupons → payments → wallets | Accepted            | Owner approved; loop rules B1                    |
| D-032 | 2026-12-24 | Helper mode is open to approved drivers of **any** vehicle type (bike, auto, mini cab); the customer picks the vehicle type                                      | Accepted            | Owner, Q64 ("any vehicle"), confirmed 2026-12-24 |
| D-033 | 2026-12-24 | Helper final fee uses actual task and travel minutes, with billed travel minutes capped at 1.5× the traffic estimate                                             | Accepted            | Owner, Q63                                       |
| D-034 | 2026-12-24 | Owner-approved additions to APP_PERMISSIONS.md §12 (Helper, Parcel receivers, booked-for passengers, scheduled, chat)                                            | Accepted            | Owner approved                                   |
| D-035 | 2026-12-24 | Cash-only shops: the helper pays cash and the customer reimburses through the app, capped at ₹500 per booking (v1)                                               | Accepted            | Owner, Q65                                       |
| D-036 | 2026-12-24 | TypeScript pinned to 6.0.x; move to 7 once typescript-eslint supports it | Proposed | Phase 0 (peer conflict with TS 7.1) |
| D-037 | 2026-12-24 | Relative imports use the `.ts` extension (`rewriteRelativeImportExtensions`) | Proposed | Phase 0 (Turbopack can't map `.js` to `.ts`) |
| D-038 | 2026-12-24 | Local Postgres is built from `postgres:18` + PGDG PostGIS (native arm64); host ports 55432 / 56379 | Proposed | Phase 0 (postgis/postgis is amd64-only; port 5433 already in use) |
| D-039 | 2026-12-24 | Dependency install scripts stay off (`allowBuilds` in pnpm-workspace.yaml) | Proposed | Phase 0 |
| D-040 | 2026-12-24 | Phase 0 talks to the database with plain `pg`; Drizzle (D-011) gets added with the first tables in Phase 1 | Proposed | Phase 0 |
| D-041 | 2026-12-24 | Refresh tokens rotate on every use; reuse of an old token revokes the whole family, except a repeat within 10 s (treated as a client retry, 409) | Proposed | Phase 1 |
| D-042 | 2026-12-24 | `users.full_name` is nullable until the profile is completed after the first OTP login (PDF says required); booking will require it | Proposed | Phase 1 |
| D-043 | 2026-12-24 | Shared mobile screens and session logic live in `packages/mobile-shared` | Proposed | Phase 1 |
| D-044 | 2026-12-24 | Drizzle wraps Postgres errors, so SQLSTATE is read through `pgErrorCode()` (also used by `withTransaction()` retries) | Accepted | Bug found in Phase 1 tests; required for loop rules B1 |
| D-045 | 2026-12-24 | Uploads go through a `StorageProvider` interface; a local, HMAC-signed provider serves dev and tests (refused in production) until S3 is approved | Proposed | Phase 2 |
| D-046 | 2026-12-24 | Approving a driver needs approved licence + profile photo; approving a vehicle needs approved RC + insurance (Q22 default) | Proposed | Phase 2 |
| D-047 | 2026-12-24 | `audit_logs` is append-only at database level (trigger refuses UPDATE/DELETE) | Accepted | AI rule R-26 |
| D-048 | 2026-12-24 | Admin web keeps the refresh token in sessionStorage (cleared with the tab), access token in memory; httpOnly cookies later (Phase 14) | Proposed | Phase 2 |
| D-049 | 2026-12-24 | Driver documents are photographed with expo-image-picker (camera or gallery, JPEG/PNG); PDF upload later if needed | Proposed | Phase 2 |
| D-050 | 2026-12-24 | When zones overlap, the smallest active zone containing the point decides pricing | Proposed | Phase 3 |
| D-051 | 2026-12-24 | Quotes live in Redis for 10 minutes and bookings may only use a stored quote; coupons are only previewed at quote time and redeemed at booking | Proposed | Phase 3 |
| D-052 | 2026-12-24 | Integration tests empty the taskerrr_test data tables at the start of each run | Accepted | Deterministic tests (R-72) |
| D-053 | 2026-12-24 | Signed storage links compare the exact base64url signature text (one valid spelling) | Accepted | Found via a flaky test in Phase 4 |
| D-054 | 2026-12-24 | A customer-cancelled ride gives its coupon back | Proposed | Q71 |
| D-055 | 2026-12-24 | Drivers are offered and paid the full fare; coupon discounts are Taskerrr's cost | Proposed | Q72 |
| D-056 | 2026-12-25 | Realtime messages go through Redis pub/sub; each API process relays them to its Socket.IO clients (no new dependency) | Proposed | Phase 4 |
| D-057 | 2026-12-25 | Driver location during a ride is sent to the customer's `user:` room (same access as a ride room, simpler) | Proposed | Phase 4 |
| D-058 | 2026-12-25 | Location ordering compares only the phone's own timestamps; going online stores no device time | Accepted | Bug found in Phase 4 tests (clock skew would drop all updates) |
| D-059 | 2026-12-25 | BullMQ job ids use '-' (`timeout-{ride}-{round}`) because BullMQ 6 rejects ':' | Accepted | Loop rules B3 wording updated with owner approval (2026-12-25) |
| D-060 | 2026-12-25 | Each dispatch round skips drivers already offered the ride before picking the nearest N | Accepted | Bug found in Phase 4 (round 2 could be filled by round 1's drivers) |
| D-061 | 2026-12-25 | Until maps (Q70): pickup is the phone's current location, drop is a saved place, and places are saved from where the phone is | Proposed | Phase 4 apps |
| D-062 | 2026-12-25 | Driver location is shared while the app is open; background sharing waits for a development build (Q73) | Proposed | Phase 4 apps |
| D-063 | 2026-12-26 | The ride OTP is derived (HMAC of ride id + version) so the customer can always re-read it; only its hash is stored; admin regenerate bumps the version | Proposed | Phase 5 |
| D-064 | 2026-12-26 | Dispatch jobs carry a cycle (= reassignment_count), so a re-search after a driver cancel gets fresh job ids and old timers are ignored | Accepted | Required by Q16 re-search; loop rules B3 wording updated with owner approval (2026-12-26) |
| D-065 | 2026-12-26 | Overlapping zones of equal size resolve oldest-first | Accepted | Found via an order-dependent test in Phase 5 |
| D-066 | 2026-12-26 | A fare rule that priced a ride is never edited; admins create a new rule (the final fare re-uses the old rule's rates) | Proposed | Phase 5; Phase 8 admin must enforce |
| D-067 | 2026-12-26 | Without enough GPS points, the final fare uses the estimated distance (never charge for distance we can't see) | Proposed | Phase 5 |
| D-068 | 2026-12-26 | Up to 3 emergency contacts per person; SOS texts all of them once per alert, with a share-trip link | Proposed | Q23 default; the count is my pick |
| D-069 | 2026-12-26 | Share-trip links are stateless signed tokens (12 h max) that also stop when the ride ends; no phone numbers are shown | Proposed | Phase 5 |
| D-070 | 2026-12-26 | Until maps (Q70), the share page links to OpenStreetMap for the driver's position | Proposed | Phase 5 |
| D-071 | 2026-12-27 | Payments go through a PaymentGateway interface: FakeGateway for dev/test (refused in production), Razorpay over its REST API (no SDK dependency) | Proposed | Phase 6 |
| D-072 | 2026-12-27 | A webhook or checkout result changes a payment only while it is PENDING and the amount matches; a mismatch goes to NEEDS_REVIEW | Accepted | Loop rules B5, C |
| D-073 | 2026-12-27 | Cash rides are marked paid when the driver confirms "cash collected"; the cash is recorded against the driver's earnings | Proposed | Phase 6 |
| D-074 | 2026-12-27 | Commission is a per-zone, per-vehicle percentage on the fare rule (0% until the owner sets it) | Proposed | Q9 default, Q74 |
| D-075 | 2026-12-27 | The wallet is closed-loop (spend on Taskerrr only, no withdrawals); balance and ledger change in one transaction, the ledger is append-only and a CHECK keeps the balance ≥ 0 | Proposed | Q76 default; loop rules C |
| D-076 | 2026-12-27 | v1 refunds go to the customer's wallet as new ledger rows; refunds to the original UPI/card come with live Razorpay | Proposed | Q75, Q76 |
| D-077 | 2026-12-27 | WALLET rides are charged automatically after completion; a short balance leaves the ride unpaid (Q21 blocks the next booking) | Proposed | Q77 default |
| D-078 | 2026-12-27 | A payout settles all of a driver's unsettled earnings at once; amount = net earnings − cash kept (can be negative: the driver owes Taskerrr); recorded by an admin with the bank reference and audited | Proposed | Q25 default |
| D-079 | 2026-12-27 | If an online payment succeeds after the ride was already paid another way, it goes to NEEDS_REVIEW for a refund, never a second SUCCESS | Proposed | Phase 6 |
| D-080 | 2026-12-28 | The driver's average rating is stored on `drivers` and updated in the rating transaction; a customer's rating is computed from `ratings` when needed (no new columns on `users` without owner approval) | Proposed | Plan §4.4 item 10 asks for columns on users: altering users is YELLOW |
| D-081 | 2026-12-28 | Ratings are never edited or deleted; an admin can only hide an abusive comment (audited) and the score still counts | Proposed | APP_PERMISSIONS.md §5 |
| D-082 | 2026-12-28 | Ride history uses keyset pagination (opaque cursor of exact request time + id), at most 50 a page | Proposed | Loop rules B7 |
| D-083 | 2026-12-28 | Notifications: one row per key event (unique event key, so a repeat adds no row and no push), kept per app (CUSTOMER/DRIVER), only the read flag may change (trigger). Push is sent right after commit, once, when the row is new; the provider does its own retries (no BullMQ job, so retries aren't nested) | Proposed | Loop rules B4, B5 |
| D-084 | 2026-12-29 | Support replies live in `support_ticket_messages` (append-only); admins appear to users only as "Taskerrr support", never by name. Admin replies, assignments and status changes are audited | Proposed | APP_PERMISSIONS.md §8 |
| D-085 | 2026-12-29 | Chat: a conversation is one ride with one driver; an admin removal is a new row in `chat_message_removals` (both tables append-only); the socket only nudges (`chat:message` with ids, no text) and apps read the chat over REST | Proposed | APP_PERMISSIONS.md §12.6, R-26, R-53 |
