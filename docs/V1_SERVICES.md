# v1 Services — Taskerrr

> **Status:** Draft v0.1 · 2026-12-24. Owner answers from 2026-12-24 are applied; everything marked **(Qnn)** is a default until you answer that question in [QUESTIONS.md](QUESTIONS.md).
> **For:** you (the owner) and AI agents. The base ride flow is in [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md); this file covers everything v1 adds on top of it.

v1 launches in **Mumbai** with six services:

| Service                      | `rides.service_type` | In short                                                                                                   |
| ---------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------- |
| Ride                         | `RIDE`               | A → B with a bike, auto or mini cab                                                                        |
| **Helper (Taskerrr Helper)** | `HELPER`             | A helper does tasks for you (buy and bring, pick up and drop, wait in a queue); you pay for **time spent** |
| Parcel                       | `PARCEL`             | Send an item from a sender to a receiver                                                                   |
| Rental                       | `RENTAL`             | A vehicle and driver for a fixed package of hours and km                                                   |
| Options for all of the above | —                    | **Scheduled** (book for later), **multi-stop**, **book for someone else**                                  |

Design rule: all services share one booking table (`rides`), one dispatcher, one payment system and one state machine. Service-specific details live in small child tables, so we don't build six separate apps inside one.

---

## 1. Taskerrr Helper (the main differentiator)

### 1.1 How it works (default flow)

```
Customer adds tasks ─► Quote (estimate) ─► Helper assigned ─► Helper goes to task 1
   ─► Arrives (within 150 m) ─► Starts task: timer ON ─► Buys item, uploads bill photo
   ─► Customer pays the item cost (Q41) ─► Ends task: timer OFF ─► next task …
   ─► Brings items to customer ─► Customer gives delivery OTP ─► COMPLETED
   ─► Helper fee charged = base + travel + billed task time
```

1. **Customer creates a Helper booking** with one or more tasks. Each task has:
   - type: `BUY_AND_BRING`, `PICKUP_AND_DROP`, `WAIT_IN_QUEUE` or `OTHER`
   - place: a specific shop picked on the map, or "any nearby shop" (Q54)
   - instructions (e.g. "2 veg thalis from Shree Krishna, less spicy"), optional photo
   - **spend limit** for buying tasks (e.g. "up to ₹600") (Q45)
   - where to bring things (usually the customer's address)
2. **Quote:** an _estimate_ (base + travel distance + estimated task minutes) and, shown separately, "you pay the shop directly for the items". The final helper fee uses **actual** time (Q42).
3. **Dispatch:** the normal dispatcher, but only to **approved drivers who have switched on helper mode**, using the vehicle type the customer picked: bike, auto or mini cab (Q40, Q64, answered). If the customer rides along (§1.5), the vehicle must be allowed to carry passengers (Q61 for bikes).
4. **At each task:** the helper must be within 150 m of the task place to start the timer. The customer watches a live timer. For buying tasks the helper uploads a bill photo and amount:
   - amount ≤ spend limit: the payment request goes to the customer straight away
   - amount > spend limit: the customer must approve it first (or reply in chat)
5. **Adding tasks later:** while the booking is active, the customer can add tasks. The helper accepts or declines each one. At most 5 tasks and 3 hours per booking (Q44).
6. **Item unavailable:** the helper messages or calls the customer from the task screen. The customer picks a substitute or skips. Time already spent is billed (Q48).
7. **Finish:** the helper brings the items. The customer gives a **delivery OTP**, the booking is COMPLETED, and the helper fee is charged.

### 1.2 Money: two separate flows

| Money                            | Who pays whom                                                                            | Through our payment system?                                                                                                                                                                                                                                                             |
| -------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Item cost** (food, groceries…) | Customer → shop                                                                          | **No** (Q41, answered). The helper scans the shop's UPI QR in the helper app; the customer app shows "Pay ₹540 to Shree Krishna" and opens the customer's UPI app. Taskerrr never holds the item money in the UPI path. The helper buys only after the customer's payment shows as done |
| Cash-only shop (fallback)        | The helper pays cash; the customer reimburses the helper through the app (Q65, answered) | Yes, capped at **₹500 per booking**. Above that, the customer picks another shop or skips the task                                                                                                                                                                                      |
| **Helper fee** (time + travel)   | Customer → Taskerrr → helper earnings                                                    | Yes, same as ride fares (cash, UPI, wallet)                                                                                                                                                                                                                                             |

Commission is taken on the **helper fee only**, never on item cost (Q53).

### 1.3 Pricing: time, distance and traffic (Q42, answered)

The owner's rule: the price depends on **how long the tasks take, how far the helper travels, and how bad traffic is in that area**.

```
helper_fee = base_fee
           + travel_km            × per_km_rate           (route: helper start → task places → drop)
           + travel_minutes       × per_travel_min_rate   (time on the road, which includes traffic)
           + billed_task_minutes  × per_task_min_rate     (sum of task timers, rounded up per task)
fee = max(minimum_fee, helper_fee × area_traffic_factor × surge)  → rounded to whole rupee
```

- **Traffic enters twice.** Travel minutes come from the maps provider's traffic-aware route time (busy areas give more minutes). An optional admin-set **area traffic factor** per zone and time of day covers known slow areas, e.g. 1.2× at peak hours in a congested zone (Q63).
- **Estimate vs final** (Q63, answered): the quote uses the traffic estimate. The final fee uses the actual GPS travel minutes and the actual task minutes. To protect customers from detours, billed travel minutes are capped at 1.5× the estimate.
- All rates are stored per zone in `fare_rules` rows with `service_type = 'HELPER'`, plus new columns `per_task_minute_paise`, `per_travel_minute_paise` and `area_traffic_factor_bps`.
- Billed task minutes = for each task, from "Start task" (inside the 150 m geofence) to "End task" (Q43).
- A task timer longer than 60 minutes pauses and asks the customer to extend (Q43).
- Waiting at the customer's door for more than 3 minutes counts as billed time (Q43).

### 1.4 Safety and trust (defaults)

- Banned tasks (Q46): alcohol, tobacco and vapes, prescription medicines without a prescription photo, cash pickups or bank withdrawals, jewellery and valuables, anything illegal, weapons, items too heavy or big for the chosen vehicle (bike: 10 kg, auto: 20 kg, mini cab: boot size), entering the customer's home, tasks that need the helper to pretend to be the customer.
- Proof (Q47): bill photo for every purchase, item photo at pickup, delivery OTP at handover.
- Helpers need extra verification, such as a police verification certificate (Q52).
- In-app chat with photos for every Helper booking (Q51).

### 1.5 The customer can ride along (Q50, answered: "both")

A Helper booking can carry **goods only** or **goods and the customer**, e.g. "take me to the market, wait while I shop, bring me and my bags home".

- The customer chooses "I'll come along" when booking (`rides.customer_rides_along = true`).
- When riding along, the booking starts like a ride: the helper arrives at the customer, checks the **ride OTP**, then goes to the tasks. Waiting while the customer shops is billed as task time.
- Any vehicle type can be used for ride-along (Q64, answered): bike, auto or mini cab. A bike must be allowed to carry passengers (helmet for the passenger; e-bike rules in Mumbai per Q61). Insurance must cover the passenger.
- Defaults until you say otherwise (Q64): the customer rides for the whole booking; at most 3 hours.

### 1.6 Data model additions (Helper)

```
ride_tasks
  id, ride_id FK, stop_id FK ride_stops, seq,
  task_type        VARCHAR  CHECK (BUY_AND_BRING, PICKUP_AND_DROP, WAIT_IN_QUEUE, OTHER)
  instructions     TEXT, photo_storage_key TEXT,
  spend_limit_paise BIGINT NULL,
  status           VARCHAR  CHECK (PENDING, DECLINED_BY_HELPER, IN_PROGRESS,
                                   AWAITING_CUSTOMER, DONE, SKIPPED, CANCELLED)
  added_after_start BOOLEAN, started_at, ended_at TIMESTAMPTZ, billed_seconds INT,
  created_at
  UNIQUE (ride_id, seq)

task_purchases                       -- item cost; not our revenue
  id, ride_task_id FK, amount_paise BIGINT, bill_storage_key TEXT,
  method      VARCHAR CHECK (UPI_TO_SHOP, HELPER_CASH_REIMBURSE),
  shop_upi_id TEXT NULL, upi_reference TEXT NULL,
  status      VARCHAR CHECK (AWAITING_APPROVAL, AWAITING_PAYMENT, PAID, REJECTED),
  approved_at, paid_at, created_at

chat_messages                        -- append-only
  id, ride_id FK, sender_id FK users, body TEXT, image_storage_key TEXT, created_at

drivers.is_helper_enabled BOOLEAN, drivers.helper_verification_status
rides.customer_rides_along BOOLEAN DEFAULT false
```

The booking stays `IN_PROGRESS` while tasks run. Task progress lives in `ride_tasks`, so the ride state machine stays small.

---

## 2. Scheduled bookings (all services)

- The customer picks a time from 30 minutes to 7 days ahead, with at most 3 upcoming bookings (Q55).
- New ride state **`SCHEDULED`**:
  - SCHEDULED → SEARCHING by the system at `scheduled_at − 15 min` (a BullMQ delayed job with a deterministic id)
  - SCHEDULED → CANCELLED by the customer or an admin
- If no driver is found by `scheduled_at + 10 min`, the booking becomes NO_DRIVER_FOUND and the customer is told immediately.
- `SCHEDULED` does **not** count toward `one_active_ride_per_customer`, so a customer can have upcoming bookings plus a current ride.
- New column: `rides.scheduled_at TIMESTAMPTZ NULL`.

## 3. Multi-stop (Ride, Parcel, Helper)

- New table **`ride_stops`** (id, ride_id, seq, stop_type `PICKUP|STOP|DROP|TASK`, location GEOGRAPHY, address, contact_name, contact_phone, status `PENDING|ARRIVED|DONE|SKIPPED`, arrived_at, departed_at; UNIQUE (ride_id, seq)).
- `rides.pickup_location` and `rides.drop_location` stay as the first and last stop, for fast queries.
- At most 3 stops between pickup and drop (Q56). The fare covers the whole route. Waiting at each stop is free for 3 minutes, then charged per minute (Q56).
- The ride stays `IN_PROGRESS`; stop progress lives in `ride_stops`.

## 4. Book for someone else

- New columns: `rides.passenger_name` and `rides.passenger_phone` (nullable).
- The passenger gets an SMS with the tracking link and the **ride OTP**. The booker pays online, or the passenger pays cash (Q57).
- Permissions: the booker sees everything about the booking. The passenger sees only the tracking link and needs no account.

## 5. Rentals

- New table **`rental_packages`** (service_area_id, vehicle_type_id, hours, km_included, price_paise, extra_km_paise, extra_minute_paise, is_active).
- Default packages for mini cab and auto: 1 h / 10 km, 2 h / 20 km, 4 h / 40 km, 8 h / 80 km (Q58).
- The customer stops anywhere, with no fixed drop. Final fare = package + extra km + extra minutes.
- New column: `rides.rental_package_id`.

## 6. Parcels

- New table **`parcel_details`** (ride_id PK, item_category, weight_class, pickup_photo_key, delivery_otp_hash, delivery_otp_attempts).
- Sender and receiver are the pickup and drop stops, each with a contact name and phone.
- Flow: arrive at sender → photo of the parcel → IN_PROGRESS → arrive at receiver → **receiver's delivery OTP** → COMPLETED.
- Default vehicles: bike (up to 10 kg, fits in a bag) and auto (up to 20 kg). The sender pays. Banned items as for Helper (Q59).

---

## 7. Ride state machine changes

One new state, **`SCHEDULED`**, plus rules for each service. The base table is in IMPLEMENTATION_PLAN.md §5.1.

| Step                 | RIDE / RENTAL                               | PARCEL                  | HELPER                                                                                           |
| -------------------- | ------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------ |
| Start state          | REQUESTED, or SCHEDULED if booked for later | same                    | same                                                                                             |
| DRIVER_ARRIVED means | at the passenger                            | at the sender           | at the first task place                                                                          |
| Before IN_PROGRESS   | ride OTP from the passenger (OTP_VERIFIED)  | parcel photo            | goods only: first task started (skips OTP_VERIFIED). Customer rides along: ride OTP, as for RIDE |
| COMPLETED requires   | driver ends the trip                        | receiver's delivery OTP | customer's delivery OTP, or every task DONE or SKIPPED with nothing to deliver                   |

Child tables (`ride_stops`, `ride_tasks`, `task_purchases`, `parcel_details`) are always locked **after** their ride row. This adds them right after `rides` in the global lock order (needs your approval, see the end of this file).

## 8. Mumbai-specific points (verify before pilot)

- **Autos:** to my knowledge, autorickshaws aren't allowed to operate in Mumbai's island city (roughly south of Bandra and Sion). So service areas must be **per vehicle type** (new table `service_area_vehicle_types`) (Q60).
- **Bike taxis:** my understanding is that Maharashtra's 2025 bike-taxi rules allow **electric bikes only**, under a licence. Please verify (Q61). Helper and parcel trips carry goods, not passengers, so they may fall under different rules. Ask a lawyer.
- **Fares:** Maharashtra may cap surge or tie aggregator fares to official taxi and auto rates. Check before setting fare rules (Q62). The fares in the PDF are only examples.

## 9. Changes approved by the owner (2026-12-24, done)

1. **Lock order** in `docs/ai/LOOP_AND_DEADLOCK_RULES.md` §B1 is updated (decision D-031, replacing D-008): users → rides → **ride_stops → ride_tasks → task_purchases → parcel_details** → ride_requests → drivers → vehicles → coupons → payments → wallets.
2. **App permissions** for Helper, Parcel receivers, booked-for passengers, scheduled bookings and chat are added in `docs/APP_PERMISSIONS.md` §12 (decision D-034).
3. **State machine** gains `SCHEDULED` and the per-service rules in §7. Terminal states don't change.
