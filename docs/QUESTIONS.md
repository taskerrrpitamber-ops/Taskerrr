# Open Questions — Taskerrr

**For:** you, the project owner.
**How to answer:** reply in chat, e.g. `Q4: bike, auto, cab` or `Q9: b`, or write under **Answer:** here.
Every question you skip uses its **Default**, and AI agents follow that default until you change it. Answered questions move into [DECISIONS.md](DECISIONS.md).
**★** = changes the database or the plan. Answer these first.
**Using the default since** = the code already follows that default (where and since which phase). Answering such a question may mean changing built code.

---

## A. Product and scope

**Q1 ★ Name and scope.** Is "Taskerrr" the product name? Is v1 passenger rides only? The name suggests tasks or errands too.
Default: Name is Taskerrr. v1 is passenger rides only. `rides.service_type` (default `RIDE`) is added now, so parcels or tasks can come later without a rewrite.
**Answer (2026-12-24):** Name is Taskerrr. Launching first in Mumbai, with more services than a plain ride app (see Q5, Q8). Don't describe it as a copy of another app.

**Q2 ★ Project type.** Is this a college or learning project (it's in an "EduPro" folder), or a real commercial launch?
This decides how much legal, KYC, payout and scale work we do.
Default: build it like a real product, but leave legal and payout automation to Phase 14.
**Answer (2026-12-24):** Real product. Legal and payout automation in Phase 14.

**Q3 Pilot city.** Default: Lucknow, as in the PDF's examples. One city first.
**Answer (2026-12-24):** Mumbai. Mumbai-specific questions are Q60–Q62.

**Q4 Vehicle types at launch.** Default: Bike, Auto, Mini cab. Sedan and SUV can be switched on later from admin.
**Answer (2026-12-24):** Bike, Auto, Mini cab. Sedan and SUV switched on later from admin.

**Q5 Not in v1?** Default: no scheduled rides, multi-stop rides, booking for someone else, rentals, parcels, intercity or shared rides.
**Answer (2026-12-24):** All of these are IN v1: scheduled rides, multi-stop rides, booking for someone else, rentals, parcels. (Intercity and shared rides weren't mentioned, so they stay out.) Design: [V1_SERVICES.md](V1_SERVICES.md).

**Q6 Customer website.** Full booking, or just info pages and app download links?
Default: info pages + login + booking + ride history, built after the mobile apps (Phase 13).
**Answer (2026-12-24):** As default. Built after the mobile apps (Phase 13).

**Q7 Languages.** Default: English UI, with all text kept in translation files so Hindi can be added easily.
**Answer (2026-12-24):** As default. (Marathi could be added the same way for Mumbai.)

**Q8 Differentiators.** Do you already know anything that should shape the database now?
**Answer (2026-12-24):** Yes: **Taskerrr Helper**. A helper does tasks for the customer (e.g. buys food from a particular shop and brings it). The customer pays only for the product; the helper charges for the time spent on tasks. Tasks are added while booking, and more can be added later. Design: [V1_SERVICES.md](V1_SERVICES.md) §1; questions Q40–Q54.

## B. Business rules

**Q9 ★ How drivers pay the platform.** (a) commission % per ride, (b) daily or weekly subscription, (c) both.
Default: (a), with the percentage configurable per city and vehicle type. The data model leaves room for (b).
**Using the default since** Phase 6. Each fare rule has a commission percentage; it is 0 for now (Q74).
Answer:

**Q10 Payment methods at launch.** Default: cash + online (UPI and cards through Razorpay). The in-app wallet comes in Phase 6.
**Using the default since** Phase 6. Cash, UPI and card (through the payment interface), plus the wallet.
Answer:

**Q11 ★ Final price.** A fixed upfront quote, or recalculated from the actual distance and time?
Default: charge the upfront quote. Recalculate only if actual distance or time is more than 20% above the estimate, or the drop location changes.
**Using the default since** Phase 5. The quote is charged; the fare is recalculated only when the trip runs more than 20% over.
Answer:

**Q12 Surge pricing.** Manual (an admin sets the multiplier per area) or automatic (based on demand and supply)?
Default: manual.
**Using the default since** Phase 3. Surge is a number an admin sets per fare rule; never below 1.0x.
Answer:

**Q13 Rounding.** Default: round the final fare half-up to the nearest whole rupee.
**Using the default since** Phase 3. Fares are rounded half-up to the nearest whole rupee.
Answer:

**Q14 Cancellation fees and penalties.** For customers who cancel late, and drivers who cancel often?
Default: none in v1. Reasons and rates are recorded so fees can be added later.
**Using the default since** Phase 5. No cancellation fees; the reason and who cancelled are recorded.
Answer:

**Q15 Waiting charges** after the driver arrives. Default: none in v1. Arrival time is recorded.
**Using the default since** Phase 5. No waiting charges; arrival time is recorded.
Answer:

**Q16 ★ Driver cancels after accepting.** Auto-search for a new driver?
Default: yes, up to 2 times, never re-offering to drivers who already declined or cancelled. After that the ride is cancelled and the customer is asked to rebook.
**Using the default since** Phase 5. A driver cancel restarts the search, at most 2 times, never re-offering to the same drivers.
Answer:

**Q17 Dispatch settings.** Offer to the 5 nearest drivers at a time, a 20-second window to accept, 3 rounds at 3 / 5 / 8 km (about 1 minute in total).
Default: yes, as written.
**Using the default since** Phase 4. 3 rounds (3, 5, 8 km), 5 drivers a round, 20 seconds per offer.
Answer:

**Q18 Drop location before accepting.** Should drivers see where the ride goes before they accept?
Default: yes, the area and trip distance. The exact address after accepting.
**Using the default since** Phase 4. Offers show an approximate pickup (about 1 km) and distances; exact places after accepting.
Answer:

**Q19 Rider–driver contact.** Default: v1 shows phone numbers only during an active ride. Masked calling (a calling provider) comes before the public launch.
Answer:

**Q20 Two-way ratings.** Customers rate drivers and drivers rate customers? Default: yes.
**Using the default since** Phase 7. Customers rate drivers and drivers rate customers.
Answer:

**Q21 Unpaid dues** (e.g. an online payment failed). Block the next booking until it's paid? Default: yes.
**Using the default since** Phase 6. An unpaid online ride blocks the next booking until it is paid.
Answer:

**Q22 ★ Driver documents required.** Default: driving licence, vehicle RC, insurance and a profile selfie. Aadhaar or PAN only through a KYC provider (e.g. DigiLocker) later. We never store Aadhaar images ourselves.
**Using the default since** Phase 2. Licence and profile photo per driver; RC and insurance per vehicle.
Answer:

**Q23 Safety features in v1.** Default: SOS button (alerts admin and the emergency contact), share-trip link, ride OTP.
**Using the default since** Phase 5. SOS (admins + emergency contacts by SMS), share-trip link and ride OTP are built.
Answer:

**Q24 Admin roles.** One ADMIN role, or split into SUPER_ADMIN, OPS, SUPPORT and FINANCE?
Default: one ADMIN now. The code is built so splitting later is just configuration.
**Using the default since** Phase 1. One ADMIN role; permissions sit in one table so it can be split later.
Answer:

**Q25 Driver payouts.** Default: weekly. Bank transfers are done by hand and recorded in admin; automated payouts come later.
**Using the default since** Phase 6. Admin previews and records payouts; the bank transfer itself is done by hand.
Answer:

## C. Technical

**Q26 ★ Team.** Solo or a team? How many people on mobile and on backend? How comfortable are you with React Native, Node.js and Postgres?
This changes the phase order and how much explanation the AI writes in code.
Answer:

**Q27 Timeline.** Is there a deadline for a first demo or pilot? (Submission date if it's a college project.)
Answer:

**Q28 ORM.** Drizzle (recommended: works well with raw SQL for PostGIS) or Prisma (weak PostGIS support)?
Default: Drizzle.
**Using the default since** Phase 0. Drizzle, with raw SQL for PostGIS.
Answer:

**Q29 Maps provider.** Google Maps, Mapbox, or an India-focused one (Ola Maps, Mappls)?
Default: Google Maps behind a swappable interface; compare costs before the pilot.
**Using the default since** Phase 3. A fake maps provider (straight-line estimates) until you confirm the provider and key (Q70).
Answer:

**Q30 SMS OTP provider.** Default: MSG91 (sending SMS in India requires DLT registration). In development the OTP is printed in the logs.
**Using the default since** Phase 1. In development the login OTP is printed on the developer's computer; no SMS is sent.
Answer:

**Q31 Hosting.** Default: local Docker → staging on a simple platform (Render or Railway) → production on AWS Mumbai (ap-south-1).
Answer:

**Q32 File storage.** S3 for everything, or Cloudinary for profile photos?
Default: S3 only, with a private bucket for documents.
Answer:

**Q33 ★ Money format.** Integer paise everywhere (recommended) or DECIMAL rupees?
Default: integer paise.
**Using the default since** Phase 0. All money is stored and calculated as whole paise.
Answer:

**Q34 Monorepo tooling.** pnpm + Turborepo? Default: yes.
**Using the default since** Phase 0. One repo with pnpm workspaces and Turborepo.
Answer:

**Q35 Git.** May the AI run `git init` and set up `.gitignore`? Will you create a GitHub repo for CI?
Default: yes to local git; you create the GitHub remote.
**Using the default since** Phase 0. Local git; you created the GitHub remote and every push is approved by you in chat.
Answer:

## D. AI workflow

**Q36 AI tools.** Only Claude Code, or also Cursor, Copilot or others?
Default: Claude Code only. If you use others, I'll add `AGENTS.md` / `.cursor/rules` that point to the same rule files.
Answer:

**Q37 Enforce the AI permission book?** Claude Code settings can technically block some RED actions (reading `.env`, `git push`, `rm -rf`) instead of relying only on the written rules.
Default: yes, add a project `.claude/settings.json` with deny rules.
Answer:

**Q38 AI tolerance numbers.** Are the limits in LOOP_AND_DEADLOCK_RULES.md Part A OK (3 attempts per error, 3 hypotheses per bug, then stop and report)?
Default: yes.
**Using the default since** Phase 0. The loop and tolerance numbers are in the code (backend/src/config/limits.ts).
Answer:

## E. Legal and compliance (matters if Q2 = commercial)

**Q39 Before the pilot:** an aggregator licence for the pilot state, whether bike taxis are allowed there (rules differ by state), GST registration, a privacy policy under India's DPDP Act, driver and passenger insurance.
Default: doesn't block development, but must be done before the Phase 14 pilot.
Answer:

---

## F. Taskerrr Helper (design: [V1_SERVICES.md](V1_SERVICES.md) §1)

**Q40 ★ Who can be a helper?** (a) any approved bike driver who switches on "helper mode", (b) a separate helper sign-up that can also work on foot or by bicycle, (c) both.
Default: (a). It reuses driver onboarding and dispatch, with an extra helper verification step.
**Answer (2026-12-24):** (a). Existing bike drivers who switch on helper mode.

**Q41 ★ How does the item money reach the shop?** (a) the customer pays the shop directly by UPI (the helper scans the shop's QR, the customer's app opens UPI), so Taskerrr never holds item money; (b) the helper pays from their own pocket and the customer reimburses through the app; (c) the customer prepays into the app and Taskerrr pays the shop.
Default: (a), with (b) as a fallback for cash-only shops, capped at ₹500 per booking. (c) means holding customer money for third parties, which brings payment-regulation work.
**Answer (2026-12-24):** (a). UPI direct to the shop. (Cash fallback: see Q65.)

**Q42 ★ Helper fee formula.** Default: base fee + km travelled × per-km rate + billed task minutes × per-minute rate, with a minimum fee. What base and per-minute rates do you have in mind? (Example only: ₹30 base, ₹2/min.)
**Answer (2026-12-24):** The price is calculated from the tasks' time, the distance, and the traffic in the area. Formula: [V1_SERVICES.md](V1_SERVICES.md) §1.3. The exact rupee rates are still to be set in admin.

**Q43 Billed time rules.** Default: the timer runs only from "Start task" (helper within 150 m of the place) to "End task". Travel is paid through the km rate plus traffic-aware travel minutes (from the Q42 answer). A task over 60 minutes pauses and asks the customer to extend. Waiting at the customer's door over 3 minutes is billed.
Answer:

**Q44 Adding tasks later.** Default: allowed while the booking is active. The helper can accept or decline each added task. At most 5 tasks and 3 hours per booking.
Answer:

**Q45 Spend limit.** Default: the customer sets a maximum item cost per buying task. A bill above it needs the customer's approval in the app before the helper buys.
Answer:

**Q46 ★ Allowed and banned tasks.** Default banned: alcohol, tobacco and vapes, prescription medicines without a prescription photo, cash or bank withdrawals, jewellery and valuables, illegal items, weapons, items over 10 kg or too big for a bike, entering the customer's home, pretending to be the customer. Allowed: buy and bring (food, groceries, medicines with a prescription), pick up and drop (documents, keys, small items), waiting in a queue. Anything to add or remove?
Answer:

**Q47 Proof.** Default: bill photo for every purchase, item photo at pickup, customer's delivery OTP at handover.
Answer:

**Q48 Item unavailable.** Default: the helper messages or calls from the app; the customer chooses a substitute or skips. Time already spent is billed.
Answer:

**Q49 Cancelling after an item is bought.** Default: the customer still pays for the item bought and the time so far. The helper delivers the item or the customer pays a return fee.
Answer:

**Q50 Does the helper ever carry the customer?** (E.g. "take me to the market and wait".)
Default: no. Helper bookings carry only goods; "drive me around and wait" is a Rental.
**Answer (2026-12-24):** Both. A helper can carry goods, and can also carry the customer. Design: [V1_SERVICES.md](V1_SERVICES.md) §1.5; details in Q64.

**Q51 In-app chat.** Default: chat with photos for Helper and Parcel bookings; also for rides, instead of sharing phone numbers.
**Using the default since** Phase 7. Chat with photos is built for rides in both apps; Helper and Parcel will use the same chat.
Answer:

**Q52 Extra helper verification.** Default: a police verification certificate in addition to the driver documents, because helpers handle customers' goods.
Answer:

**Q53 Commission on helper bookings.** Default: the same commission model as rides (Q9), on the helper fee only, never on item cost.
Answer:

**Q54 Choosing the shop.** Default: the customer picks a specific shop on the map, or writes "any nearby shop selling X" and the helper picks the closest.
Answer:

## G. Scheduled, multi-stop, someone else, rentals, parcels (design: [V1_SERVICES.md](V1_SERVICES.md) §2–6)

**Q55 Scheduled bookings.** Default: 30 minutes to 7 days ahead, at most 3 upcoming per customer, driver search starts 15 minutes before, NO_DRIVER_FOUND if nobody accepts by 10 minutes after the time.
**Using the default since** Phase 8 slice A. 30 minutes to 7 days ahead, at most 3 upcoming, search starts 15 minutes before (worker, every minute). Not yet: searching until 10 minutes after the time; today the normal search runs once (about 1 minute), see Q86.
Answer:

**Q56 Multi-stop.** Default: up to 3 stops between pickup and drop, 3 free waiting minutes per stop, then per-minute charges. (This changes Q15's "no waiting charges" for multi-stop only.)
**Using the default since** Phase 8 slice B1. Up to 3 stops, each inside a served area; the fare covers the whole route through them. The waiting rate per minute is the fare rule's time rate (no separate waiting rate yet). Waiting is charged from slice B2.
Answer:

**Q57 Booking for someone else.** Default: the passenger gets an SMS with the tracking link and ride OTP and doesn't need an account. The booker pays online, or the passenger pays cash.
Answer:

**Q58 Rentals.** Default: mini cab and auto; packages 1 h/10 km, 2 h/20 km, 4 h/40 km, 8 h/80 km; extra km and minutes charged. Bike rentals too?
Answer:

**Q59 Parcels.** Default: bike up to 10 kg, auto up to 20 kg; the sender pays; parcel photo at pickup; receiver's OTP at delivery; same banned items as Q46.
Answer:

## H. Mumbai (verify before pilot)

**Q60 Autos and zones.** To my knowledge, autos can't operate in the island city (roughly south of Bandra and Sion).
Default: service zones per vehicle type, so autos aren't offered there.
Answer:

**Q61 ★ Bike taxis in Maharashtra.** My understanding is that the 2025 state rules allow electric bikes only, under a licence. Will your bike riders use e-bikes? Please confirm the current rules.
Default: assume e-bikes for passenger rides. Helper and parcel trips may use any bike, if the rules allow (check with a lawyer).
Answer:

**Q62 Fare rules.** Maharashtra may cap surge or tie aggregator fares to official taxi and auto rates.
Default: fares, minimums and surge caps are all set per zone in admin; real numbers come once you've checked the rules.
**Using the default since** Phase 3. The dev seed uses placeholder fares; real Mumbai numbers come from you.
Answer:

## I. Follow-ups from your answers (2026-12-24)

**Q63 Helper final price and traffic.** (a) The final fee uses the actual travel and task minutes, with travel minutes capped at 1.5× the traffic estimate; (b) the customer pays exactly the quoted estimate; (c) actual minutes with no cap.
Also: should admins be able to set an extra traffic factor for slow zones and peak hours (e.g. 1.2×)?
Default: (a), with the admin traffic factor available but switched off at launch.
**Answer (2026-12-24):** (a). Capped actual time. (Admin traffic factor: default, available but off at launch.)

**Q64 Customer riding along with a helper.**
- Only on bikes, or can a helper booking also use an auto or mini cab when the customer comes along?
- Can the customer join for only part of the booking (e.g. dropped home before the last task)?
- Is there a maximum length for a ride-along booking?
Default: bikes only, the customer rides the whole booking, maximum 3 hours (same as Q44).
**Answer (2026-12-24):** Not only bikes; any vehicle type. I read this as: helper mode is open to drivers of bikes, autos and mini cabs, which updates Q40. Owner confirmed (2026-12-24): any vehicle. Partial ride-along and the maximum length still use the defaults.

**Q65 Cash-only shops.** UPI-direct is the only item payment in v1, so cash-only shops can't be used. Add a cash fallback later (the helper pays and the customer reimburses through the app, capped at ₹500)?
Default: no fallback in v1; revisit after the pilot.
**Answer (2026-12-24):** Yes, a cash fallback in v1, capped at ₹500 per booking.

## J. From Phase 1 (2026-12-24)

**Q66 OTP limit per IP.** Many Indian mobile users share one public IP (carrier NAT), so "10 codes per day per IP" could block whole neighbourhoods. The apps now send a device id, and the limit counts per device when one is sent, falling back to IP otherwise.
Default: keep 10 per day per device; raise the IP-only fallback to 200 per day. (Changing this number needs your OK under the loop rules.)
Answer:

**Q67 New limits I had to pick in Phase 1.** At most 20 saved places per user; a refresh token re-sent within 10 seconds counts as an app retry, not theft. OK?
Default: yes.
**Using the default since** Phase 1. At most 20 saved places; a refresh token re-sent within 10 seconds counts as a retry.
Answer:

## K. From Phase 2 (2026-12-24)

**Q68 Real file storage.** Driver documents currently go to a local folder (development only). For real phones and the pilot we need S3 (or similar), which means adding the AWS S3 SDK as a dependency and creating a private bucket in AWS Mumbai.
Default: S3 in ap-south-1 with a private bucket; I add the SDK when you say yes. You create the bucket and keys (I never touch real cloud accounts).
**Using the default since** Phase 2. Uploads use local storage on the developer's computer (development only).
Answer:

**Q69 Upload limits I picked.** Files up to 10 MB (JPEG, PNG or PDF), and at most 10 unfinished uploads per driver per day. Also from Phase 3: at most 30 fare quotes per user per minute (map lookups cost money). OK?
Default: yes.
**Using the default since** Phase 2. Files up to 10 MB (JPEG, PNG, PDF), 10 unfinished uploads a day; 30 quotes a minute (Phase 3).
Answer:

## L. From Phase 3 (2026-12-24)

**Q70 ★ Maps provider and key (blocks the customer map screens).** Q29's default is Google Maps. To build the map, place search and real road distances, I need: (1) your confirmation of the provider, (2) a Maps API key you create and put in `backend/.env` (I never read that file), and (3) your OK to add `react-native-maps` to the customer app. Calls cost money per request, so I'll keep using the fake provider in tests.
Default: wait; keep the fake provider until you confirm.
**Using the default since** Phase 4. Pickup is the phone's current location and drop is a saved place; no map yet.
Answer:

## M. From Phase 4 (2026-12-24)

**Q71 Coupon after a cancelled ride.** If a customer books with a coupon and then cancels, do they get the coupon back?
Default: yes, the coupon is returned when the customer cancels before the trip starts.
**Using the default since** Phase 4. A customer cancelling before the trip starts gets the coupon back.
Answer:

**Q72 Who pays for coupon discounts?** Drivers see and earn the full fare, and Taskerrr absorbs the discount; or the discount is shared with the driver.
Default: Taskerrr absorbs it; drivers always get the full fare.
**Using the default since** Phase 6. Drivers earn on the full fare; Taskerrr pays for coupon discounts.
Answer:

## N. From the Phase 4 apps (2026-12-25)

**Q73 Background location for drivers.** Drivers must keep sharing location when the screen is off. That needs a "development build" of the driver app (Expo EAS, free tier is enough to start), an Android foreground-service notification ("You are online"), and a Play Store location declaration later. It needs an Expo account that you create.
Default: build it right after you create the Expo account; until then location is shared only while the app is open.
**Using the default since** Phase 4. Drivers share location only while the app is open.
Answer:

## O. From Phase 6 (2026-12-27)

**Q74 ★ Commission rate.** What percentage of each fare does Taskerrr keep (per vehicle type if different)? It is stored per zone and vehicle type and is 0% until you decide.
Default: 0% for now (drivers keep everything) until you choose.
**Using the default since** Phase 6. Commission is 0%: drivers keep the whole fare.
Answer:

**Q75 Razorpay test keys.** To try real UPI/card payments (Razorpay test mode is free), create a Razorpay account and put `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` in `backend/.env`, then set `PAYMENT_PROVIDER=razorpay`. Webhooks also need a public URL for the API (a tunnel like ngrok in development, or the staging server later).
Default: keep the fake gateway until you have the keys.
**Using the default since** Phase 6. The fake test gateway; Razorpay code exists but has never run against Razorpay.
Answer:

**Q76 Wallet limits and rules.** The Taskerrr wallet is "closed": money can only be spent on Taskerrr and never withdrawn as cash, which keeps it outside RBI's prepaid-wallet licence (worth confirming with your CA or lawyer in Phase 14). Limits now: top-up ₹10 to ₹10,000 at a time, balance at most ₹10,000.
Default: closed wallet with those limits; refunds go to the wallet in v1.
**Using the default since** Phase 6. Top-up ₹10 to ₹10,000, balance at most ₹10,000; refunds go to the wallet.
Answer:

**Q77 Paying by wallet without enough balance.** A customer books with "Wallet" and their balance is lower than the fare. Should booking be refused up front, or allowed and charged at the end?
Default: allowed; the wallet is charged when the ride completes, and if it is short the ride stays unpaid and the customer must pay (top up or UPI) before booking again (Q21).
**Using the default since** Phase 6. Booking by wallet with a short balance is allowed; if still short at the end, the ride stays unpaid.
Answer:

**Q78 In-app Razorpay checkout.** Paying by UPI/card inside the app needs either Razorpay's React Native SDK (a new dependency that only works in a development build, see Q73) or a small Razorpay checkout web page opened from the app (no native dependency). Both need your approval for the new code or dependency.
Default: decide when the Razorpay test keys arrive (Q75); until then the apps use the development test gateway and show "online payment is not switched on yet" for Razorpay.
**Using the default since** Phase 6. The apps pay through the development test gateway.
Answer:

## P. From Phase 7 (2026-12-28)

**Q79 Rating rules.** Can a rating be changed later, and is there a time limit to rate a ride?
Default: a rating can't be changed, and there is no time limit.
**Using the default since** Phase 7. A rating can't be changed and has no time limit.
Answer:

**Q80 Push notifications on phones.** The backend now stores and sends notifications, but phones only get a real push once two things are set up: (1) a push service, either Firebase Cloud Messaging (needs a Firebase project and its service-account key in `.env`) or Expo's push service (works with the Expo account from Q73, no extra key at the start), and (2) the `expo-notifications` library in both apps (a new dependency) plus a development build. Which one should we use?
Default: until you answer, push uses a stand-in that prints the title on the developer's computer (never sends), and the apps show the in-app list only. My suggestion: Expo's push service first (fewer keys, same Expo account), with FCM possible later behind the same interface.
**Using the default since** Phase 7. Push only prints on the developer's computer; the apps show the in-app list.
Answer:

**Q81 Support ticket rules.** Each person can have at most 5 unresolved help requests at a time, and one conversation holds at most 200 messages. When support replies to a new request it moves to "in progress". A resolved request is closed: the person opens a new one (an admin can reopen it). OK?
Default: yes, as written.
**Using the default since** Phase 7. These limits and rules are in the support module (backend/src/config/limits.ts).
Answer:

**Q82 Chat limits I picked.** Messages up to 1,000 characters, photos up to 5 MB (JPEG or PNG), at most 20 messages a minute per person, and at most 500 messages in one conversation. If a driver cancels and another accepts, the customer starts a new conversation with the new driver (neither driver sees the other's messages). OK?
Default: yes, as written.
**Using the default since** Phase 7. These numbers are in backend/src/config/limits.ts and the chat module.
Answer:

## Q. Royal class (2026-12-29)

**Q83 ★ Who Taskerrr is for.** The owner said Taskerrr is an app for the royal class of society. Premium look only, a royal tier, or premium cars only?
**Answer (2026-12-29):** Premium feel plus a Royal tier. Both apps and the website look and read like a premium brand; Bike, Auto and Mini cab stay, and a new "Royal" tier adds luxury cars with top drivers at higher fares.

**Q84 ★ Royal tier rules.** Which cars and drivers qualify, and what does a Royal booking include?
Default: a new vehicle type "Royal": premium sedans and SUVs, model year 2021 or newer, each car approved by an admin. Drivers need an average of 4.8 stars or more over at least 50 rated rides, plus admin approval. Royal works for rides, scheduled rides, rentals and Helper. Royal fares are set per zone in admin like every other fare (Q62); the dev seed uses a placeholder.
**Using the default since** Phase 7 (Royal slice). Royal vehicle type; cars 2021 or newer; go-online and every dispatch round check 4.8 stars over 50 rated rides; "chauffeur" wording; dev seed placeholder fare. Not yet built: Royal for Helper and rentals (those come with their phases).
Answer:

**Q85 Premium look.** What should "premium" look like?
Default: deep navy and gold on warm ivory, serif headings with clean body text, calm and polite wording ("Your chauffeur is on the way" for Royal, plain wording elsewhere), and no bright colours except for safety and errors. Works in daylight for drivers.
Answer:

## R. From Phase 8 (2026-12-30)

**Q86 ★ How long to search for a scheduled ride.** Q55 says "NO_DRIVER_FOUND if nobody accepts by 10 minutes after the time", but the loop rules allow one search of 3 rounds (about 1 minute) and end any search after 3 minutes. So a scheduled ride that finds nobody at 15 minutes before is told "no driver" about 14 minutes early. Options: (a) keep one normal search; the customer is told at once and can rebook; (b) run up to 3 normal searches at 15, 10 and 5 minutes before (changes the dispatch numbers in the loop rules); (c) keep searching until 10 minutes after the time (needs a longer watchdog limit for scheduled rides).
Default: (a), one normal search starting 15 minutes before. A booking that still hasn't started 10 minutes after its time (for example, the customer was on another ride) is cancelled with a message, and its coupon is returned.
**Using the default since** Phase 8 slice A. In backend/src/modules/rides/scheduled.service.ts and LIMITS.scheduled.
Answer:
