import { randomInt, randomUUID } from 'node:crypto';
import request, { type Response } from 'supertest';
import type { Quote, QuoteOption, Ride, Role } from '@taskerrr/shared-types';
import { createDispatchService } from '../src/modules/dispatch/dispatch.service.ts';
import { bearer, fakePhone, type TestApp } from './helpers.ts';

// Fast fixtures for booking and dispatch tests. Generated fake data only (AI rule R-47).

export const PICKUP = { lng: 72.83, lat: 19.02 };
export const DROP = { lng: 72.86, lat: 19.07 };

/**
 * A test zone in central Mumbai with the PDF's bike and auto rates. Returns the zone the SERVER will pick for the
 * pickup (an identical zone from an earlier test file wins the oldest-first tie-break, D-065).
 */
export async function createZone(t: TestApp): Promise<string> {
  const { rows } = await t.pool.query(
    `INSERT INTO service_areas (name, city, boundary)
     VALUES ($1, 'Mumbai', ST_GeogFromText('MULTIPOLYGON(((72.80 19.00, 72.90 19.00, 72.90 19.10, 72.80 19.10, 72.80 19.00)))'))
     RETURNING id`,
    [`Test zone ${randomUUID()}`],
  );
  await t.pool.query(
    `INSERT INTO fare_rules (service_area_id, vehicle_type_id, base_fare_paise, per_km_paise, per_minute_paise, minimum_fare_paise)
     SELECT $1, id, CASE code WHEN 'BIKE' THEN 2000 WHEN 'ROYAL' THEN 15000 ELSE 3000 END,
            CASE code WHEN 'BIKE' THEN 700 WHEN 'ROYAL' THEN 3500 ELSE 1200 END,
            CASE code WHEN 'BIKE' THEN 100 WHEN 'ROYAL' THEN 400 ELSE 150 END, 0
     FROM vehicle_types WHERE code IN ('BIKE', 'AUTO', 'ROYAL')`,
    [rows[0].id],
  );
  const { rows: picked } = await t.pool.query(
    `SELECT id FROM service_areas WHERE is_active AND ST_Covers(boundary, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography)
     ORDER BY ST_Area(boundary), created_at, id LIMIT 1`,
    [PICKUP.lng, PICKUP.lat],
  );
  return picked[0].id as string;
}

async function insertUser(t: TestApp, fullName: string | null, roles: Role[]) {
  const { rows } = await t.pool.query(
    'INSERT INTO users (phone, full_name, is_verified) VALUES ($1, $2, true) RETURNING id',
    [fakePhone(), fullName],
  );
  const userId = rows[0].id as string;
  for (const role of roles)
    await t.pool.query('INSERT INTO user_roles (user_id, role) VALUES ($1, $2)', [userId, role]);
  const token = await t.tokens.signAccessToken({ userId, sessionId: randomUUID(), roles });
  return { userId, token };
}

export const makeCustomer = (t: TestApp, fullName: string | null = 'Test Customer') =>
  insertUser(t, fullName, ['CUSTOMER']);

/** An approved driver with an approved, active vehicle selected (what "online-ready" looks like). */
export async function makeApprovedDriver(t: TestApp, vehicleTypeCode = 'BIKE') {
  const user = await insertUser(t, 'Test Driver', ['CUSTOMER', 'DRIVER']);
  const { rows: d } = await t.pool.query(
    `INSERT INTO drivers (user_id, licence_number, verification_status) VALUES ($1, $2, 'APPROVED') RETURNING id`,
    [user.userId, `MH01${randomInt(10 ** 10, 10 ** 11 - 1)}`],
  );
  const driverId = d[0].id as string;
  const { rows: v } = await t.pool.query(
    `INSERT INTO vehicles (driver_id, vehicle_type_id, registration_number, brand, model, color, manufacturing_year, verification_status)
     SELECT $1, id, $2, 'TestBrand', 'T1', 'Black', 2022, 'APPROVED' FROM vehicle_types WHERE code = $3 RETURNING id`,
    [
      driverId,
      `MH${randomInt(10, 99)}T${randomInt(100_000, 999_999)}`.slice(0, 10),
      vehicleTypeCode,
    ],
  );
  const vehicleId = v[0].id as string;
  await t.pool.query('UPDATE drivers SET active_vehicle_id = $2 WHERE id = $1', [
    driverId,
    vehicleId,
  ]);
  // Approved papers, so the driver passes the go-online checklist.
  const papers = [
    ['DRIVING_LICENCE', false],
    ['PROFILE_PHOTO', false],
    ['VEHICLE_RC', true],
    ['VEHICLE_INSURANCE', true],
  ] as const;
  for (const [type, forVehicle] of papers) {
    await t.pool.query(
      `INSERT INTO driver_documents (driver_id, vehicle_id, document_type, storage_key, content_type, size_bytes, uploaded_at, verification_status)
       VALUES ($1, $2, $3, $4, 'application/pdf', 100, NOW(), 'APPROVED')`,
      [
        driverId,
        forVehicle ? vehicleId : null,
        type,
        `driver-documents/${driverId}/${randomUUID()}.pdf`,
      ],
    );
  }
  return { ...user, driverId, vehicleId };
}

export async function quoteFor(t: TestApp, token: string, couponCode?: string): Promise<Quote> {
  const res = await request(t.app)
    .post('/api/v1/quotes')
    .set(bearer(token))
    .send({ pickup: PICKUP, drop: DROP, ...(couponCode ? { couponCode } : {}) })
    .expect(201);
  return res.body as Quote;
}

export async function bookRide(
  t: TestApp,
  token: string,
  opts: {
    vehicleTypeCode?: string;
    key?: string;
    couponCode?: string;
    paymentMethod?: 'CASH' | 'UPI' | 'CARD' | 'WALLET';
  } = {},
): Promise<{ res: Response; quote: Quote; option: QuoteOption; ride: Ride }> {
  const quote = await quoteFor(t, token, opts.couponCode);
  const option = quote.options.find((o) => o.vehicleType.code === (opts.vehicleTypeCode ?? 'BIKE'));
  if (!option) throw new Error('vehicle type not quoted');
  const res = await request(t.app)
    .post('/api/v1/rides')
    .set(bearer(token))
    .set('Idempotency-Key', opts.key ?? `test-${randomUUID()}`)
    .send({
      quoteId: quote.quoteId,
      vehicleTypeId: option.vehicleType.id,
      paymentMethod: opts.paymentMethod ?? 'CASH',
    });
  return { res, quote, option, ride: res.body as Ride };
}

/** A point roughly `km` east of PICKUP (1° of longitude ≈ 105 km at Mumbai's latitude). */
export const eastOfPickup = (km: number) => ({ lng: PICKUP.lng + km / 105.2, lat: PICKUP.lat });

export function goOnline(
  t: TestApp,
  driver: { token: string; vehicleId: string },
  at: { lng: number; lat: number },
) {
  return request(t.app)
    .post('/api/v1/drivers/me/online')
    .set(bearer(driver.token))
    .send({ vehicleId: driver.vehicleId, ...at });
}

type TestCustomer = Awaited<ReturnType<typeof makeCustomer>>;
type TestDriver = Awaited<ReturnType<typeof makeApprovedDriver>>;

/** Books a ride and drives it to COMPLETED through the real API. Pass a driver to reuse one (already online). */
export async function completeRide(
  t: TestApp,
  opts: { c?: TestCustomer; d?: TestDriver; paymentMethod?: 'CASH' | 'UPI' | 'WALLET' } = {},
) {
  const api = () => request(t.app);
  const c = opts.c ?? (await makeCustomer(t));
  const { ride, res } = await bookRide(t, c.token, { paymentMethod: opts.paymentMethod ?? 'CASH' });
  if (res.status !== 201) throw new Error(`booking failed: ${res.status}`);
  const d = opts.d ?? (await makeApprovedDriver(t));
  if (!opts.d) await goOnline(t, d, eastOfPickup(0.05)).expect(200);
  const [offerId] = await createDispatchService({ pool: t.pool }).createOffersForRound(ride.id, 1, [
    { driverId: d.driverId, pickupDistanceMeters: 50 },
  ]);
  const step = (path: string, body: object = {}) =>
    api().post(path).set(bearer(d.token)).send(body);
  await step(`/api/v1/drivers/me/offers/${offerId}/accept`).expect(200);
  await step(`/api/v1/rides/${ride.id}/start-pickup`).expect(200);
  await step(`/api/v1/rides/${ride.id}/arrived`).expect(200);
  const { otp } = (await api().get(`/api/v1/rides/${ride.id}/otp`).set(bearer(c.token))).body;
  await step(`/api/v1/rides/${ride.id}/verify-otp`, { otp }).expect(200);
  const done = (await step(`/api/v1/rides/${ride.id}/complete`).expect(200)).body as Ride;
  return { c, d, rideId: ride.id, ride: done };
}
