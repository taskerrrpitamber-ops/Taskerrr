import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { bearer, fakeDeviceId, fakePhone, login, makeTestApp } from './helpers.ts';

const t = makeTestApp();
const api = () => request(t.app);
afterAll(() => t.close());

function requestCode(phone: string, deviceId = fakeDeviceId()) {
  return api().post('/api/v1/auth/otp/request').set('X-Device-Id', deviceId).send({ phone });
}
function verify(phone: string, code: string) {
  return api()
    .post('/api/v1/auth/otp/verify')
    .set('X-Device-Id', fakeDeviceId())
    .send({ phone, code });
}
const wrongCodeFor = (code: string) => (code === '000000' ? '111111' : '000000');

describe('OTP login', () => {
  it('creates a new customer on first login and reuses it on the next', async () => {
    const phone = fakePhone();
    const first = await login(t, phone);
    expect(first.isNewUser).toBe(true);
    expect(first.user).toMatchObject({
      phone,
      roles: ['CUSTOMER'],
      profileIncomplete: true,
      isBlocked: false,
    });
    expect(first.accessTokenExpiresInSeconds).toBe(900);

    const second = await login(t, phone);
    expect(second.isNewUser).toBe(false);
    expect(second.user.id).toBe(first.user.id);
  });

  it('normalises the phone number format', async () => {
    const digits = fakePhone().slice(3);
    await requestCode(digits.replace(/(\d{5})(\d{5})/, '$1 $2')).expect(200);
    const code = t.sms.sent.get(`+91${digits}`) as string;
    const res = await verify(`0${digits}`, code).expect(200);
    expect(res.body.user.phone).toBe(`+91${digits}`);
  });

  it('never stores or returns the code in plain text', async () => {
    const phone = fakePhone();
    const res = await requestCode(phone);
    expect(res.body).toEqual({ expiresInSeconds: 300 });
    const keys = await t.redis.keys('otp:login:*');
    const values = await Promise.all(keys.map((k) => t.redis.hgetall(k)));
    const code = t.sms.sent.get(phone) as string;
    expect(JSON.stringify(values)).not.toContain(code);
    expect(keys.join()).not.toContain(phone.slice(3));
  });

  it('accepts a code only once', async () => {
    const phone = fakePhone();
    await requestCode(phone);
    const code = t.sms.sent.get(phone) as string;
    await verify(phone, code).expect(200);
    const again = await verify(phone, code).expect(400);
    expect(again.body.error.code).toBe('OTP_INVALID');
  });

  it('locks the phone for 15 minutes after 5 wrong codes (loop rules B4)', async () => {
    const phone = fakePhone();
    await requestCode(phone);
    const wrong = wrongCodeFor(t.sms.sent.get(phone) as string);
    for (let i = 1; i <= 4; i++) {
      const res = await verify(phone, wrong).expect(400);
      expect(res.body.error.details.attemptsLeft).toBe(5 - i);
    }
    const locked = await verify(phone, wrong).expect(429);
    expect(locked.body.error.code).toBe('OTP_LOCKED');
    expect((await requestCode(phone)).status).toBe(429);
  });

  it('allows 3 code requests per phone per 10 minutes, then 429 with Retry-After', async () => {
    const phone = fakePhone();
    for (let i = 0; i < 3; i++) expect((await requestCode(phone)).status).toBe(200);
    const limited = await requestCode(phone);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('allows 10 code requests per device per day', async () => {
    const deviceId = fakeDeviceId();
    for (let i = 0; i < 10; i++)
      expect((await requestCode(fakePhone(), deviceId)).status).toBe(200);
    expect((await requestCode(fakePhone(), deviceId)).status).toBe(429);
  });

  it('rejects malformed input with VALIDATION_FAILED', async () => {
    const res = await api().post('/api/v1/auth/otp/request').send({ phone: '12345' }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });
});

describe('sessions', () => {
  it('rotates the refresh token, and the old one stops working', async () => {
    const session = await login(t);
    const rotated = await api()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: session.refreshToken })
      .expect(200);
    expect(rotated.body.refreshToken).not.toBe(session.refreshToken);
    await api().get('/api/v1/me').set(bearer(rotated.body.accessToken)).expect(200);
  });

  it('treats a quick repeat of the same refresh as a client retry, not theft', async () => {
    const session = await login(t);
    const first = await api()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: session.refreshToken })
      .expect(200);
    const retry = await api()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: session.refreshToken })
      .expect(409);
    expect(retry.body.error.code).toBe('CONFLICT');
    // The newest token still works.
    await api()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: first.body.refreshToken })
      .expect(200);
  });

  it('revokes the whole family when an old refresh token is reused later', async () => {
    const session = await login(t);
    const first = await api()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: session.refreshToken })
      .expect(200);
    await t.pool.query(
      "UPDATE auth_sessions SET revoked_at = NOW() - INTERVAL '1 minute' WHERE refresh_token_hash = encode(sha256($1::bytea), 'hex')",
      [session.refreshToken],
    );
    const reuse = await api()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: session.refreshToken })
      .expect(401);
    expect(reuse.body.error.code).toBe('SESSION_INVALID');
    // The thief's (or victim's) newer token is dead too.
    await api()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: first.body.refreshToken })
      .expect(401);
  });

  it('serialises two parallel refreshes of the same token: one wins, one is told to retry', async () => {
    const session = await login(t);
    const results = await Promise.all(
      [1, 2].map(() =>
        api().post('/api/v1/auth/refresh').send({ refreshToken: session.refreshToken }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('logout ends the session', async () => {
    const session = await login(t);
    await api().post('/api/v1/auth/logout').set(bearer(session.accessToken)).expect(204);
    await api()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: session.refreshToken })
      .expect(401);
  });

  it('rejects missing, garbage and foreign tokens', async () => {
    await api().get('/api/v1/me').expect(401);
    await api().get('/api/v1/me').set(bearer('not-a-jwt')).expect(401);
    const { createTokenService } = await import('../src/modules/auth/tokens.ts');
    const forged = await createTokenService(
      'another-secret-0123456789abcdef0123456789',
    ).signAccessToken({
      userId: '00000000-0000-0000-0000-000000000000',
      sessionId: 's',
      roles: ['ADMIN'],
    });
    await api().get('/api/v1/me').set(bearer(forged)).expect(401);
  });
});
