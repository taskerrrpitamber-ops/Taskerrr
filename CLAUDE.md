# Taskerrr — start here (AI agents)

Taskerrr is a mobility and errands platform launching in Mumbai: rides, **Taskerrr Helper** (helpers do tasks such as buy-and-bring, billed by time), parcels and rentals, with scheduled, multi-stop and book-for-someone-else options. Don't describe it as a copy of any other app.
It has a customer app and a driver app (React Native + Expo), a customer website and an admin dashboard (Next.js), one backend (Node.js + Express + TypeScript + Socket.IO), PostgreSQL + PostGIS, Redis and S3.

## Mandatory rules (always apply)

@docs/ai/AI_RULEBOOK.md
@docs/ai/AI_PERMISSIONS.md
@docs/ai/LOOP_AND_DEADLOCK_RULES.md

## Read when relevant

- `docs/IMPLEMENTATION_PLAN.md`: architecture, data model, core flows, build phases
- `docs/V1_SERVICES.md`: Helper, parcels, rentals, scheduled, multi-stop, book for someone else
- `docs/APP_PERMISSIONS.md`: what customers, drivers and admins may do (implement exactly this)
- `docs/DECISIONS.md`: decisions already made; never re-open Accepted ones
- `docs/QUESTIONS.md`: open questions and the defaults to use meanwhile
- `Ride_Booking_Database_Design.pdf`: the original database design (read-only)

## Current status

<!-- AI agents may update this section (GREEN). -->

- Phase 0 done. GitHub: https://github.com/taskerrrpitamber-ops/Taskerrr (public), branch main; first CI run green (2026-12-27).
- Phase 1 in progress (2026-12-24): backend auth/accounts done and tested; mobile login, profile, home and
  saved-places screens built in `packages/mobile-shared` (both apps bundle). Open: testing on real phones;
  "add saved place" UI waits for maps (Phase 3).
- Phase 2 in progress (2026-12-24): backend done and tested (commit fb36dd7). Driver onboarding screens
  (`apps/driver-mobile/src/onboarding`) and first admin screens (login, verification queue, driver detail with
  review) are built; both build/bundle but are not yet checked by a person. Uploads use `LocalStorageProvider`
  (dev/test only) until the owner approves the S3 SDK (Q68). For phones, set `PUBLIC_API_URL` to the Mac's LAN
  address so signed upload links work.
- Phase 2 screens committed (a0512bc). Open in Phase 2: a person checking the screens; real S3 (Q68).
- Phase 3 in progress (2026-12-24): backend done and tested (fare_rules, coupons, fare formula with the PDF ₹110
  test, quotes stored in Redis for 10 min, coupon preview, zone check). Maps use `FakeMapsProvider` (dev/test
  only) until the owner confirms the provider and creates an API key (Q29). Open: real maps provider, place
  search, customer map/quote screens. Dev data: `pnpm --filter @taskerrr/backend seed:dev`.
- Tests reset the taskerrr_test data tables at the start of every run (tests/global-setup.ts).
- Phase 3 backend committed (8ae302b).
- Phase 4 slice A done (2026-12-24): rides/ride_requests/ride_status_history, `rides/state-machine.ts` (the only
  code that changes ride_status), booking from a stored quote (Idempotency-Key, one active ride, coupon redeem),
  customer cancel (offers withdrawn, coupon returned), offers, accept/decline. Accept race passed 1,000 runs with
  no deadlocks (`ACCEPT_RACE_RUNS=1000 vitest run tests/rides.test.ts -t "accept race"`).
- Phase 4 slice A committed (fba39a8). Slice B done (2026-12-25): presence (go online/offline, location to Redis,
  30 s / 10 min sweep), dispatcher (GEO search → Postgres eligibility → offers → BullMQ round timer → wider radius
  → NO_DRIVER_FOUND), decline-ends-round, watchdog, realtime via Redis pub/sub relayed by the API's Socket.IO.
  The API enqueues; `pnpm --filter @taskerrr/backend worker` runs dispatch and maintenance jobs — run both.
- Phase 4 slice B committed (3810259). App screens built (2026-12-25): customer book (pickup = current location,
  drop = saved place until maps, Q70) and live ride status; driver online toggle, foreground location sharing,
  offer cards with countdown, accept/decline, current-ride card. Realtime client in `packages/mobile-shared`.
  Verified by bundling and a live API+worker smoke run using the real api-client and socket.io-client; not yet
  on a phone. Background location needs a development build (Q73).
- Phase 4 app screens committed (f98da27). Phones not yet tested.
- Phase 5 slice A done (2026-12-26): start pickup, arrived (≤ 200 m from live location), ride OTP (derived,
  4 digits, 5 attempts), start, complete (GPS path distance; re-price only past +20%, Q11), driver cancel →
  re-search in a new dispatch cycle (max 2) or cancel, customer no-show after 5 min. Dispatch job ids now carry
  the cycle: `round-{ride}-{cycle}-{round}`, `timeout-{ride}-{cycle}-{round}`. Live full-trip smoke run passed.
- Phase 5 slice A committed (8f2dadd). Slice B done (2026-12-26): emergency contacts (max 3), SOS (customer or
  driver, active ride; one open alert per person; texts contacts via SmsProvider with a share link; live to
  admins on `admin:ops`; admin acknowledge/resolve, audited), share-trip links (HMAC token, public read-only
  `/share/:token`, dies when the ride ends) and a customer-web page `/track/[token]`.
- Phase 5 slice B committed (3f17334). Slice C done (2026-12-27): driver TripPanel (navigate via Google Maps link,
  start pickup, arrived, OTP, end trip, cancel/no-show, summary until Done), customer ride screen (ride code,
  in-trip, completed summary, SOS, share), emergency contacts screen in both apps. Both apps bundle; not yet
  tried on phones. Phase 5 "done when" (full ride on two phones) needs the owner. Customer live map waits on Q70.
- Phase 5 slice C committed and pushed (48d515d).
- Phase 6 slice A done (2026-12-27): payments (cash confirmed by driver; online via PaymentGateway: FakeGateway
  for dev/test, RazorpayGateway over REST, not yet run against live Razorpay, Q75), signed webhooks with
  payment_events dedupe (10 parallel deliveries → one effect), checkout verification, reconciliation job
  (5/15/60 min → NEEDS_REVIEW), unpaid online ride blocks booking (Q21), driver_earnings per completed ride
  (commission_bps per fare rule, 0 until Q74), earnings summary. Dev-only `/dev-payments/:orderId/succeed`.
  Next: slice B (wallet, refunds, payouts), slice C (payment and earnings screens).
- Phase 6 slice A committed and pushed (2d1cc15, CI green). Slice B done (2026-12-27): closed wallet (top-up via
  gateway, credited once by webhook/reconcile; ledger append-only; balance CHECK ≥ 0; 20-way debit race test),
  WALLET rides auto-charged on completion (short balance → unpaid, Q77), `POST /rides/:id/pay-from-wallet`, admin
  refunds to wallet (partial/full, never more than paid, audited), admin wallet adjust, payouts (preview, record,
  settle earnings; driver sees own at `/drivers/me/earnings/payouts`). Migration 0009. Next: slice C (screens).
- Phase 6 slice B committed and pushed (abbb9b5, CI green). Slice C done (2026-12-27): wallet screen (shared, in
  the customer app), payment panel on the finished ride (UPI via the dev test gateway, pay from wallet, cash note),
  "Wallet" at booking, "pay for your last ride" when booking is blocked (Q21), driver "I collected cash" button
  and earnings screen (today, 7 days, cash kept, recent rides, payouts). Both apps bundle; live smoke of the wallet
  top-up through the real api-client passed; not yet tried on phones. Razorpay in the app waits on Q75/Q78.
- Phase 6 slice C committed and pushed (5129cde, CI green).
- Phase 7 slice A done (2026-12-28, backend): two-way ratings (once per person per ride, completed rides only;
  driver average updated in the same transaction under the driver row lock; admin hides abusive comments,
  audited), driver rating on the ride's driver card, ride history (`GET /rides`, `GET /drivers/me/trips`, keyset
  cursor, with the caller's own rating). Migration 0010. Customer averages are computed on read (D-080). Next:
  history/rating/receipt screens, then notifications + push, support tickets, chat.
- Phase 7 slice A committed and pushed (eacb502, CI green). Slice B done (2026-12-28, screens): shared star rating,
  receipt card and paged history list (`packages/mobile-shared/src/history.tsx`); customer "Your rides" and receipt
  (fare lines, payment, rating) and rating on the finished ride; driver "Your trips", trip detail and rating the
  customer on the trip summary. Both apps bundle; not yet tried on phones.
- Phase 7 slice B committed and pushed (ed1a0b2). Slice C done (2026-12-28): notifications (migration 0011; one row
  per key event: offer, driver assigned, driver arrived, ride completed, payment received; per app; only the read
  flag changes), push behind `PushProvider` (console in dev, memory in tests; real provider waits on Q80, so
  `PUSH_PROVIDER` is `console` for now), `GET /me/notifications`, `POST /me/notifications/read`, and a Notifications
  screen with an unread count in both apps. Both apps bundle; not yet tried on phones.
- Phase 7 slice C committed and pushed (fa195f8, CI green). Slice D done (2026-12-29): support tickets (migration 0012;
  optional ride link checked against the caller; append-only reply thread; max 5 open per person under the users row
  lock, 200 messages a thread, Q81), `/support/tickets` for everyone (blocked users too), `/admin/support/tickets`
  (queue, reply, assign, status; audited), Help screens in both apps with "Get help with this ride/trip". Admin
  dashboard screens for support come in Phase 13. Both apps bundle; not yet tried on phones.
- Phase 7 slice D committed and pushed (89840ca, CI green). Slice E done (2026-12-29): in-app chat (migration 0013;
  conversation = ride + driver; text and photos through signed uploads while the ride is active, read-only 24 h
  after it ends; 20 a minute, 500 a conversation, Q82; `chat:message` socket nudge; admin read audited and
  removal as an append-only row). Chat screen in both apps. Both apps bundle; not yet tried on phones.
- Phase 7 slice E committed and pushed (44b4656). 2026-12-29: `expo-image-picker` added to the customer app (owner
  approved; same version as the driver app), so customers send chat photos too; camera and microphone permissions
  are blocked in its app.json (gallery only). Questions PDF script moved to docs/tools (docs/exports is ignored).
- Questions PDF (2026-12-29, owner asked): every question whose default the code already follows has a
  "Using the default since" line in docs/QUESTIONS.md; after any change there, regenerate the PDF with
  `python docs/tools/questions_pdf.py docs/QUESTIONS.md docs/exports/QUESTIONS.pdf` (needs reportlab; the PDF
  itself stays local, `docs/exports/` is git-ignored).
- Royal class (2026-12-29, owner, Q83/D-086): premium feel everywhere plus a Royal tier (Q84 default); Bike, Auto
  and Mini cab stay. Mobile apps restyled: one premium palette (navy, gold, ivory) and serif headings in
  `packages/mobile-shared/src/ui.tsx` (`colors`, `fonts`, `Wordmark`); no hard-coded colours left in the apps.
  New screens must use these tokens. Next: Royal tier backend, website and admin restyle, then Phase 8 slice A
  (owner approved Phase 8 schema and fare changes, D-087).
- Royal tier backend done (2026-12-29): vehicle type ROYAL (migration 0014), `LIMITS.royal` (Q84 default: 2021+
  cars, 4.8 stars over 50 rated rides, checked at go-online and in every dispatch round), "chauffeur" wording in
  notifications and the customer ride screen, Royal listed first in booking. Test zones get a Royal fare
  (fixtures).
- Premium look for the web apps (2026-12-29): the same palette as Tailwind theme tokens in each app's
  `globals.css` (navy, champagne, gold, ivory, serif headings; mirrors mobile-shared `colors`), wordmarks on the
  website home, trip-tracking page and admin sign-in/header. Checked with headless Chrome screenshots.
  Committed and pushed (4a1a9e7, CI green).
- Phase 8 slice A done (2026-12-30, backend): scheduled bookings (migration 0015 `rides.scheduled_at`). Book with
  `scheduledAt` (30 min–7 days ahead, max 3 upcoming under the users row lock) → SCHEDULED; `GET /rides/scheduled`;
  customer cancel. Worker job `scheduled-rides` (every minute, `rides/scheduled.service.ts`) starts the search 15 min
  before; waits while the customer is on another ride; cancels (SYSTEM) 10 min after the time (Q86 default, D-088).
  Watchdog now times a search from its last SEARCHING entry; no-show only 5 min after the booked time. Committed
  and pushed (5af087c, CI green).
- Phase 8 slice B1 done (2026-12-30): multi-stop quotes and booking (migration 0016 `ride_stops`, stops between pickup
  and drop only, seq 1..n). Quote takes up to 3 `stops`, each in a served area, priced over all legs; quote shows
  `stopCount`, free waiting minutes and each option's waiting rate (fare rule time rate, Q56). Ride has `stops`;
  driver offers show `stopCount`. Committed and pushed. Next: B2 (driver arrives/leaves each stop, waiting charge at
  completion), B3 (`service_area_vehicle_types`), slice C (book for someone else), slice D (screens).
- Admin: `pnpm --filter @taskerrr/backend grant-admin -- --phone <number>` (role applies from next login).
- Worker: `pnpm --filter @taskerrr/backend worker` (dispatch rounds, presence sweep every 30 s, ride watchdog every minute, daily document expiry).
- Setup (owner, once): `corepack enable` (so `pnpm` and Turbo work), then `cp .env.example backend/.env`.
- Commands (repo root):
  - `pnpm db:up` / `pnpm db:down`: local Postgres 18 + PostGIS (port 55432) and Redis (port 56379)
  - `pnpm migrate`: apply migrations from `backend/migrations`
  - `pnpm dev`: database + backend on http://localhost:4000
  - `pnpm test` / `pnpm typecheck` / `pnpm lint` / `pnpm format:check`
  - Apps: `pnpm --filter @taskerrr/customer-mobile start` (also driver-mobile), `pnpm --filter @taskerrr/customer-web dev` (port 3000), `pnpm --filter @taskerrr/admin-dashboard dev` (port 3001)
- Mobile: shared screens live in `packages/mobile-shared`, whose dev deps must use the exact versions the apps use.
  Expo 58's Metro already bundles a single copy of react-native/expo-router (checked via source map 2026-12-24); recheck after adding native libraries.
- Conventions found in Phase 0: relative imports name the `.ts` file (`./x.ts`), because Turbopack can't map `.js` to `.ts`. TypeScript is pinned to 6.0 (typescript-eslint doesn't support 7 yet). Docs are excluded from Prettier.
