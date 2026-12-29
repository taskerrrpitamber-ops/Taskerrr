import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Quote } from '@taskerrr/shared-types';
import { bearer, login, makeTestApp } from './helpers.ts';

const t = makeTestApp();
const api = () => request(t.app);
afterAll(() => t.close());

// A small test zone in central Mumbai with the PDF's illustrative bike and auto rates.
const ZONE = 'MULTIPOLYGON(((72.80 19.00, 72.90 19.00, 72.90 19.10, 72.80 19.10, 72.80 19.00)))';
const PICKUP = { lng: 72.83, lat: 19.02 };
const DROP = { lng: 72.86, lat: 19.07 };
const OUTSIDE = { lng: 77.59, lat: 12.97 };

async function addCoupon(over: Record<string, unknown> = {}) {
  const code = `T${randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
  const c = {
    discount_type: 'FLAT',
    discount_value: 5000,
    minimum_ride_amount_paise: 10_000,
    usage_limit: null,
    used_count: 0,
    per_user_limit: 1,
    ...over,
  };
  await t.pool.query(
    `INSERT INTO coupons (code, discount_type, discount_value, minimum_ride_amount_paise, usage_limit, used_count, per_user_limit, valid_from, valid_until)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW() - INTERVAL '1 day', NOW() + INTERVAL '1 day')`,
    [
      code,
      c.discount_type,
      c.discount_value,
      c.minimum_ride_amount_paise,
      c.usage_limit,
      c.used_count,
      c.per_user_limit,
    ],
  );
  return code;
}

beforeAll(async () => {
  const { rows } = await t.pool.query(
    "INSERT INTO service_areas (name, city, boundary) VALUES ('Test zone', 'Mumbai', ST_GeogFromText($1)) RETURNING id",
    [ZONE],
  );
  await t.pool.query(
    `INSERT INTO fare_rules (service_area_id, vehicle_type_id, base_fare_paise, per_km_paise, per_minute_paise, minimum_fare_paise)
     SELECT $1, id, CASE code WHEN 'BIKE' THEN 2000 ELSE 3000 END, CASE code WHEN 'BIKE' THEN 700 ELSE 1200 END,
            CASE code WHEN 'BIKE' THEN 100 ELSE 150 END, 0
     FROM vehicle_types WHERE code IN ('BIKE', 'AUTO', 'SUV', 'ROYAL')`,
    [rows[0].id],
  );
});

const quote = (token: string, body: object) =>
  api().post('/api/v1/quotes').set(bearer(token)).send(body);

describe('quotes', () => {
  it('prices every active vehicle type in the zone, server-side', async () => {
    const s = await login(t);
    const res = await quote(s.accessToken, { pickup: PICKUP, drop: DROP }).expect(201);
    const q = res.body as Quote;
    expect(q.expiresInSeconds).toBe(600);
    expect(q.distanceMeters).toBeGreaterThan(0);
    // SUV has a fare rule but its type is switched off (D-020), so it's not offered. Royal is on (Q83).
    expect(q.options.map((o) => o.vehicleType.code)).toEqual(['BIKE', 'AUTO', 'ROYAL']);
    for (const o of q.options) {
      expect(o.totalPaise % 100).toBe(0);
      expect(o.totalPaise).toBe(o.fare.farePaise);
    }
    const bike = q.options[0]?.fare;
    const expected =
      Math.round(
        (2000 +
          Math.round((q.distanceMeters * 700) / 1000) +
          Math.round((q.durationSeconds * 100) / 60)) /
          100,
      ) * 100;
    expect(bike?.farePaise).toBe(expected);
  });

  it('refuses pickups or drops outside every active zone', async () => {
    const s = await login(t);
    const res = await quote(s.accessToken, { pickup: OUTSIDE, drop: DROP }).expect(400);
    expect(res.body.error.code).toBe('OUT_OF_SERVICE_AREA');
    await quote(s.accessToken, { pickup: PICKUP, drop: OUTSIDE }).expect(400);
  });

  it('ignores any price a client sends (AI rule R-21)', async () => {
    const s = await login(t);
    const res = await quote(s.accessToken, {
      pickup: PICKUP,
      drop: DROP,
      totalPaise: 100,
      farePaise: 1,
    }).expect(201);
    expect(res.body.options[0].totalPaise).toBeGreaterThan(100);
  });

  it('stores the quote for its owner only (AI rule R-41)', async () => {
    const owner = await login(t);
    const q = (await quote(owner.accessToken, { pickup: PICKUP, drop: DROP }).expect(201))
      .body as Quote;
    const again = await api()
      .get(`/api/v1/quotes/${q.quoteId}`)
      .set(bearer(owner.accessToken))
      .expect(200);
    expect(again.body.options).toEqual(q.options);
    expect(again.body).not.toHaveProperty('userId');
    const other = await login(t);
    await api().get(`/api/v1/quotes/${q.quoteId}`).set(bearer(other.accessToken)).expect(404);
  });

  it('limits quotes to 30 per user per minute (maps lookups cost money)', async () => {
    const s = await login(t);
    for (let i = 0; i < 30; i++)
      expect((await quote(s.accessToken, { pickup: PICKUP, drop: DROP })).status).toBe(201);
    const limited = await quote(s.accessToken, { pickup: PICKUP, drop: DROP });
    expect(limited.status).toBe(429);
  });
});

describe('coupons on quotes (preview only)', () => {
  it('applies a valid code without using it up', async () => {
    const s = await login(t);
    const code = await addCoupon({ minimum_ride_amount_paise: 0 });
    const q = (
      await quote(s.accessToken, {
        pickup: PICKUP,
        drop: DROP,
        couponCode: code.toLowerCase(),
      }).expect(201)
    ).body as Quote;
    expect(q.coupon).toEqual({ code, valid: true });
    for (const o of q.options) expect(o.totalPaise).toBe(o.fare.farePaise - o.discountPaise);
    const { rows } = await t.pool.query('SELECT used_count FROM coupons WHERE code = $1', [code]);
    expect(rows[0].used_count).toBe(0);
  });

  it('explains why a code does not apply, but still quotes', async () => {
    const s = await login(t);
    const cases: Array<[Record<string, unknown> | null, RegExp]> = [
      [null, /does not exist/],
      [{ usage_limit: 5, used_count: 5 }, /fully used/],
      [{ minimum_ride_amount_paise: 10_000_000 }, /minimum/],
    ];
    for (const [over, reason] of cases) {
      const code = over ? await addCoupon(over) : 'NOSUCHCODE';
      const q = (
        await quote(s.accessToken, { pickup: PICKUP, drop: DROP, couponCode: code }).expect(201)
      ).body as Quote;
      expect(q.coupon?.valid).toBe(false);
      expect(q.coupon?.reason).toMatch(reason);
      expect(q.options.every((o) => o.discountPaise === 0)).toBe(true);
    }
  });

  it('refuses a code the user has already redeemed', async () => {
    const s = await login(t);
    const code = await addCoupon({ minimum_ride_amount_paise: 0 });
    await t.pool.query(
      'INSERT INTO coupon_redemptions (coupon_id, user_id, discount_paise) SELECT id, $2, 5000 FROM coupons WHERE code = $1',
      [code, s.user.id],
    );
    const q = (
      await quote(s.accessToken, { pickup: PICKUP, drop: DROP, couponCode: code }).expect(201)
    ).body as Quote;
    expect(q.coupon).toEqual({ code, valid: false, reason: 'You have already used this code' });
  });

  it('the database refuses to go over a coupon usage limit', async () => {
    const code = await addCoupon({ usage_limit: 1, used_count: 1 });
    await expect(
      t.pool.query('UPDATE coupons SET used_count = used_count + 1 WHERE code = $1', [code]),
    ).rejects.toThrow(/coupons_usage_within_limit/);
  });
});
