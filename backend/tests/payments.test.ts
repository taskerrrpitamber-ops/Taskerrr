import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDispatchService } from '../src/modules/dispatch/dispatch.service.ts';
import { createPaymentsService } from '../src/modules/payments/payments.service.ts';
import { findServiceAreaAt } from '../src/modules/pricing/pricing.repository.ts';
import { dbOf } from '../src/db/client.ts';
import {
  bookRide,
  createZone,
  eastOfPickup,
  goOnline,
  makeApprovedDriver,
  makeCustomer,
  PICKUP,
} from './fixtures.ts';
import { bearer, makeTestApp } from './helpers.ts';

const t = makeTestApp();
const api = () => request(t.app);
const dispatch = createDispatchService({ pool: t.pool });
const payments = createPaymentsService({
  pool: t.pool,
  gateway: t.gateway,
  publisher: t.publisher,
});
let zoneId: string;
beforeAll(async () => {
  await createZone(t);
  // Earlier test files may have created an identical zone: set the commission on the one the server picks.
  zoneId = ((await findServiceAreaAt(dbOf(t.pool), PICKUP.lng, PICKUP.lat)) as { id: string }).id;
  await t.pool.query('UPDATE fare_rules SET commission_bps = 2000 WHERE service_area_id = $1', [
    zoneId,
  ]); // 20% for these tests
});
afterAll(() => t.close());

async function completedRide(paymentMethod: 'CASH' | 'UPI' = 'CASH') {
  const c = await makeCustomer(t);
  const { ride } = await bookRide(t, c.token, { paymentMethod });
  const d = await makeApprovedDriver(t);
  await goOnline(t, d, eastOfPickup(0.05)).expect(200);
  const [offerId] = await dispatch.createOffersForRound(ride.id, 1, [
    { driverId: d.driverId, pickupDistanceMeters: 50 },
  ]);
  const step = (path: string, body: object = {}) =>
    api().post(path).set(bearer(d.token)).send(body);
  await step(`/api/v1/drivers/me/offers/${offerId}/accept`).expect(200);
  await step(`/api/v1/rides/${ride.id}/start-pickup`).expect(200);
  await step(`/api/v1/rides/${ride.id}/arrived`).expect(200);
  const { otp } = (await api().get(`/api/v1/rides/${ride.id}/otp`).set(bearer(c.token))).body;
  await step(`/api/v1/rides/${ride.id}/verify-otp`, { otp }).expect(200);
  const done = (await step(`/api/v1/rides/${ride.id}/complete`).expect(200)).body;
  return {
    c,
    d,
    rideId: ride.id as string,
    totalPaise: done.totalPaise as number,
    farePaise: done.finalFare.farePaise as number,
  };
}

const webhook = (body: string, signature: string) =>
  api()
    .post('/api/v1/payments/webhooks/fake')
    .set('Content-Type', 'application/json')
    .set('x-fake-signature', signature)
    .send(body);

async function paymentRows(rideId: string) {
  return (
    await t.pool.query(
      'SELECT payment_status, payment_method FROM payments WHERE ride_id = $1 ORDER BY created_at',
      [rideId],
    )
  ).rows;
}

describe('driver earnings', () => {
  it('records gross, commission and net for every completed ride (full fare, D-055)', async () => {
    const { d, rideId, farePaise } = await completedRide();
    const { rows } = await t.pool.query(
      'SELECT gross_fare_paise, commission_paise, net_earning_paise FROM driver_earnings WHERE ride_id = $1',
      [rideId],
    );
    const commission = Math.round(farePaise * 0.2);
    expect(rows[0]).toEqual({
      gross_fare_paise: String(farePaise),
      commission_paise: String(commission),
      net_earning_paise: String(farePaise - commission),
    });
    const summary = (
      await api().get('/api/v1/drivers/me/earnings').set(bearer(d.token)).expect(200)
    ).body;
    expect(summary).toMatchObject({ todayRides: 1, todayNetPaise: farePaise - commission });
  });
});

describe('cash rides', () => {
  it('the driver confirms cash once; repeats change nothing', async () => {
    const { c, d, rideId, totalPaise } = await completedRide('CASH');
    for (let i = 0; i < 2; i++)
      await api().post(`/api/v1/rides/${rideId}/cash-collected`).set(bearer(d.token)).expect(200);
    expect(await paymentRows(rideId)).toEqual([
      { payment_status: 'SUCCESS', payment_method: 'CASH' },
    ]);
    expect(
      (await api().get(`/api/v1/rides/${rideId}/payment`).set(bearer(c.token)).expect(200)).body,
    ).toMatchObject({ status: 'SUCCESS', amountPaise: totalPaise });
    const { rows } = await t.pool.query(
      'SELECT cash_collected_paise FROM driver_earnings WHERE ride_id = $1',
      [rideId],
    );
    expect(Number(rows[0].cash_collected_paise)).toBe(totalPaise);
    const other = await makeApprovedDriver(t);
    await api().post(`/api/v1/rides/${rideId}/cash-collected`).set(bearer(other.token)).expect(404);
  });

  it('refuses to confirm cash on an online ride', async () => {
    const { d, rideId } = await completedRide('UPI');
    await api().post(`/api/v1/rides/${rideId}/cash-collected`).set(bearer(d.token)).expect(409);
  });
});

describe('online payments', () => {
  it('creates one checkout order, settles it by signed webhook, and refuses a second payment', async () => {
    const { c, rideId, totalPaise } = await completedRide('UPI');
    const pay = () =>
      api()
        .post(`/api/v1/rides/${rideId}/pay`)
        .set(bearer(c.token))
        .set('Idempotency-Key', `pay-${rideId}`)
        .send({ method: 'UPI' });
    const order = (await pay().expect(201)).body;
    expect(order).toMatchObject({ gateway: 'fake', amountPaise: totalPaise, currency: 'INR' });
    expect((await pay().expect(201)).body.paymentId).toBe(order.paymentId); // same waiting attempt

    const { body, signature } = await t.gateway.simulate(order.gatewayOrderId, 'PAID');
    await webhook(body, signature).expect(200);
    expect(
      (await api().get(`/api/v1/rides/${rideId}/payment`).set(bearer(c.token))).body.status,
    ).toBe('SUCCESS');
    expect((await pay().expect(409)).body.error.code).toBe('ALREADY_PAID');
  });

  it('applies the same webhook exactly once, even when delivered 10 times at once (AI rule R-71)', async () => {
    const { c, rideId } = await completedRide('UPI');
    const order = (
      await api()
        .post(`/api/v1/rides/${rideId}/pay`)
        .set(bearer(c.token))
        .set('Idempotency-Key', `pay-${rideId}`)
        .send({ method: 'UPI' })
        .expect(201)
    ).body;
    const { body, signature } = await t.gateway.simulate(order.gatewayOrderId, 'PAID');
    const results = await Promise.all(Array.from({ length: 10 }, () => webhook(body, signature)));
    expect(results.every((r) => r.status === 200)).toBe(true);
    const eventId = JSON.parse(body).id;
    const { rows } = await t.pool.query(
      'SELECT count(*)::int AS n FROM payment_events WHERE gateway_event_id = $1',
      [eventId],
    );
    expect(rows[0].n).toBe(1);
    expect(await paymentRows(rideId)).toEqual([
      { payment_status: 'SUCCESS', payment_method: 'UPI' },
    ]);
  });

  it('rejects a bad signature and flags an amount mismatch for review', async () => {
    const { c, rideId } = await completedRide('UPI');
    const order = (
      await api()
        .post(`/api/v1/rides/${rideId}/pay`)
        .set(bearer(c.token))
        .set('Idempotency-Key', `pay-${rideId}`)
        .send({ method: 'UPI' })
        .expect(201)
    ).body;
    const { body } = await t.gateway.simulate(order.gatewayOrderId, 'PAID');
    await webhook(body, 'f'.repeat(64)).expect(400);
    const tampered = JSON.stringify({ ...JSON.parse(body), id: 'evt_tampered', amountPaise: 1 });
    await webhook(tampered, t.gateway.signWebhook(tampered)).expect(200);
    expect(await paymentRows(rideId)).toEqual([
      { payment_status: 'NEEDS_REVIEW', payment_method: 'UPI' },
    ]);
  });

  it('accepts a correctly signed checkout result from the app, and nothing else', async () => {
    const { c, rideId } = await completedRide('UPI');
    const order = (
      await api()
        .post(`/api/v1/rides/${rideId}/pay`)
        .set(bearer(c.token))
        .set('Idempotency-Key', `pay-${rideId}`)
        .send({ method: 'CARD' })
        .expect(201)
    ).body;
    const verify = (signature: string) =>
      api()
        .post(`/api/v1/payments/${order.paymentId}/verify`)
        .set(bearer(c.token))
        .send({ gatewayPaymentId: 'pay_test_123456', signature });
    await verify('0'.repeat(64)).expect(400);
    const ok = await verify(t.gateway.signCheckout(order.gatewayOrderId, 'pay_test_123456')).expect(
      200,
    );
    expect(ok.body.status).toBe('SUCCESS');
    const stranger = await makeCustomer(t);
    await api()
      .post(`/api/v1/payments/${order.paymentId}/verify`)
      .set(bearer(stranger.token))
      .send({ gatewayPaymentId: 'pay_x_1', signature: 'a'.repeat(64) })
      .expect(404);
  });

  it('blocks the next booking until an online ride is paid (Q21)', async () => {
    const { c, rideId } = await completedRide('UPI');
    const blocked = await bookRide(t, c.token);
    expect(blocked.res.status).toBe(409);
    expect(blocked.res.body.error).toMatchObject({ code: 'UNPAID_DUES', details: { rideId } });
    const order = (
      await api()
        .post(`/api/v1/rides/${rideId}/pay`)
        .set(bearer(c.token))
        .set('Idempotency-Key', `pay-${rideId}`)
        .send({ method: 'UPI' })
        .expect(201)
    ).body;
    await api()
      .post(`/api/v1/dev-payments/${order.gatewayOrderId}/succeed`)
      .set(bearer(c.token))
      .expect(200);
    expect((await bookRide(t, c.token)).res.status).toBe(201);
  });
});

describe('reconciliation (loop rules B4)', () => {
  it('settles a payment whose webhook never came, and sends long-stuck ones to review', async () => {
    const paid = await completedRide('UPI');
    const o1 = (
      await api()
        .post(`/api/v1/rides/${paid.rideId}/pay`)
        .set(bearer(paid.c.token))
        .set('Idempotency-Key', `pay-${paid.rideId}`)
        .send({ method: 'UPI' })
        .expect(201)
    ).body;
    await t.gateway.simulate(o1.gatewayOrderId, 'PAID'); // paid at the gateway, webhook lost
    await t.pool.query(
      "UPDATE payments SET created_at = NOW() - INTERVAL '6 minutes' WHERE id = $1",
      [o1.paymentId],
    );

    const stuck = await completedRide('UPI');
    const o2 = (
      await api()
        .post(`/api/v1/rides/${stuck.rideId}/pay`)
        .set(bearer(stuck.c.token))
        .set('Idempotency-Key', `pay-${stuck.rideId}`)
        .send({ method: 'UPI' })
        .expect(201)
    ).body;
    await t.pool.query(
      "UPDATE payments SET created_at = NOW() - INTERVAL '61 minutes', reconcile_attempts = 2 WHERE id = $1",
      [o2.paymentId],
    );

    await payments.reconcile();
    expect(await paymentRows(paid.rideId)).toEqual([
      { payment_status: 'SUCCESS', payment_method: 'UPI' },
    ]);
    expect(await paymentRows(stuck.rideId)).toEqual([
      { payment_status: 'NEEDS_REVIEW', payment_method: 'UPI' },
    ]);
  });
});
