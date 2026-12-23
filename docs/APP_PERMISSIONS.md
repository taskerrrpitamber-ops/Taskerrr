# App Permissions — Taskerrr

**For:** the owner and AI agents. This is the specification for who can do what **inside the product**. Implement exactly this; changing it is YELLOW (ask first).
(What AI agents may do in the repo is a different document: [ai/AI_PERMISSIONS.md](ai/AI_PERMISSIONS.md).)

## 1. Roles

| Role     | Who                         | How it's granted                                           |
| -------- | --------------------------- | ---------------------------------------------------------- |
| CUSTOMER | Every registered user       | Automatically on signup                                    |
| DRIVER   | A user who applied to drive | On application. They can go online only once APPROVED (§4) |
| ADMIN    | Platform staff              | Only by another admin or the seed script; audited          |

A user can hold several roles (PDF: a driver can book rides with the same account).
Future admin split (Q24): SUPER_ADMIN, OPS, SUPPORT, FINANCE (§9). Code checks permission names, not role names, so the split is a config change.

## 2. Principles

1. **Deny by default.** An endpoint without a declared permission is a bug.
2. **Identity comes from the token.** User id and roles come from the verified JWT plus `user_roles`, never from the request body.
3. **Ownership checks everywhere.** "Own" means the record's owner id matches the caller. If not, return **404** so the record's existence isn't revealed.
4. **Some permissions depend on the ride state.** Seeing a driver's live location, the other person's phone number or the exact pickup is allowed only during certain ride states (§6).
5. **Blocked users** can log in, view their history, and create or reply to support tickets. Nothing else.
6. **Every admin write is audited** in `audit_logs`: actor, action, entity, before, after, IP.
7. **Defense in depth.** Check in route middleware (`authorize('ride:cancel')`) **and** again in the service layer for ownership and state.

Legend: **Own** = only their own · **Assigned** = only rides assigned to them · **Any** = all records · **—** = not allowed

## 3. Account and profile

| Action                            | Customer                            | Driver                                 | Admin                         |
| --------------------------------- | ----------------------------------- | -------------------------------------- | ----------------------------- |
| View or edit own profile          | Own                                 | Own                                    | Own                           |
| View any user                     | —                                   | —                                      | Any                           |
| Block or unblock a user or driver | —                                   | —                                      | Any, reason required, audited |
| Delete own account                | Own: no active ride, no unpaid dues | Own: no active ride, no pending payout | Processes requests            |
| Saved locations                   | Own                                 | Own                                    | —                             |
| Register a push token             | Own                                 | Own                                    | Own                           |
| Emergency contacts                | Own                                 | Own                                    | —                             |

## 4. Driver onboarding and going online

| Action                                          | Customer                          | Driver                                      | Admin                                       |
| ----------------------------------------------- | --------------------------------- | ------------------------------------------- | ------------------------------------------- |
| Apply to become a driver                        | Yes (gets DRIVER, status PENDING) | —                                           | —                                           |
| Add or edit a vehicle                           | —                                 | Own. Editing resets that vehicle to PENDING | Any, audited                                |
| Upload documents                                | —                                 | Own                                         | —                                           |
| View documents                                  | —                                 | Own (presigned, 5 min)                      | Any (presigned, 5 min, audited)             |
| Approve or reject a driver, vehicle or document | —                                 | —                                           | Any; reason required for rejection; audited |

**A driver may go online only if all of these are true:** profile APPROVED · not blocked · the chosen vehicle is APPROVED, active, and of an active vehicle type · no required document is EXPIRED · current location is inside an active service area · not currently booked as a customer on an active ride · platform dues under the limit (if Q9 uses subscription or commission dues).

## 5. Rides

| Action                                                          | Customer                                                                             | Driver                                                                                                                                            | Admin                                                                   |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Get a quote                                                     | Yes (not blocked)                                                                    | Yes, acting as a customer                                                                                                                         | Yes                                                                     |
| Book a ride                                                     | Own. Not blocked, no active ride, no unpaid dues (Q21), pickup inside a service area | As a customer, only while offline as a driver                                                                                                     | — (no booking on behalf of others in v1)                                |
| View a ride                                                     | Own                                                                                  | Assigned (current and past)                                                                                                                       | Any                                                                     |
| Ride history list                                               | Own                                                                                  | Own trips                                                                                                                                         | Any, with filters                                                       |
| Cancel                                                          | Own, from REQUESTED to DRIVER_ARRIVED; reason required                               | Assigned, from ACCEPTED to DRIVER_ARRIVED; reason required. Triggers re-search (plan §5.1). `CUSTOMER_NO_SHOW` only after 5 min at DRIVER_ARRIVED | Any non-terminal state, including IN_PROGRESS; reason required; audited |
| Move the ride forward (arriving, arrived, verify OTP, complete) | —                                                                                    | Assigned ride only                                                                                                                                | Force-complete or force-cancel, audited                                 |
| See the ride OTP                                                | Own active ride                                                                      | **Never.** The customer tells it to the driver                                                                                                    | Never. May regenerate it, audited                                       |
| Rate the other person                                           | Own completed ride, once                                                             | Assigned completed ride, once                                                                                                                     | View all; hide abusive comments, audited                                |
| SOS                                                             | Own active ride                                                                      | Assigned active ride                                                                                                                              | Receives and resolves                                                   |
| Share trip link                                                 | Own active ride. Read-only link that stops working when the ride ends                | —                                                                                                                                                 | —                                                                       |
| Apply a coupon                                                  | Own booking                                                                          | —                                                                                                                                                 | —                                                                       |

The state machine also enforces these rules: a valid role is necessary but not enough. A driver can't "complete" a ride that is in SEARCHING.

## 6. Location and personal data visibility

| Data                                                | Customer can see                                                     | Driver can see                                                  | Admin                  |
| --------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------- | ---------------------- |
| Nearby drivers on the home map                      | Approximate dots only: no ids, positions fuzzed                      | —                                                               | Exact (operations map) |
| Assigned driver's live location                     | From ACCEPTED until the ride ends                                    | Own                                                             | Any                    |
| Customer's pickup                                   | Own                                                                  | In the offer: area and distance only. After accept: exact       | Any                    |
| Customer's drop                                     | Own                                                                  | In the offer: area and trip distance (Q18). After accept: exact | Any                    |
| The other person's name                             | Driver's first name, photo, rating, vehicle model, colour and number | Customer's first name and rating                                | Any                    |
| The other person's phone                            | Only during an active ride (masked calling later, Q19)               | Only during an active ride (masked later, Q19)                  | Any, audited           |
| The other person's email, saved places, other rides | **Never**                                                            | **Never**                                                       | Any                    |

When a ride ends, both sides lose access to each other's live location and phone number.

## 7. Offers, payments, wallet and earnings

| Action                     | Customer | Driver                              | Admin                                 |
| -------------------------- | -------- | ----------------------------------- | ------------------------------------- |
| Receive offers             | —        | Only while online and eligible (§4) | —                                     |
| Accept or decline an offer | —        | Own PENDING, unexpired offer        | —                                     |
| View offers                | —        | Own                                 | Any                                   |
| Pay for a ride             | Own ride | —                                   | —                                     |
| Confirm cash collected     | —        | Assigned completed ride             | Any, audited                          |
| View payments              | Own      | Own earnings                        | Any                                   |
| Wallet: view, top up       | Own      | Own                                 | View any                              |
| Refund                     | —        | —                                   | Any; reason; new ledger rows; audited |
| Manual wallet adjustment   | —        | —                                   | Any; reason; idempotency key; audited |
| Payouts                    | —        | View own                            | Create, mark paid, audited            |

## 8. Platform configuration and support

| Action                                          | Customer                          | Driver                        | Admin                                         |
| ----------------------------------------------- | --------------------------------- | ----------------------------- | --------------------------------------------- |
| Vehicle types, fare rules, surge, service areas | View active ones (through quotes) | —                             | Create and edit, audited                      |
| Coupons                                         | View public ones, apply           | —                             | Create and edit, audited                      |
| Support tickets                                 | Create, view and reply to own     | Create, view and reply to own | View all, assign, reply, change status        |
| Notifications                                   | Own: read, mark as read           | Own                           | Send a broadcast, audited                     |
| Audit logs                                      | —                                 | —                             | View only. **Nobody** can edit or delete them |

## 9. Admin sub-roles (future, Q24)

| Permission area                                | SUPER_ADMIN | OPS  | SUPPORT       | FINANCE |
| ---------------------------------------------- | ----------- | ---- | ------------- | ------- |
| Verification, service areas, vehicle types     | ✓           | ✓    | —             | —       |
| Rides: view, force cancel or complete          | ✓           | ✓    | view + cancel | view    |
| Support tickets                                | ✓           | view | ✓             | view    |
| Fare rules, surge, coupons                     | ✓           | ✓    | —             | view    |
| Payments, refunds, payouts, wallet adjustments | ✓           | —    | —             | ✓       |
| Block or unblock users                         | ✓           | ✓    | —             | —       |
| Manage admins                                  | ✓           | —    | —             | —       |

## 10. Socket rooms

| Room                | Who may be in it                                                         |
| ------------------- | ------------------------------------------------------------------------ |
| `user:{userId}`     | That user                                                                |
| `driver:{driverId}` | That driver (offers arrive here)                                         |
| `ride:{rideId}`     | The ride's customer and assigned driver while the ride is active; admins |
| `admin:ops`         | Admins                                                                   |

Clients never choose rooms. The server joins them after checking these rules, and removes them when the ride ends or a role is revoked.

## 11. How it's built

- Permission names look like `resource:action`, e.g. `ride:cancel` or `driver_document:approve`. The role → permission map lives in `backend/src/modules/auth/permissions.ts`.
- Middleware: `authorize('ride:cancel')`. Ownership and state checks live in each module's `policies.ts`, e.g. `canCancelRide(user, ride)`.
- Tests: every endpoint gets a "wrong user" test (expects 404) and a "wrong role" test (expects 403). This is required by AI rule R-71.

## 12. v1 services (added 2026-12-24, owner approved)

Design: [V1_SERVICES.md](V1_SERVICES.md). "Helper" below means a driver with helper mode switched on. It's a driver setting, not a separate role.

### 12.1 Who can do helper work

A driver gets Helper offers only if all of these are true: everything in §4 for going online · helper mode on · helper verification APPROVED (Q52) · vehicle type matches the booking. For ride-along bookings, the vehicle must also be allowed to carry passengers (Q61).

### 12.2 Helper bookings

| Action                              | Customer                                              | Helper (assigned)                                   | Admin                                         |
| ----------------------------------- | ----------------------------------------------------- | --------------------------------------------------- | --------------------------------------------- |
| Create a booking with tasks         | Own; must accept the banned-tasks checklist           | —                                                   | —                                             |
| Add a task during the booking       | Own active booking; ≤ 5 tasks, ≤ 3 h                  | Accept or decline each added task                   | —                                             |
| View tasks, instructions, photos    | Own                                                   | Assigned booking only                               | Any                                           |
| Start or end a task timer           | —                                                     | Assigned task; start only within 150 m of the place | Correct billed time; reason required; audited |
| Upload a bill photo and amount      | —                                                     | Assigned task                                       | View                                          |
| Approve a bill over the spend limit | Own                                                   | —                                                   | —                                             |
| Pay the shop by UPI                 | Own. The shop's UPI id is shown only for that payment | Scans the shop QR; never receives item money        | View the record                               |
| Mark "item unavailable"             | —                                                     | Assigned task                                       | —                                             |
| Skip or cancel a task               | Own (time already spent is billed)                    | —                                                   | Any; audited                                  |
| Delivery OTP                        | Sees it on own booking                                | Enters it; never sees it                            | Never sees it; may regenerate it, audited     |

### 12.3 Parcels

| Who                              | Can                                                                                                                                                   |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sender (the customer who booked) | Everything a customer can do on a ride: view, track, cancel, pay, rate                                                                                |
| Receiver (no account needed)     | An SMS link with live tracking and the delivery OTP. Can't change, cancel or pay for the booking. The link stops working when the parcel is delivered |
| Driver (assigned)                | Sees the receiver's name and phone only after the parcel is picked up; uploads the parcel photo; enters the receiver's OTP                            |
| Admin                            | Any; audited                                                                                                                                          |

### 12.4 Booking for someone else

| Who                           | Can                                                                                                                                                                                                   |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Booker                        | Everything a customer can do on the ride                                                                                                                                                              |
| Passenger (no account needed) | An SMS link with the driver's name, photo and vehicle, live location and the ride OTP. Can't cancel or change the ride, but can call support from the link. The link stops working when the ride ends |
| Driver                        | Sees the passenger's name and, during the active ride, the passenger's phone, not the booker's                                                                                                        |

### 12.5 Scheduled bookings and rentals

- The customer can view and cancel own SCHEDULED bookings at any time before dispatch starts. To change the time, cancel and rebook (v1).
- Admins can view and cancel any scheduled booking, audited.
- Rentals follow the ride rules. During the rental the customer can add stops freely; only the driver or an admin ends it.

### 12.6 In-app chat

| Action               | Customer                                       | Driver / helper                                     | Admin                                                   |
| -------------------- | ---------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------- |
| Send text and photos | Own booking while it's active                  | Assigned booking while it's active                  | —                                                       |
| Read history         | Own, read-only for 24 h after the booking ends | Assigned, read-only for 24 h after the booking ends | Any, for disputes; audited                              |
| Delete messages      | —                                              | —                                                   | Hide abusive messages, audited (rows are never deleted) |

Public tracking links for receivers and passengers are read-only tokens that expire when the booking ends. They never join socket rooms; the page fetches updates over REST every 5 s while open (loop rules B7).
