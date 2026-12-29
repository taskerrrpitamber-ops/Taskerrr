# Taskerrr — Implementation Plan

> **Status:** Draft v0.1 · 2026-12-18 · based on `Ride_Booking_Database_Design.pdf` (7 pages)
> **(default)** marks my assumption until you answer the matching question in [QUESTIONS.md](QUESTIONS.md).
> **Updated 2026-12-24:** pilot city is **Mumbai**; v1 includes Taskerrr Helper, parcels, rentals, scheduled, multi-stop and book-for-someone-else. Their design is in [V1_SERVICES.md](V1_SERVICES.md).
> This plan is meant to change. Record new decisions in [DECISIONS.md](DECISIONS.md) and update the affected phase here.

## Contents

1. What we are building
2. Architecture
3. Repository layout and backend modules
4. Data model: PDF tables, fixes, additions
5. Core flows: state machine, dispatch, accept race, live location, fares, payments
6. Build phases (0–15)
7. Testing strategy
8. Pre-pilot checklist
9. Where your own changes fit
10. Risks

---

## 1. What we are building

| Client           | Used by                                                             | Tech                   |
| ---------------- | ------------------------------------------------------------------- | ---------------------- |
| Customer app     | Riders: book, track, pay, rate                                      | React Native + Expo    |
| Driver app       | Drivers: onboard, go online, accept offers, run trips, see earnings | React Native + Expo    |
| Customer website | Info pages, login, booking from a browser, ride history             | Next.js + Tailwind CSS |
| Admin dashboard  | Ops: verification, live rides, pricing, coupons, support, refunds   | Next.js + Tailwind CSS |

**v1 services (Mumbai launch):** rides, **Taskerrr Helper** (a helper does tasks such as buy-and-bring, billed by time spent), parcels and rentals. Scheduling, multi-stop and book-for-someone-else work across all of them. Details: [V1_SERVICES.md](V1_SERVICES.md).

All four clients talk **only** to one backend: Node.js + Express + TypeScript, with Socket.IO for live updates.

**Already decided by the PDF (kept as-is):** one PostgreSQL + PostGIS database for everything; Redis for live dispatch; private file storage for photos and documents; BullMQ for background jobs; Razorpay, Firebase Cloud Messaging (FCM), and Google Maps or Mapbox as integrations; MongoDB and a separate analytics database deferred.

## 2. Architecture

```
  Customer app     Driver app     Customer website     Admin dashboard
        \              |                 |                   /
         +-------------+---- HTTPS REST /api/v1 + Socket.IO -+
                                   |
                 Backend API (Express modules + Socket.IO)
                 Workers (BullMQ: dispatch timers, cleanup, payments)
                  /                |                     \
   PostgreSQL + PostGIS          Redis               S3 (private bucket)
   (source of truth)        (live, disposable)
                  \
        External: Maps/routing · Razorpay · FCM push · SMS OTP
```

**Principles**

- **Postgres is the source of truth** for rides, money and accounts. Redis holds only data we can lose and rebuild: positions, presence, offers, OTPs, caches, queues.
- **The server decides** prices, driver assignment and ride status. Clients display what the server says.
- **Every external service sits behind an interface** with a fake version for development and tests (fake SMS prints the OTP in logs, fake payments succeed instantly).
- **One modular backend first** (a "modular monolith"). Split services only when measured load says so (PDF, page 7).

## 3. Repository layout and backend modules

```
taskerrr/
├─ apps/
│  ├─ customer-mobile/        Expo (React Native)
│  ├─ driver-mobile/          Expo (React Native)
│  ├─ customer-web/           Next.js
│  └─ admin-dashboard/        Next.js
├─ backend/
│  ├─ src/
│  │  ├─ config/              env (validated), postgres, redis, socket, auth, limits.ts
│  │  ├─ modules/             one folder per business area (table below)
│  │  ├─ realtime/            Socket.IO auth, rooms, typed emitters
│  │  ├─ workers/             BullMQ processors and schedulers
│  │  └─ shared/              errors, logger, withTransaction(), middleware
│  ├─ migrations/             forward-only SQL migrations
│  └─ tests/                  integration + concurrency tests
├─ packages/
│  ├─ shared-types/           enums, status lists, API + socket event types, error codes
│  ├─ validation/             zod schemas shared by backend and clients
│  └─ api-client/             typed client used by all 4 apps
├─ infra/docker-compose.yml   PostGIS + Redis for local development
└─ docs/
```

Tooling (default): pnpm workspaces + Turborepo, TypeScript strict, ESLint + Prettier, Vitest, GitHub Actions.

Each module has the same shape: `routes → controller → service → repository`, plus `schemas.ts`, `policies.ts` (permissions), `events.ts` and `*.test.ts`. A module owns its tables; other modules call its service, never its tables.

| Module        | Owns                                                    | Phase |
| ------------- | ------------------------------------------------------- | ----- |
| auth          | user_roles, auth_sessions, OTP keys (Redis)             | 1     |
| users         | users, saved_locations, user_devices                    | 1     |
| drivers       | drivers, vehicles, driver_documents                     | 2     |
| catalog       | vehicle_types, service_areas                            | 2     |
| audit         | audit_logs                                              | 2     |
| pricing       | fare_rules, coupons, coupon_redemptions, quotes (Redis) | 3     |
| rides         | rides, ride_status_history, the ride state machine      | 4     |
| dispatch      | ride_requests, driver presence and GEO sets (Redis)     | 4     |
| tracking      | live location (Redis), streaming to customers           | 4–5   |
| safety        | emergency_contacts, sos_events                          | 5     |
| payments      | payments, payment_events                                | 6     |
| wallets       | wallets, wallet_transactions                            | 6     |
| earnings      | driver_earnings, payouts                                | 6     |
| ratings       | ratings                                                 | 7     |
| notifications | notifications, FCM sending                              | 7     |
| support       | support_tickets                                         | 7     |

---

## 4. Data model

### 4.1 The 18 tables from the PDF (kept)

| #   | Table               | Purpose                                                            | PDF page |
| --- | ------------------- | ------------------------------------------------------------------ | -------- |
| 01  | users               | accounts; phone unique, email optional unique                      | 2        |
| 02  | user_roles          | (user_id, role) composite PK; CUSTOMER, DRIVER, ADMIN              | 2        |
| 03  | drivers             | driver profile, verification and availability status               | 2        |
| 04  | vehicle_types       | bike, auto, mini cab, sedan, SUV                                   | 2        |
| 05  | vehicles            | a driver's vehicles; registration number unique                    | 2        |
| 06  | driver_documents    | licence, insurance, RC; private storage keys                       | 2        |
| 07  | rides               | one row per booking, kept even if no driver accepts                | 3        |
| 08  | ride_requests       | one offer per candidate driver                                     | 3        |
| 09  | ride_status_history | every status change                                                | 3        |
| 10  | payments            | payment attempts; gateway ids and idempotency key unique           | 4        |
| 11  | wallets             | one per user                                                       | 4        |
| 12  | wallet_transactions | immutable ledger entries                                           | 4        |
| 13  | ratings             | one per reviewer per ride                                          | 4        |
| 14  | saved_locations     | Home, Office, College                                              | 4        |
| 15  | fare_rules          | base, per km, per minute, minimum, surge per vehicle type and city | 4        |
| 16  | coupons             | discount codes                                                     | 4        |
| 17  | notifications       | in-app notification list                                           | 4        |
| 18  | support_tickets     | open → in progress → resolved                                      | 4        |

### 4.2 Fixes and clarifications to the PDF

1. **Money as integer paise (default, Q33).** The PDF allows DECIMAL or paise "consistently". Choose paise (`BIGINT`): JavaScript can't hold decimal money exactly, and the Postgres driver returns DECIMAL as strings. Columns are named `*_paise` (`estimated_fare_paise`, `amount_paise`, `balance_paise`).
2. **Complete status lists**, stored as `VARCHAR` + `CHECK` constraint and defined once in `packages/shared-types`:
   - Ride: see §5.1.
   - Offer (`ride_requests.status`): `PENDING, ACCEPTED, DECLINED, EXPIRED, WITHDRAWN`.
   - Payment: `PENDING, SUCCESS, FAILED, REFUNDED, PARTIALLY_REFUNDED, NEEDS_REVIEW`.
   - Driver / vehicle verification: `PENDING, APPROVED, REJECTED`. Documents add `EXPIRED`.
   - Driver availability: `OFFLINE, AVAILABLE, BUSY`.
3. **One active ride per customer.** The PDF stops a driver from holding two active rides. A matching index stops a customer from double-booking through double taps or network retries (§4.4).
4. **Driver availability lives in two places, so define who owns what.** `drivers.availability_status` (Postgres) holds intent and assignment. The Redis status key plus heartbeat holds liveness. A driver receives offers only when **both** say available.
5. **Active vehicle.** A driver can register several vehicles (PDF), but Redis GEO sets are split by vehicle type. Add `drivers.active_vehicle_id`, chosen when going online.
6. **A driver never receives their own ride request.** The PDF lets a driver book rides with the same account, so dispatch excludes the driver whose `user_id` is the ride's `customer_id`.
7. **ride_requests constraints:** `UNIQUE (ride_id, driver_id)` (the same ride is never offered twice to one driver), at most one `PENDING` offer per driver, and a `round_no` column.
8. **Extra columns on rides:** `status_version INT` (orders socket events and guards updates), `search_round SMALLINT`, `reassignment_count SMALLINT`, `idempotency_key UNIQUE`, `service_area_id`, `fare_breakdown JSONB` (lets support explain the price), `route_polyline TEXT`, `otp_attempts SMALLINT`, and `service_type` defaulting to `'RIDE'` (Q1).
9. **ride_status_history gets a `reason` column**, so driver cancellations that restart the search are recorded.
10. **Ratings:** keep `rating_count` next to `average_rating` on drivers. Add both columns to users for two-way ratings (Q20). Update them in the same transaction as the rating insert.
11. **Wallet safety:** `CHECK (balance_paise >= 0)`, and lock the wallet row with `SELECT … FOR UPDATE` before a debit.
12. **Coupons:** add `used_count` and `per_user_limit`, and record each use in `coupon_redemptions`. The PDF has `usage_limit` but nowhere to count usage.
13. **fare_rules.city becomes `service_area_id`**, with only one active rule per service area and vehicle type.
14. **Account deletion:** add `users.deleted_at` and anonymize personal data. App stores require in-app account deletion, and India's DPDP Act expects it.
15. **Document expiry:** a daily job sets documents past `expiry_date` to `EXPIRED`. An expired required document blocks going online.

### 4.3 Tables to add

| #   | Table                      | Why                                                                                  | Phase |
| --- | -------------------------- | ------------------------------------------------------------------------------------ | ----- |
| 19  | service_areas              | City boundary polygons (PostGIS) for geofencing and per-area pricing                 | 2     |
| 20  | auth_sessions              | Hashed refresh tokens per device; logout and revoke                                  | 1     |
| 21  | user_devices               | FCM push tokens. The PDF sends push notifications but has nowhere to store tokens    | 1     |
| 22  | coupon_redemptions         | Counts coupon use per user and ride                                                  | 3     |
| 23  | payment_events             | Raw gateway webhooks with a unique event id, so repeats are ignored                  | 6     |
| 24  | driver_earnings            | Per-ride gross, commission and net. The PDF says to add this before live settlements | 6     |
| 25  | payouts                    | Money paid out to drivers                                                            | 6     |
| 26  | audit_logs                 | Every admin write: who, what, before and after                                       | 2     |
| 27  | emergency_contacts         | For SOS and trip sharing                                                             | 5     |
| 28  | sos_events                 | SOS raised during a ride                                                             | 5     |
| 29  | chat_messages              | In-app chat with photos per booking (append-only)                                    | 7     |
| 30  | ride_stops                 | Ordered stops for multi-stop, parcels and helper task places                         | 8     |
| 31  | service_area_vehicle_types | Which vehicle types may run in which zone (Mumbai autos, Q60)                        | 8     |
| 32  | parcel_details             | Parcel category, weight, photo, receiver's delivery OTP                              | 9     |
| 33  | ride_tasks                 | Helper tasks: type, instructions, spend limit, timer, status                         | 10    |
| 34  | task_purchases             | Item cost paid to shops (not Taskerrr revenue)                                       | 10    |
| 35  | rental_packages            | Hour/km packages per zone and vehicle type                                           | 11    |

New columns for v1 services: `rides.scheduled_at`, `rides.passenger_name`, `rides.passenger_phone`, `rides.rental_package_id`, `drivers.is_helper_enabled`, `drivers.helper_verification_status`. Full column lists: [V1_SERVICES.md](V1_SERVICES.md).

### 4.4 Indexes and constraints that protect correctness

```sql
-- From the PDF: a driver can hold only one active ride
CREATE UNIQUE INDEX one_active_ride_per_driver ON rides(driver_id)
  WHERE ride_status IN ('ACCEPTED','DRIVER_ARRIVING','DRIVER_ARRIVED','OTP_VERIFIED','IN_PROGRESS');

-- Added: a customer can hold only one active ride
CREATE UNIQUE INDEX one_active_ride_per_customer ON rides(customer_id)
  WHERE ride_status IN ('REQUESTED','SEARCHING','ACCEPTED','DRIVER_ARRIVING',
                        'DRIVER_ARRIVED','OTP_VERIFIED','IN_PROGRESS');

-- Added: one offer per driver per ride, and one pending offer per driver
ALTER TABLE ride_requests ADD CONSTRAINT ride_requests_ride_driver_uq UNIQUE (ride_id, driver_id);
CREATE UNIQUE INDEX one_pending_offer_per_driver ON ride_requests(driver_id) WHERE status = 'PENDING';

-- Spatial indexes
CREATE INDEX rides_pickup_gix          ON rides USING GIST (pickup_location);
CREATE INDEX service_areas_boundary_gix ON service_areas USING GIST (boundary);

-- Money safety
ALTER TABLE wallets ADD CONSTRAINT wallet_balance_non_negative CHECK (balance_paise >= 0);
-- Also unique: payments.gateway_payment_id, payments.idempotency_key,
-- wallet_transactions.idempotency_key, payment_events.gateway_event_id,
-- ratings (ride_id, reviewer_id), fare_rules (service_area_id, vehicle_type_id) WHERE is_active
```

---

## 5. Core flows

### 5.1 Ride state machine

```
REQUESTED → SEARCHING → ACCEPTED → DRIVER_ARRIVING → DRIVER_ARRIVED → OTP_VERIFIED → IN_PROGRESS → COMPLETED
                │           │              │                 │
                │           └──────────────┴─────────────────┴──→ SEARCHING   (driver cancelled; at most 2 times)
                ├──→ NO_DRIVER_FOUND
                └──→ CANCELLED   (see the table for who can cancel from which state)
```

| From                                      | To              | Who                            | Condition                                                                                             |
| ----------------------------------------- | --------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| REQUESTED                                 | SEARCHING       | system                         | ride saved; pickup inside an active service area                                                      |
| REQUESTED, SEARCHING                      | CANCELLED       | customer, admin                | —                                                                                                     |
| SEARCHING                                 | ACCEPTED        | driver                         | valid, unexpired offer; accept transaction in §5.3                                                    |
| SEARCHING                                 | NO_DRIVER_FOUND | system                         | all search rounds used, or the watchdog finds it stuck for 3 minutes                                  |
| ACCEPTED                                  | DRIVER_ARRIVING | driver                         | taps "Start pickup"                                                                                   |
| DRIVER_ARRIVING                           | DRIVER_ARRIVED  | driver                         | within 200 m of pickup (GPS tolerance, default)                                                       |
| DRIVER_ARRIVED                            | OTP_VERIFIED    | driver                         | correct ride OTP; at most 5 attempts                                                                  |
| OTP_VERIFIED                              | IN_PROGRESS     | system                         | immediately, in the same command                                                                      |
| IN_PROGRESS                               | COMPLETED       | driver, admin                  | final fare calculated                                                                                 |
| ACCEPTED, DRIVER_ARRIVING, DRIVER_ARRIVED | CANCELLED       | customer, admin                | reason required                                                                                       |
| DRIVER_ARRIVED                            | CANCELLED       | driver                         | only with reason `CUSTOMER_NO_SHOW`, after 5 minutes of waiting                                       |
| ACCEPTED, DRIVER_ARRIVING, DRIVER_ARRIVED | SEARCHING       | system, after a driver cancels | `reassignment_count < 2`; previous drivers excluded. At the limit, the ride becomes CANCELLED instead |
| IN_PROGRESS                               | CANCELLED       | admin only                     | emergency or SOS; reason required                                                                     |

**v1 additions:** a `SCHEDULED` start state (SCHEDULED → SEARCHING at `scheduled_at − 15 min`; SCHEDULED → CANCELLED), plus per-service rules for Parcel and Helper. See [V1_SERVICES.md](V1_SERVICES.md) §7. `SCHEDULED` doesn't count as an active ride.

**Terminal states:** `COMPLETED`, `CANCELLED`, `NO_DRIVER_FOUND`. No ride ever leaves them. Retrying means creating a new ride.
Every transition goes through `rides/state-machine.ts`: one conditional `UPDATE … WHERE ride_status = <expected>`, `status_version + 1`, and one history row.

### 5.2 Booking and dispatch

1. **Quote.** `POST /api/v1/quotes {pickup, drop}`. The server gets road distance and duration from the maps provider, applies fare rules per vehicle type, and stores the quote in Redis (`quote:{id}`, 10 minutes). It returns a `quoteId` with a fare for each vehicle type.
2. **Book.** `POST /api/v1/rides {quoteId, vehicleTypeId, paymentMethod, couponCode?}` with an `Idempotency-Key` header. The server checks permissions, the service area, that the quote belongs to this user and hasn't expired, that the customer has no active ride and no unpaid dues (Q21), and the coupon. In one transaction it inserts the ride and moves REQUESTED → SEARCHING with round 1. **After commit**, it starts dispatch round 1.
3. **Dispatch round n** (defaults, Q17: 3 rounds at **3 / 5 / 8 km**, **5 drivers** per round, **20-second** offer window):
   - `GEOSEARCH drivers:geo:{city}:{vehicleType} FROMLONLAT lng lat BYRADIUS r KM ASC COUNT 20 WITHDIST`
   - Keep only drivers whose Redis status is AVAILABLE with a heartbeat under 15 seconds old, who have no live offer, who haven't been offered this ride before, and who aren't the customer. Then confirm in Postgres: APPROVED, not blocked, active vehicle of the right type, no active ride.
   - In one short transaction (ride row locked first), insert up to 5 offers **sorted by driver_id**, using `ON CONFLICT DO NOTHING` (a driver who conflicts is skipped this round).
   - After commit: set `driver:{id}:offer` in Redis for 20 seconds, send the offer by socket and FCM, and schedule BullMQ job `dispatch:{rideId}:round:{n}` to run in 21 seconds.
4. **Round timer fires.** If the ride is no longer `SEARCHING` or `search_round ≠ n`, do nothing (a stale timer is harmless). Otherwise expire that round's pending offers and start round n+1. After the last round, set the ride to NO_DRIVER_FOUND and notify the customer.
5. **Driver declines.** The offer becomes DECLINED. If every offer in the round has been answered, start the next round early.
6. **Driver accepts:** §5.3.

### 5.3 Accepting an offer (the race the PDF warns about)

Five drivers may tap Accept within the same 100 ms. Exactly one must win, nobody may deadlock, and the losers get a clean "ride taken" answer. **The ride row is always locked first.**

```sql
BEGIN;
-- 1) Lock and assign the ride. Only succeeds if still open AND this driver holds a live offer.
UPDATE rides
SET driver_id = $driver, vehicle_id = $vehicle, ride_status = 'ACCEPTED',
    accepted_at = NOW(), status_version = status_version + 1
WHERE id = $ride
  AND driver_id IS NULL
  AND ride_status = 'SEARCHING'
  AND EXISTS (SELECT 1 FROM ride_requests
              WHERE ride_id = $ride AND driver_id = $driver
                AND status = 'PENDING' AND expires_at > NOW())
RETURNING id, status_version;
--   0 rows                                → ROLLBACK, 409 RIDE_NOT_AVAILABLE
--   unique violation (one_active_ride...) → ROLLBACK, 409 DRIVER_BUSY (do not retry)

-- 2) Offers of this ride (safe: we already hold the ride lock)
UPDATE ride_requests SET status = 'ACCEPTED',  responded_at = NOW()
 WHERE ride_id = $ride AND driver_id = $driver AND status = 'PENDING';
UPDATE ride_requests SET status = 'WITHDRAWN', responded_at = NOW()
 WHERE ride_id = $ride AND status = 'PENDING';

-- 3) Driver
UPDATE drivers SET availability_status = 'BUSY', updated_at = NOW() WHERE id = $driver;

-- 4) History (append-only)
INSERT INTO ride_status_history (ride_id, previous_status, new_status, changed_by, created_at)
VALUES ($ride, 'SEARCHING', 'ACCEPTED', $driverUserId, NOW());
COMMIT;
-- After commit, never inside: set the Redis driver status to BUSY, clear offer keys,
-- emit ride:status to the customer, emit ride:offer_withdrawn to the losing drivers, cancel the round timer.
```

Why the order matters: if the offer row were locked before the ride row, two accepting drivers could each hold one lock and wait for the other's, which is a deadlock. Locking the ride first makes the second driver wait, then see `driver_id IS NOT NULL` and get 0 rows. See [LOOP_AND_DEADLOCK_RULES.md](ai/LOOP_AND_DEADLOCK_RULES.md) §B1.

### 5.4 Live location

- The driver app sends `{lat, lng, heading, speed, accuracy, ts}` every **3 seconds** over the socket, with HTTP as a fallback. The driver app needs **background location**: a foreground service on Android, plus Play Store and App Store declarations.
- The server drops updates that are older than the last accepted one, have poor accuracy, or jump at an impossible speed (over 150 km/h). It writes only to Redis: GEOADD, the location hash, the `lastseen` sorted set and the status key.
- If the driver has an active ride, the server emits to room `ride:{rideId}` at most every 2 seconds. During IN_PROGRESS it appends points to `ride:{rideId}:path`, which gives the actual distance at completion.
- **Postgres is not written on every update.** At completion, the encoded path and distance are saved on the ride.
- A cleanup job runs every 30 seconds: drivers in `drivers:lastseen:{city}` older than 30 seconds are removed from the GEO sets (PDF: "remove stale members").
- Load: 10,000 drivers every 3 seconds is about 3,333 updates per second (PDF). Load-test this in Phase 14.

| Redis key                                 | Type                     | Lifetime               | Source |
| ----------------------------------------- | ------------------------ | ---------------------- | ------ |
| `drivers:geo:{city}:{vehicleType}`        | GEO                      | cleaned by job         | PDF    |
| `drivers:lastseen:{city}`                 | ZSET (score = timestamp) | cleaned by job         | added  |
| `driver:{id}:location`                    | HASH                     | 30 s                   | PDF    |
| `driver:{id}:status`                      | STRING                   | 30 s                   | PDF    |
| `driver:{id}:socket`                      | STRING                   | refreshed on heartbeat | PDF    |
| `driver:{id}:offer`                       | STRING                   | 20 s (offer window)    | added  |
| `ride:{id}:request` / `ride:{id}:drivers` | HASH / SET               | 60 s                   | PDF    |
| `ride:{id}:path`                          | LIST                     | until completion + 1 h | added  |
| `quote:{id}`                              | HASH                     | 10 min                 | added  |
| `otp:login:{id}`                          | STRING, hashed           | 5 min                  | PDF    |
| `session:{id}`                            | STRING                   | session policy         | PDF    |
| `fare:{city}:{vehicleType}`               | HASH                     | 1 h                    | PDF    |
| `rate:{scope}:{id}`                       | counter                  | window length          | added  |

### 5.5 Fares

```ts
// Money in paise, distance in metres, time in seconds. Surge in basis points (1.0x = 10_000).
export function calculateFarePaise(rule: FareRule, distanceM: number, durationS: number): number {
  const distance = Math.round((distanceM * rule.perKmPaise) / 1000);
  const time = Math.round((durationS * rule.perMinutePaise) / 60);
  const subtotal = rule.baseFarePaise + distance + time;
  const surged = Math.round((subtotal * rule.surgeBps) / 10_000);
  const fare = Math.max(rule.minimumFarePaise, surged);
  return Math.round(fare / 100) * 100; // nearest whole rupee, half up (Q13)
}
// PDF example: bike, 10 km, 20 min → 2000 + 7000 + 2000 = 11000 paise = ₹110 ✓
```

- Discounts apply **after** surge and minimum fare. The discount is capped by the coupon's `maximum_discount`.
- Store the quote, the final fare and `fare_breakdown`, so support can explain any difference (PDF).
- Final price (default, Q11): charge the upfront quote. Recalculate from actual distance and time only if either exceeds the estimate by more than 20%, or the drop location changes.
- Seed fares come from the PDF (bike ₹20 + ₹7/km + ₹1/min, auto, mini cab, sedan) and are editable in admin.

### 5.6 Payments and wallet

- **Ride completion and payment are separate events** (PDF). A ride is COMPLETED even if the payment is still pending.
- **Cash:** the driver taps "Cash collected", which creates a SUCCESS payment with method CASH.
- **Online (UPI or card through Razorpay):**
  1. Create the gateway order **outside** any database transaction, then insert a PENDING payment.
  2. The client completes checkout.
  3. The webhook arrives. Verify its signature, then insert into `payment_events` with `ON CONFLICT DO NOTHING`. If nothing was inserted, it's a repeat: return 200.
  4. Otherwise update the payment from PENDING to SUCCESS or FAILED with a conditional update.
     The client's callback is only a hint; the webhook and the gateway's verify API are the truth.
- **Reconciliation job:** payments still PENDING are checked against the gateway at 5, 15 and 60 minutes. After that they become NEEDS_REVIEW for an admin.
- **Wallet:** a top-up is an online payment followed by a credit entry. Paying for a ride from the wallet is one transaction: lock the wallet row, check the balance, insert a debit with `balance_after`, update the balance. A refund is a new credit entry; old entries are never edited.
- **Driver earnings:** one row per completed ride with gross fare, commission (Q9) and net. Payouts are weekly by default (Q25).

---

## 6. Build phases

Each phase ends with something you can demo. With more than one developer, mobile screens for the next phase can start against mock data (types from `packages/shared-types`) while the backend finishes the current phase.

### Phase 0 — Foundation and tooling

- [x] Monorepo (pnpm + Turborepo), TypeScript strict, ESLint, Prettier, a pre-commit hook
- [x] `infra/docker-compose.yml`: `postgis/postgis` + `redis`; `.env.example`; env validated with zod at startup
- [x] Backend skeleton: Express, pino logger with request id, error handler, `/health` and `/ready`, `withTransaction()` helper with deadlock retry, migration runner, Socket.IO with JWT handshake, BullMQ connection
- [x] `packages/shared-types` (status lists, transitions, error codes) and `packages/validation`
- [x] Vitest against real Postgres and Redis; GitHub Actions running typecheck, lint and tests
- [ ] Expo apps and Next.js apps created as empty shells that call `/health`

**Done when:** one command starts the database, Redis and the backend; CI is green; all four apps show "API OK".

### Phase 1 — Accounts and login

- [x] Tables: users, user_roles, auth_sessions, user_devices, saved_locations
- [x] Phone OTP login behind an `SmsProvider` interface (the dev fake prints the OTP). OTPs are hashed with a 5-minute expiry, and sends and attempts are rate-limited
- [x] JWT access token (15 minutes) plus a rotating refresh token (30 days, stored hashed); logout and revoke
- [x] Role and permission middleware from [APP_PERMISSIONS.md](APP_PERMISSIONS.md); admin seed script
- [x] Profile, saved places, push token registration, account deletion
- [ ] Apps: login, profile and saved places screens in both mobile apps

**Done when:** a customer and a driver can log in on real phones; permission tests pass; OTP limits are tested.

### Phase 2 — Driver onboarding and verification

- [x] Tables: drivers, vehicle_types (seeded), vehicles, driver_documents, service_areas, audit_logs
- [ ] Uploads: the backend issues a presigned upload URL to a private bucket and stores only `storage_key`. Admins view files through presigned URLs that expire in 5 minutes
- [x] Verification: PENDING → APPROVED or REJECTED with a reason; a daily document-expiry job
- [ ] Driver app: onboarding wizard (profile → vehicle → documents → "under review" screen)
- [ ] Admin (first screens): login, verification queue, document viewer, approve or reject, audit log entries

**Done when:** a new driver registers, uploads documents and gets approved by an admin, and cannot go online before approval.

### Phase 3 — Maps, quotes and fares

- [x] Tables: fare_rules (seeded from the PDF), coupons, coupon_redemptions
- [ ] `MapsProvider` interface: place autocomplete proxy, geocoding, route distance and duration (cached briefly)
- [x] `POST /quotes` (server-side fares, quote stored in Redis); coupon validation
- [ ] Customer app: map home screen, pickup and drop search, saved places, vehicle list with fares

**Done when:** fare unit tests reproduce the PDF's ₹110 example; a booking can only use a server-stored quote.

### Phase 4 — Booking and dispatch (the core)

- [x] Tables: rides, ride_requests, ride_status_history, plus every index in §4.4
- [x] Ride state machine module (§5.1) with table-driven tests
- [x] Driver presence: go online or offline (choosing the active vehicle), heartbeat and location into Redis, stale-driver cleanup job
- [x] Dispatcher (§5.2): rounds, offers, BullMQ round timers, decline, accept transaction (§5.3), post-commit notifications
- [x] Socket events: `ride:offer`, `ride:offer_withdrawn`, `ride:status`, `driver:location`; REST `GET /rides/active` for resync
- [x] Customer cancels while searching; stuck-ride watchdog
- [ ] Driver app: online toggle, background location, offer card with countdown, accept and decline
- [ ] Customer app: "searching" screen, "driver assigned" screen

**Done when:** 5 drivers accepting one ride at the same moment always gives exactly 1 winner, over 1,000 runs, with no deadlock errors; NO_DRIVER_FOUND appears after the last round; killing and reopening either app restores the correct screen.

### Phase 5 — Trip execution and safety

- [x] Arriving and arrived (200 m check), ride OTP (generated at accept, hashed, 5 attempts), start, complete with actual distance and duration, final fare
- [x] Cancellation rules from §5.1, including driver cancel → re-search (max 2) and customer no-show
- [x] Live driver location streamed to the customer; share-trip link; SOS (alerts admin and emergency contact)
- [ ] Driver app: open Google Maps navigation, arrive, OTP entry, end trip. Customer app: live map, OTP display, trip summary

**Done when:** a full ride runs end to end on two physical phones, including one with the network switched off for a minute mid-trip.

### Phase 6 — Payments, wallet and earnings

- [x] Tables: payments, payment_events, wallets, wallet_transactions, driver_earnings, payouts
- [ ] Cash flow; Razorpay orders, checkout, webhook with signature check, idempotent processing, reconciliation job
- [x] Wallet top-up, pay ride from wallet, refunds as new entries
- [x] Commission and per-ride earnings; driver earnings screen

**Done when:** the same webhook sent 10 times gives exactly 1 successful payment and 1 ledger entry; 20 concurrent debits never make a wallet negative.

### Phase 7 — Ratings, notifications, history, support

- [ ] Two-way ratings with averages updated in the same transaction
- [ ] Notification list plus FCM push for key events (offer, assigned, arrived, completed, payment)
- [x] Ride history and receipts in both apps
- [x] Support tickets linked to rides
- [x] In-app chat with photos per booking (`chat_messages`), needed by Helper and Parcel (Q51)

**Done when:** each key event produces both an in-app notification and a push; each user can rate each ride only once.

### Phase 8 — Trip options: scheduled, multi-stop, book for someone else

- [ ] `ride_stops` and `service_area_vehicle_types` tables; `SCHEDULED` state and its scheduler job
- [ ] Quotes and fares for multi-stop routes and per-stop waiting (Q56)
- [ ] Passenger name and phone; SMS with tracking link and OTP to the passenger (Q57)
- [ ] Customer app: "schedule for later", add stops, "booking for someone else"; driver app: stop list

**Done when:** a scheduled 3-stop ride booked for another person runs end to end, and the passenger receives the OTP by SMS.

### Phase 9 — Parcels

- [ ] `parcel_details`; parcel quote rules; banned-items checklist at booking
- [ ] Flow: parcel photo at pickup → receiver's delivery OTP (5 attempts)
- [ ] Customer app: send-parcel flow; driver app: photo and OTP screens

**Done when:** a parcel is delivered only after the correct receiver OTP, and a wrong OTP five times locks it for support.

### Phase 10 — Taskerrr Helper

- [ ] `ride_tasks`, `task_purchases`; helper mode and helper verification for drivers of any vehicle type (Q40, Q64, Q52)
- [ ] Helper quote (estimate) and final fee from billed task time (Q42, Q43)
- [ ] Task timer with a 150 m geofence start, 60-minute extension prompt, add tasks during a booking (Q44)
- [ ] Bill photo, spend-limit approval, item payment by the customer directly to the shop by UPI (Q41), plus a cash fallback with in-app reimbursement capped at ₹500 (Q65)
- [ ] Customer app: task builder, live timer, approve bill, pay shop, delivery OTP; helper app: task list, timer, bill upload, chat

**Done when:** a 3-task booking (one item over the spend limit, one added mid-booking, one skipped) bills exactly the timed minutes, and item money never passes through Taskerrr in the UPI path.

### Phase 11 — Rentals

- [ ] `rental_packages`; rental quote and final fare (package + extra km + extra minutes)
- [ ] Customer app: rental package picker; driver app: rental trip with free-form stops

**Done when:** a rental that goes over its package bills the correct extra km and minutes.

### Phase 12 — Admin dashboard (complete)

- [ ] Live operations map (online drivers, active rides)
- [ ] Ride search and detail with status history and fare breakdown; force cancel or complete
- [ ] Users and drivers: block and unblock; vehicle types; fare rules and surge; coupons; service areas (draw polygons, choose allowed vehicle types)
- [ ] Helper: verification, banned-task review, task and purchase disputes; rental packages; parcel issues
- [ ] Payments, refunds, NEEDS_REVIEW queue, payouts; support tickets; audit log viewer; basic metrics

**Done when:** every admin write creates an audit_logs row, and every admin endpoint has a permission test.

### Phase 13 — Customer website

- [ ] Landing and info pages (fast, SEO-friendly), driver sign-up page linking to the app
- [ ] Login, book a ride, live tracking, ride history, support (Q6)

**Done when:** a ride booked on the website appears in the customer app and the other way round.

### Phase 14 — Hardening and Mumbai pilot

- [ ] Load test: simulated 10,000 drivers every 3 seconds; measure p95 for location writes and dispatch
- [ ] Failure tests: Redis restart mid-dispatch, worker crash mid-round, repeated webhooks, stale GPS, network loss during each ride state
- [ ] Security: rate limits, helmet, wrong-owner access tests on every endpoint, dependency audit, secrets management
- [ ] Monitoring: Sentry (apps and backend), structured logs, dashboards and alerts (§D of the loop rules)
- [ ] Backups and a restore drill; EAS builds; Play Store and App Store listings; privacy policy and terms; legal checklist (Q39)
- [ ] Pilot in Mumbai with a limited group of drivers and helpers

### Phase 15 — Later ideas

Reserved for new ideas after the Mumbai pilot. Add them here as phases once decided. See §9.

---

## 7. Testing strategy

| Layer              | Tool                                                         | What                                                                           |
| ------------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Unit               | Vitest                                                       | fare calculation, state machine table, permission policies, validators         |
| Integration        | Vitest + Supertest + Docker Postgres and Redis               | endpoints, SQL, geo queries, permissions; no mocked database                   |
| Concurrency        | scripts in `backend/tests/concurrency`                       | accept race ×1000, wallet double-debit, duplicate webhooks, double-tap booking |
| Mobile             | Jest + React Native Testing Library; manual on 2 real phones | screens, restoring state after the app is killed                               |
| End to end (later) | Maestro (mobile), Playwright (web and admin)                 | main user journeys                                                             |
| Load               | k6 + a driver simulator                                      | 3,333 location updates per second; dispatch latency                            |

## 8. Pre-pilot checklist

From the PDF: **simultaneous acceptances, stale GPS data, repeated payment callbacks.** Also:

- [ ] Redis restarted during active rides: rides continue, because Postgres is the truth
- [ ] Worker killed mid-dispatch: the watchdog and idempotent timers recover it
- [ ] Each app killed in every ride state: the correct screen comes back
- [ ] OTP abuse: send and verify limits hold; SMS spend alert set
- [ ] Wrong-owner access: every endpoint tested with another user's ids
- [ ] Database backup restored to a fresh instance
- [ ] Legal and compliance items in Q39 done

## 9. Where your own changes fit

The design keeps these doors open so your differentiators don't need a rewrite:

| Extension point              | How it helps                                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| `vehicle_types` table        | New categories (e-bike, women-only…) from admin, no code change                                |
| `rides.service_type`         | Already RIDE, HELPER, PARCEL, RENTAL; more types can be added the same way                     |
| `ride_tasks.task_type`       | New helper task types without new tables                                                       |
| `PricingStrategy` interface  | Subscription model, flat zone pricing, bidding, per-zone surge                                 |
| `DispatchStrategy` interface | Nearest-first now; later weighted by rating or acceptance rate, or drivers picking from a list |
| Provider interfaces          | Swap maps, SMS, payments or push providers                                                     |
| Feature flags in config      | Ship a differentiator to one city or a few users first                                         |

Process: decide → add to [DECISIONS.md](DECISIONS.md) → update the affected phase here → build behind a flag.

## 10. Risks

| Risk                                                           | Mitigation                                                                                        |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Bike-taxi rules and aggregator licences differ by Indian state | Check the pilot state's rules early (Q39)                                                         |
| Maps API cost for every quote and autocomplete                 | Debounce autocomplete, cache routes, compare providers (Q29)                                      |
| OTP SMS abuse costs money                                      | Rate limits per phone, device and IP; spend alerts                                                |
| Too few drivers at launch                                      | Driver onboarding before customer launch (product decision)                                       |
| GPS spoofing or fake trips                                     | Speed and jump checks; Android mock-location detection                                            |
| Android phone makers kill background location                  | Foreground service plus battery-optimization guidance in the driver app                           |
| Concurrency bugs (double assignment, double charge)            | Database constraints plus the concurrency tests in §7                                             |
| v1 is now large (6 services)                                   | Build in phase order: the ride core (0–7) first, then each service adds small tables on top of it |
| Helper: item money disputes and fraud                          | Bill photos, spend limits, delivery OTP, item money paid straight to shops (Q41)                  |
| Maharashtra rules on bike taxis and fares                      | Q61, Q62 before the pilot                                                                         |
