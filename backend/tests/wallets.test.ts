import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbOf } from '../src/db/client.ts';
import { grantRole } from '../src/modules/auth/roles.repository.ts';
import { createDispatchService } from '../src/modules/dispatch/dispatch.service.ts';
import { debitWallet, creditWallet } from '../src/modules/wallets/wallets.repository.ts';
import { withTransaction } from '../src/shared/transaction.ts';
import {
  bookRide,
  createZone,
  eastOfPickup,
  goOnline,
  makeApprovedDriver,
  makeCustomer,
} from './fixtures.ts';
import { bearer, login, makeTestApp } from './helpers.ts';

const t = makeTestApp();
const api = () => request(t.app);
const dispatch = createDispatchService({ pool: t.pool });
type Driver = Awaited<ReturnType<typeof makeApprovedDriver>>;
type Customer = Awaited<ReturnType<typeof makeCustomer>>;

let admin: string;
beforeAll(async () => {
  await createZone(t);
  const first = await login(t);
  await grantRole(dbOf(t.pool), first.user.id, 'ADMIN');
  admin = (await login(t, first.user.phone)).accessToken;
});
afterAll(() => t.close());

/** Books and drives a ride to COMPLETED. Pass a driver to reuse one (for payouts). */
async function completedRide(
  paymentMethod: 'CASH' | 'UPI' | 'WALLET',
  opts: { c?: Customer; d?: Driver } = {},
) {
  const c = opts.c ?? (await makeCustomer(t));
  const { ride, res } = await bookRide(t, c.token, { paymentMethod });
  expect(res.status).toBe(201);
  const d = opts.d ?? (await makeApprovedDriver(t));
  if (!opts.d) await goOnline(t, d, eastOfPickup(0.05)).expect(200);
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
  return { c, d, rideId: ride.id as string, totalPaise: done.totalPaise as number };
}

const walletOf = async (token: string) =>
  (await api().get('/api/v1/me/wallet').set(bearer(token)).expect(200)).body as {
    balancePaise: number;
    transactions: { reason: string; type: string; amountPaise: number }[];
  };

const adjust = (userId: string, amountPaise: number, key = randomUUID(), token = admin) =>
  api()
    .post(`/api/v1/admin/wallets/${userId}/adjust`)
    .set(bearer(token))
    .set('Idempotency-Key', `adjust-${key}`)
    .send({ amountPaise, reason: 'Test correction' });

const webhook = (body: string, signature: string) =>
  api()
    .post('/api/v1/payments/webhooks/fake')
    .set('Content-Type', 'application/json')
    .set('x-fake-signature', signature)
    .send(body);

const auditCount = async (action: string, entityId: string) =>
  (
    await t.pool.query(
      'SELECT count(*)::int AS n FROM audit_logs WHERE action = $1 AND entity_id = $2',
      [action, entityId],
    )
  ).rows[0].n as number;

describe('wallet top-up', () => {
  it('credits the wallet once when the top-up succeeds, even with 5 parallel webhooks', async () => {
    const c = await makeCustomer(t);
    expect(await walletOf(c.token)).toEqual({ balancePaise: 0, transactions: [] });
    const topup = () =>
      api()
        .post('/api/v1/me/wallet/topup')
        .set(bearer(c.token))
        .set('Idempotency-Key', `topup-${c.userId}`)
        .send({ amountPaise: 50_000 });
    const order = (await topup().expect(201)).body;
    expect(order).toMatchObject({ gateway: 'fake', amountPaise: 50_000, currency: 'INR' });
    expect((await topup().expect(201)).body.paymentId).toBe(order.paymentId); // same request again
    expect((await walletOf(c.token)).balancePaise).toBe(0); // nothing until the payment succeeds

    const { body, signature } = await t.gateway.simulate(order.gatewayOrderId, 'PAID');
    const results = await Promise.all(Array.from({ length: 5 }, () => webhook(body, signature)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    const wallet = await walletOf(c.token);
    expect(wallet.balancePaise).toBe(50_000);
    expect(wallet.transactions).toMatchObject([
      { type: 'CREDIT', reason: 'TOPUP', amountPaise: 50_000 },
    ]);
  });

  it('enforces the top-up limits and needs an Idempotency-Key', async () => {
    const c = await makeCustomer(t);
    const topup = (amountPaise: number, key: string | null = randomUUID()) => {
      const req = api().post('/api/v1/me/wallet/topup').set(bearer(c.token));
      if (key) req.set('Idempotency-Key', `topup-${key}`);
      return req.send({ amountPaise });
    };
    await topup(999).expect(400); // under ₹10
    await topup(1_000_001).expect(400); // over ₹10,000
    await topup(10_000, null).expect(400);
    await adjust(c.userId, 995_000).expect(200);
    const full = await topup(10_000);
    expect(full.status).toBe(409);
    expect(full.body.error.code).toBe('LIMIT_REACHED');
    await topup(5_000).expect(201);
  });
});

describe('wallet rides', () => {
  it('charges the wallet when a WALLET ride completes; a second charge is refused', async () => {
    const c = await makeCustomer(t);
    await adjust(c.userId, 100_000).expect(200);
    const { rideId, totalPaise } = await completedRide('WALLET', { c });
    const wallet = await walletOf(c.token);
    expect(wallet.balancePaise).toBe(100_000 - totalPaise);
    expect(wallet.transactions[0]).toMatchObject({
      type: 'DEBIT',
      reason: 'RIDE_PAYMENT',
      amountPaise: totalPaise,
    });
    expect(
      (await api().get(`/api/v1/rides/${rideId}/payment`).set(bearer(c.token)).expect(200)).body,
    ).toMatchObject({ status: 'SUCCESS', method: 'WALLET' });
    const again = await api().post(`/api/v1/rides/${rideId}/pay-from-wallet`).set(bearer(c.token));
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_PAID');
    expect((await walletOf(c.token)).balancePaise).toBe(100_000 - totalPaise);
  });

  it('leaves the ride unpaid when the balance is short, until the customer pays (Q21)', async () => {
    const c = await makeCustomer(t);
    const { rideId, totalPaise } = await completedRide('WALLET', { c });
    expect(
      (await api().get(`/api/v1/rides/${rideId}/payment`).set(bearer(c.token))).body.status,
    ).toBe('UNPAID');
    const short = await api().post(`/api/v1/rides/${rideId}/pay-from-wallet`).set(bearer(c.token));
    expect(short.status).toBe(409);
    expect(short.body.error.code).toBe('INSUFFICIENT_BALANCE');
    expect((await bookRide(t, c.token)).res.body.error).toMatchObject({ code: 'UNPAID_DUES' });

    const stranger = await makeCustomer(t);
    await api()
      .post(`/api/v1/rides/${rideId}/pay-from-wallet`)
      .set(bearer(stranger.token))
      .expect(404);

    await adjust(c.userId, totalPaise).expect(200);
    await api().post(`/api/v1/rides/${rideId}/pay-from-wallet`).set(bearer(c.token)).expect(200);
    expect((await walletOf(c.token)).balancePaise).toBe(0);
    expect((await bookRide(t, c.token)).res.status).toBe(201);
  });

  it('sends a UPI payment that lands after a wallet payment to review instead of a second success', async () => {
    const c = await makeCustomer(t);
    const { rideId, totalPaise } = await completedRide('UPI', { c });
    const order = (
      await api()
        .post(`/api/v1/rides/${rideId}/pay`)
        .set(bearer(c.token))
        .set('Idempotency-Key', `pay-${rideId}`)
        .send({ method: 'UPI' })
        .expect(201)
    ).body;
    await adjust(c.userId, totalPaise).expect(200);
    await api().post(`/api/v1/rides/${rideId}/pay-from-wallet`).set(bearer(c.token)).expect(200);
    const { body, signature } = await t.gateway.simulate(order.gatewayOrderId, 'PAID');
    await webhook(body, signature).expect(200);
    const { rows } = await t.pool.query(
      'SELECT payment_method, payment_status FROM payments WHERE ride_id = $1 ORDER BY created_at',
      [rideId],
    );
    expect(rows).toEqual([
      { payment_method: 'UPI', payment_status: 'NEEDS_REVIEW' },
      { payment_method: 'WALLET', payment_status: 'SUCCESS' },
    ]);
  });
});

describe('wallet ledger', () => {
  it('never goes negative: 20 parallel ₹1 debits on ₹10 → exactly 10 succeed (AI rule R-71)', async () => {
    const c = await makeCustomer(t);
    await withTransaction(t.pool, (client) =>
      creditWallet(dbOf(client), {
        userId: c.userId,
        amountPaise: 1_000,
        reason: 'ADJUSTMENT',
        idempotencyKey: `seed:${c.userId}`,
      }),
    );
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        withTransaction(t.pool, (client) =>
          debitWallet(dbOf(client), {
            userId: c.userId,
            amountPaise: 100,
            reason: 'ADJUSTMENT',
            idempotencyKey: `race:${c.userId}:${i}`,
          }),
        ),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(10);
    const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(failures).toHaveLength(10);
    for (const f of failures)
      expect((f.reason as { code?: string }).code).toBe('INSUFFICIENT_BALANCE');
    const { rows } = await t.pool.query(
      `SELECT w.balance_paise, (SELECT count(*)::int FROM wallet_transactions x WHERE x.wallet_id = w.id AND x.transaction_type = 'DEBIT') AS debits
       FROM wallets w WHERE w.user_id = $1`,
      [c.userId],
    );
    expect(rows[0]).toEqual({ balance_paise: '0', debits: 10 });
  });

  it('is append-only, and the balance column refuses to go negative', async () => {
    const c = await makeCustomer(t);
    await adjust(c.userId, 500).expect(200);
    await expect(
      t.pool.query("UPDATE wallet_transactions SET description = 'x' WHERE created_by IS NOT NULL"),
    ).rejects.toThrow();
    await expect(t.pool.query('DELETE FROM wallet_transactions')).rejects.toThrow();
    await expect(
      t.pool.query('UPDATE wallets SET balance_paise = -1 WHERE user_id = $1', [c.userId]),
    ).rejects.toThrow(/wallet_balance_non_negative/);
  });
});

describe('admin wallet adjustments', () => {
  it('credits and debits with a reason, once per key, audited; customers cannot', async () => {
    const c = await makeCustomer(t);
    const key = randomUUID();
    await adjust(c.userId, 2_000, key).expect(200);
    expect((await adjust(c.userId, 2_000, key).expect(200)).body.balancePaise).toBe(2_000); // repeat: no change
    expect((await adjust(c.userId, -500).expect(200)).body.balancePaise).toBe(1_500);
    const over = await adjust(c.userId, -5_000);
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('INSUFFICIENT_BALANCE');
    expect(await auditCount('WALLET_ADJUSTED', c.userId)).toBe(2);
    const view = (
      await api().get(`/api/v1/admin/wallets/${c.userId}`).set(bearer(admin)).expect(200)
    ).body;
    expect(view.balancePaise).toBe(1_500);
    await adjust(c.userId, 100, randomUUID(), c.token).expect(403);
    await api().get(`/api/v1/admin/wallets/${c.userId}`).set(bearer(c.token)).expect(403);
  });
});

describe('refunds', () => {
  it('refunds to the wallet, partly then fully, never more than paid; idempotent and audited', async () => {
    const { c, rideId, totalPaise } = await completedRide('UPI');
    const order = (
      await api()
        .post(`/api/v1/rides/${rideId}/pay`)
        .set(bearer(c.token))
        .set('Idempotency-Key', `pay-${rideId}`)
        .send({ method: 'UPI' })
        .expect(201)
    ).body;
    const { body, signature } = await t.gateway.simulate(order.gatewayOrderId, 'PAID');
    await webhook(body, signature).expect(200);

    const refund = (amountPaise: number, key: string, token = admin) =>
      api()
        .post(`/api/v1/admin/payments/${order.paymentId}/refund`)
        .set(bearer(token))
        .set('Idempotency-Key', `refund-${key}`)
        .send({ amountPaise, reason: 'Driver took a longer route' });

    await refund(100, 'customer-try', c.token).expect(403);
    expect((await refund(100, `a-${rideId}`).expect(200)).body).toEqual({
      status: 'PARTIALLY_REFUNDED',
      refundedPaise: 100,
    });
    expect((await refund(100, `a-${rideId}`).expect(200)).body.refundedPaise).toBe(100); // repeat
    expect((await refund(totalPaise, `b-${rideId}`)).status).toBe(409); // more than what is left
    expect((await refund(totalPaise - 100, `c-${rideId}`).expect(200)).body).toEqual({
      status: 'REFUNDED',
      refundedPaise: totalPaise,
    });
    expect((await refund(1, `d-${rideId}`)).status).toBe(409);

    const wallet = await walletOf(c.token);
    expect(wallet.balancePaise).toBe(totalPaise);
    expect(wallet.transactions.every((x) => x.reason === 'REFUND')).toBe(true);
    expect(await auditCount('PAYMENT_REFUNDED', order.paymentId)).toBe(2);
    await api()
      .post(`/api/v1/admin/payments/${randomUUID()}/refund`)
      .set(bearer(admin))
      .set('Idempotency-Key', `refund-${randomUUID()}`)
      .send({ amountPaise: 1, reason: 'Nothing' })
      .expect(404);
  });
});

describe('driver payouts', () => {
  it('settles unsettled earnings minus cash kept, once, audited; the driver sees it', async () => {
    const first = await completedRide('CASH');
    await api()
      .post(`/api/v1/rides/${first.rideId}/cash-collected`)
      .set(bearer(first.d.token))
      .expect(200);
    const customer = await makeCustomer(t);
    await adjust(customer.userId, 100_000).expect(200);
    await completedRide('WALLET', { c: customer, d: first.d });

    const { rows } = await t.pool.query(
      `SELECT COALESCE(SUM(net_earning_paise), 0) AS net, COALESCE(SUM(cash_collected_paise), 0) AS cash
       FROM driver_earnings WHERE driver_id = $1`,
      [first.d.driverId],
    );
    const expected = Number(rows[0].net) - Number(rows[0].cash);
    const preview = (
      await api()
        .get(`/api/v1/admin/payouts/preview?driverId=${first.d.driverId}`)
        .set(bearer(admin))
        .expect(200)
    ).body;
    expect(preview).toMatchObject({
      ridesCount: 2,
      amountPaise: expected,
      cashKeptPaise: first.totalPaise,
    });

    await api()
      .get(`/api/v1/admin/payouts/preview?driverId=${first.d.driverId}`)
      .set(bearer(first.d.token))
      .expect(403);
    const pay = () =>
      api()
        .post('/api/v1/admin/payouts')
        .set(bearer(admin))
        .send({ driverId: first.d.driverId, reference: 'UTR-TEST-0001' });
    const payout = (await pay().expect(201)).body;
    expect(payout).toMatchObject({
      amountPaise: expected,
      ridesCount: 2,
      reference: 'UTR-TEST-0001',
    });
    expect((await pay()).status).toBe(409); // nothing left to settle

    const settled = await t.pool.query(
      "SELECT count(*)::int AS n FROM driver_earnings WHERE driver_id = $1 AND status = 'SETTLED' AND payout_id = $2",
      [first.d.driverId, payout.id],
    );
    expect(settled.rows[0].n).toBe(2);
    expect(await auditCount('PAYOUT_RECORDED', first.d.driverId)).toBe(1);
    const mine = (
      await api().get('/api/v1/drivers/me/earnings/payouts').set(bearer(first.d.token)).expect(200)
    ).body;
    expect(mine).toMatchObject([{ id: payout.id, amountPaise: expected }]);
    await api().get('/api/v1/drivers/me/earnings/payouts').set(bearer(customer.token)).expect(403);
  });
});
