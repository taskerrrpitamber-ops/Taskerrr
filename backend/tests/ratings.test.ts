import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbOf } from '../src/db/client.ts';
import { grantRole } from '../src/modules/auth/roles.repository.ts';
import { bookRide, completeRide, createZone, makeCustomer } from './fixtures.ts';
import { bearer, login, makeTestApp } from './helpers.ts';

const t = makeTestApp();
const api = () => request(t.app);
let admin: string;
beforeAll(async () => {
  await createZone(t);
  const first = await login(t);
  await grantRole(dbOf(t.pool), first.user.id, 'ADMIN');
  admin = (await login(t, first.user.phone)).accessToken;
});
afterAll(() => t.close());

const rate = (rideId: string, token: string, body: object) =>
  api().post(`/api/v1/rides/${rideId}/rating`).set(bearer(token)).send(body);

const driverSummary = async (driverId: string) =>
  (await t.pool.query('SELECT average_rating, rating_count FROM drivers WHERE id = $1', [driverId]))
    .rows[0] as { average_rating: string | null; rating_count: number };

describe('ratings (two-way, Q20)', () => {
  it('lets each side rate a completed ride exactly once', async () => {
    const { c, d, rideId } = await completeRide(t);
    const mine = await rate(rideId, c.token, { score: 5, comment: '  Smooth ride  ' }).expect(201);
    expect(mine.body).toMatchObject({ rideId, score: 5, comment: 'Smooth ride' });
    const again = await rate(rideId, c.token, { score: 1 });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_RATED');
    await rate(rideId, d.token, { score: 4 }).expect(201);
    await rate(rideId, d.token, { score: 4 }).expect(409);

    expect(await driverSummary(d.driverId)).toEqual({ average_rating: '5.00', rating_count: 1 });
    const { rows } = await t.pool.query(
      'SELECT reviewer_role, reviewee_id FROM ratings WHERE ride_id = $1 ORDER BY reviewer_role',
      [rideId],
    );
    expect(rows).toEqual([
      { reviewer_role: 'CUSTOMER', reviewee_id: d.userId },
      { reviewer_role: 'DRIVER', reviewee_id: c.userId },
    ]);
    expect(
      (await api().get(`/api/v1/rides/${rideId}/rating`).set(bearer(c.token)).expect(200)).body
        .rating,
    ).toMatchObject({ score: 5 });
    // The customer now sees the driver's rating on the ride.
    const ride = (await api().get(`/api/v1/rides/${rideId}`).set(bearer(c.token))).body;
    expect(ride.driver.rating).toBe(5);
  });

  it('refuses strangers (404), open rides (409) and bad scores (400)', async () => {
    const { rideId } = await completeRide(t);
    const stranger = await makeCustomer(t);
    await rate(rideId, stranger.token, { score: 3 }).expect(404);
    await api().get(`/api/v1/rides/${rideId}/rating`).set(bearer(stranger.token)).expect(404);
    await rate(randomUUID(), stranger.token, { score: 3 }).expect(404);

    const c = await makeCustomer(t);
    const { ride } = await bookRide(t, c.token);
    await rate(ride.id, c.token, { score: 3 }).expect(409);
    for (const body of [
      { score: 0 },
      { score: 6 },
      { score: 4.5 },
      { score: 4, comment: 'x'.repeat(301) },
    ])
      await rate(rideId, stranger.token, body).expect(400);
  });

  it('keeps the driver average exact when 8 customers rate at the same moment', async () => {
    const firstRide = await completeRide(t);
    const { d } = firstRide;
    const rides = [{ rideId: firstRide.rideId, token: firstRide.c.token }];
    for (let i = 0; i < 7; i++) {
      const r = await completeRide(t, { d });
      rides.push({ rideId: r.rideId, token: r.c.token });
    }
    const scores = [5, 4, 3, 5, 2, 5, 4, 1];
    const results = await Promise.all(
      rides.map((r, i) => rate(r.rideId, r.token, { score: scores[i] })),
    );
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(201));
    const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
    expect(await driverSummary(d.driverId)).toEqual({
      average_rating: avg.toFixed(2),
      rating_count: 8,
    });
  });
});

describe('rating moderation (admin)', () => {
  it('hides an abusive comment once, keeps the score, audits it; customers cannot', async () => {
    const { c, d, rideId } = await completeRide(t);
    await rate(rideId, c.token, { score: 1, comment: 'abusive words' }).expect(201);
    await api().get('/api/v1/admin/ratings').set(bearer(c.token)).expect(403);
    const list = (
      await api().get(`/api/v1/admin/ratings?revieweeId=${d.userId}`).set(bearer(admin)).expect(200)
    ).body.items;
    expect(list).toMatchObject([{ rideId, score: 1, comment: 'abusive words', isHidden: false }]);
    const hide = () =>
      api()
        .post(`/api/v1/admin/ratings/${list[0].id}/hide`)
        .set(bearer(admin))
        .send({ reason: 'Abusive language' });
    await hide().expect(204);
    await hide().expect(204); // already hidden: no second audit row
    await api()
      .post(`/api/v1/admin/ratings/${list[0].id}/hide`)
      .set(bearer(c.token))
      .send({ reason: 'Abusive language' })
      .expect(403);
    await api()
      .post(`/api/v1/admin/ratings/${randomUUID()}/hide`)
      .set(bearer(admin))
      .send({ reason: 'Abusive language' })
      .expect(404);
    const { rows } = await t.pool.query(
      "SELECT count(*)::int AS n FROM audit_logs WHERE action = 'RATING_COMMENT_HIDDEN' AND entity_id = $1",
      [list[0].id],
    );
    expect(rows[0].n).toBe(1);
    expect(await driverSummary(d.driverId)).toMatchObject({ rating_count: 1 });
  });
});

describe('ride history', () => {
  it('pages a customer’s own rides newest first, with their rating', async () => {
    const first = await completeRide(t);
    const { c } = first;
    await rate(first.rideId, c.token, { score: 4 }).expect(201);
    const second = await completeRide(t, { c });
    const third = await completeRide(t, { c });

    const page1 = (await api().get('/api/v1/rides?limit=2').set(bearer(c.token)).expect(200)).body;
    expect(page1.items.map((r: { id: string }) => r.id)).toEqual([third.rideId, second.rideId]);
    expect(page1.items[0].myRating).toBeNull();
    expect(page1.nextCursor).toEqual(expect.any(String));
    const page2 = (
      await api()
        .get(`/api/v1/rides?limit=2&cursor=${encodeURIComponent(page1.nextCursor)}`)
        .set(bearer(c.token))
        .expect(200)
    ).body;
    expect(page2.items.map((r: { id: string; myRating: number }) => [r.id, r.myRating])).toEqual([
      [first.rideId, 4],
    ]);
    expect(page2.nextCursor).toBeNull();

    const other = await makeCustomer(t);
    expect((await api().get('/api/v1/rides').set(bearer(other.token)).expect(200)).body).toEqual({
      items: [],
      nextCursor: null,
    });
    await api().get('/api/v1/rides?cursor=bm9wZQ').set(bearer(c.token)).expect(400);
    await api().get('/api/v1/rides?limit=500').set(bearer(c.token)).expect(400);
  });

  it('shows a driver the trips they drove; customers have no trip list', async () => {
    const first = await completeRide(t);
    const second = await completeRide(t, { d: first.d });
    const trips = (
      await api().get('/api/v1/drivers/me/trips').set(bearer(first.d.token)).expect(200)
    ).body;
    expect(trips.items.map((r: { id: string }) => r.id)).toEqual([second.rideId, first.rideId]);
    await api().get('/api/v1/drivers/me/trips').set(bearer(first.c.token)).expect(403);
  });
});
