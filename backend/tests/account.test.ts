import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { bearer, fakePhone, login, makeTestApp } from './helpers.ts';

const t = makeTestApp();
const api = () => request(t.app);
afterAll(() => t.close());

const MUMBAI = { lng: 72.8777, lat: 19.076 };

describe('profile', () => {
  it('completes the profile', async () => {
    const s = await login(t);
    const res = await api()
      .patch('/api/v1/me')
      .set(bearer(s.accessToken))
      .send({
        fullName: 'Test Rider',
        email: `Rider.${s.user.id}@Example.test`,
        gender: 'PREFER_NOT_TO_SAY',
      })
      .expect(200);
    expect(res.body).toMatchObject({ fullName: 'Test Rider', profileIncomplete: false });
    expect(res.body.email).toBe(`rider.${s.user.id}@example.test`);
  });

  it('refuses an email that another account uses', async () => {
    const a = await login(t);
    const b = await login(t);
    const email = `shared.${a.user.id}@example.test`;
    await api().patch('/api/v1/me').set(bearer(a.accessToken)).send({ email }).expect(200);
    const res = await api()
      .patch('/api/v1/me')
      .set(bearer(b.accessToken))
      .send({ email: email.toUpperCase() });
    expect(res.status).toBe(409);
  });

  it('ignores a role or id sent in the body (AI rule R-40)', async () => {
    const s = await login(t);
    await api()
      .patch('/api/v1/me')
      .set(bearer(s.accessToken))
      .send({ fullName: 'Sneaky', roles: ['ADMIN'], id: 'x' })
      .expect(200);
    const me = await api().get('/api/v1/me').set(bearer(s.accessToken)).expect(200);
    expect(me.body.roles).toEqual(['CUSTOMER']);
  });
});

describe('saved places', () => {
  it('adds, lists, edits and deletes with longitude first', async () => {
    const s = await login(t);
    const h = bearer(s.accessToken);
    const created = await api()
      .post('/api/v1/me/saved-locations')
      .set(h)
      .send({ label: 'Home', address: 'Test address, Mumbai', ...MUMBAI })
      .expect(201);
    expect(created.body).toMatchObject({ label: 'Home', ...MUMBAI });

    const edited = await api()
      .patch(`/api/v1/me/saved-locations/${created.body.id}`)
      .set(h)
      .send({ label: 'Office', lng: 72.83, lat: 19.06 })
      .expect(200);
    expect(edited.body).toMatchObject({ label: 'Office', lng: 72.83, lat: 19.06 });

    const list = await api().get('/api/v1/me/saved-locations').set(h).expect(200);
    expect(list.body.items).toHaveLength(1);
    await api().delete(`/api/v1/me/saved-locations/${created.body.id}`).set(h).expect(204);
    expect((await api().get('/api/v1/me/saved-locations').set(h)).body.items).toEqual([]);
  });

  it("returns 404 for another user's place, and for malformed ids (AI rule R-41)", async () => {
    const owner = await login(t);
    const other = await login(t);
    const place = await api()
      .post('/api/v1/me/saved-locations')
      .set(bearer(owner.accessToken))
      .send({ label: 'Home', address: 'Test address', ...MUMBAI })
      .expect(201);
    const h = bearer(other.accessToken);
    await api()
      .patch(`/api/v1/me/saved-locations/${place.body.id}`)
      .set(h)
      .send({ label: 'Mine' })
      .expect(404);
    await api().delete(`/api/v1/me/saved-locations/${place.body.id}`).set(h).expect(404);
    await api().delete('/api/v1/me/saved-locations/not-a-uuid').set(h).expect(404);
    expect((await api().get('/api/v1/me/saved-locations').set(h)).body.items).toEqual([]);
  });

  it('stops at 20 places, even when adds race each other', async () => {
    const s = await login(t);
    const add = (i: number) =>
      api()
        .post('/api/v1/me/saved-locations')
        .set(bearer(s.accessToken))
        .send({ label: `Place ${i}`, address: 'Test address', ...MUMBAI });
    const results = await Promise.all(Array.from({ length: 25 }, (_, i) => add(i)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(20);
    expect(
      results.filter((r) => r.status === 409).every((r) => r.body.error.code === 'LIMIT_REACHED'),
    ).toBe(true);
  });

  it('rejects swapped or out-of-range coordinates', async () => {
    const s = await login(t);
    await api()
      .post('/api/v1/me/saved-locations')
      .set(bearer(s.accessToken))
      .send({ label: 'Bad', address: 'x', lng: 19.076, lat: 172.88 })
      .expect(400);
  });
});

describe('push devices', () => {
  it('moves a device token to whoever logged in last on that phone', async () => {
    const a = await login(t);
    const b = await login(t);
    const device = {
      fcmToken: `fake-fcm-token-${a.user.id}`,
      platform: 'ANDROID',
      app: 'CUSTOMER',
    };
    await api().put('/api/v1/me/devices').set(bearer(a.accessToken)).send(device).expect(204);
    await api().put('/api/v1/me/devices').set(bearer(b.accessToken)).send(device).expect(204);
    const { rows } = await t.pool.query('SELECT user_id FROM user_devices WHERE fcm_token = $1', [
      device.fcmToken,
    ]);
    expect(rows).toEqual([{ user_id: b.user.id }]);
  });
});

describe('account deletion', () => {
  it('removes personal data, ends sessions and frees the phone for a new account', async () => {
    const phone = fakePhone();
    const s = await login(t, phone);
    const h = bearer(s.accessToken);
    await api().patch('/api/v1/me').set(h).send({ fullName: 'To Be Deleted' }).expect(200);
    await api()
      .post('/api/v1/me/saved-locations')
      .set(h)
      .send({ label: 'Home', address: 'x', ...MUMBAI })
      .expect(201);

    await api().delete('/api/v1/me').set(h).expect(204);

    const { rows } = await t.pool.query(
      'SELECT phone, full_name, deleted_at IS NOT NULL AS deleted FROM users WHERE id = $1',
      [s.user.id],
    );
    expect(rows[0]).toEqual({ phone: null, full_name: null, deleted: true });
    await api().post('/api/v1/auth/refresh').send({ refreshToken: s.refreshToken }).expect(401);
    await api().get('/api/v1/me').set(h).expect(401);

    const fresh = await login(t, phone);
    expect(fresh.isNewUser).toBe(true);
    expect(fresh.user.id).not.toBe(s.user.id);
  });
});
