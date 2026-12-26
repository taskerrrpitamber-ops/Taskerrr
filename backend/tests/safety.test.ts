import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbOf } from '../src/db/client.ts';
import { grantRole } from '../src/modules/auth/roles.repository.ts';
import { createDispatchService } from '../src/modules/dispatch/dispatch.service.ts';
import { REALTIME_CHANNEL } from '../src/realtime/publisher.ts';
import {
  bookRide,
  createZone,
  eastOfPickup,
  goOnline,
  makeApprovedDriver,
  makeCustomer,
} from './fixtures.ts';
import { bearer, fakePhone, login, makeTestApp, testEnv, waitUntil } from './helpers.ts';

const t = makeTestApp();
const api = () => request(t.app);
const dispatch = createDispatchService({ pool: t.pool });
beforeAll(() => createZone(t));
afterAll(() => t.close());

async function acceptedRide() {
  const c = await makeCustomer(t);
  const { ride } = await bookRide(t, c.token);
  const d = await makeApprovedDriver(t);
  await goOnline(t, d, eastOfPickup(0.2)).expect(200);
  const [offerId] = await dispatch.createOffersForRound(ride.id, 1, [
    { driverId: d.driverId, pickupDistanceMeters: 200 },
  ]);
  await api().post(`/api/v1/drivers/me/offers/${offerId}/accept`).set(bearer(d.token)).expect(200);
  return { c, d, rideId: ride.id };
}

async function adminToken() {
  const phone = fakePhone();
  const first = await login(t, phone);
  await grantRole(dbOf(t.pool), first.user.id, 'ADMIN');
  return (await login(t, phone)).accessToken;
}

describe('emergency contacts', () => {
  it('adds up to 3 own contacts with normalised numbers', async () => {
    const c = await makeCustomer(t);
    const h = bearer(c.token);
    const digits = fakePhone().slice(3);
    const added = await api()
      .post('/api/v1/me/emergency-contacts')
      .set(h)
      .send({ name: 'Test Contact', phone: digits.replace(/(\d{5})/, '$1 ') })
      .expect(201);
    expect(added.body).toMatchObject({ name: 'Test Contact', phone: `+91${digits}` });
    await api()
      .post('/api/v1/me/emergency-contacts')
      .set(h)
      .send({ name: 'Again', phone: digits })
      .expect(409);
    await api()
      .post('/api/v1/me/emergency-contacts')
      .set(h)
      .send({ name: 'Two', phone: fakePhone() })
      .expect(201);
    await api()
      .post('/api/v1/me/emergency-contacts')
      .set(h)
      .send({ name: 'Three', phone: fakePhone() })
      .expect(201);
    const fourth = await api()
      .post('/api/v1/me/emergency-contacts')
      .set(h)
      .send({ name: 'Four', phone: fakePhone() })
      .expect(409);
    expect(fourth.body.error.code).toBe('LIMIT_REACHED');
    const other = await makeCustomer(t);
    await api()
      .delete(`/api/v1/me/emergency-contacts/${added.body.id}`)
      .set(bearer(other.token))
      .expect(404);
    await api().delete(`/api/v1/me/emergency-contacts/${added.body.id}`).set(h).expect(204);
  });
});

describe('SOS (Q23)', () => {
  it('records the alert, texts the contacts with a tracking link, and never alerts twice for one press', async () => {
    const { c, d, rideId } = await acceptedRide();
    const contacts = [fakePhone(), fakePhone()];
    for (const phone of contacts)
      await api()
        .post('/api/v1/me/emergency-contacts')
        .set(bearer(c.token))
        .send({ name: 'Contact', phone })
        .expect(201);

    const raised = await api()
      .post(`/api/v1/rides/${rideId}/sos`)
      .set(bearer(c.token))
      .send({})
      .expect(201);
    expect(raised.body).toMatchObject({ rideId, raisedAs: 'CUSTOMER', status: 'OPEN' });
    expect(raised.body.location).not.toBeNull(); // fell back to the driver's live position
    const texts = await waitUntil(async () => {
      const mine = t.sms.sosTexts.filter((s) => contacts.includes(s.phone));
      return mine.length === 2 ? mine : undefined;
    });
    expect(texts[0]?.message).toMatch(/\/track\//);

    const again = await api()
      .post(`/api/v1/rides/${rideId}/sos`)
      .set(bearer(c.token))
      .send({})
      .expect(200);
    expect(again.body.id).toBe(raised.body.id);
    await new Promise((r) => setTimeout(r, 200));
    expect(t.sms.sosTexts.filter((s) => contacts.includes(s.phone))).toHaveLength(2);

    // The driver can raise their own; strangers can't see the ride at all.
    expect(
      (
        await api()
          .post(`/api/v1/rides/${rideId}/sos`)
          .set(bearer(d.token))
          .send({ note: 'Rider is unwell' })
          .expect(201)
      ).body.raisedAs,
    ).toBe('DRIVER');
    const stranger = await makeCustomer(t);
    await api()
      .post(`/api/v1/rides/${rideId}/sos`)
      .set(bearer(stranger.token))
      .send({})
      .expect(404);
  });

  it('is only available during an active ride', async () => {
    const c = await makeCustomer(t);
    const { ride } = await bookRide(t, c.token); // still SEARCHING
    await api().post(`/api/v1/rides/${ride.id}/sos`).set(bearer(c.token)).send({}).expect(409);
  });

  it('alerts admins live on admin:ops', async () => {
    const subscriber = new Redis(testEnv.REDIS_URL);
    try {
      await subscriber.subscribe(REALTIME_CHANNEL);
      const heard = new Promise<{ room: string; event: string; payload: { rideId: string } }>(
        (resolve) =>
          subscriber.on('message', (_c, raw) => {
            const msg = JSON.parse(raw);
            if (msg.event === 'sos:raised') resolve(msg);
          }),
      );
      const { c, rideId } = await acceptedRide();
      await api()
        .post(`/api/v1/rides/${rideId}/sos`)
        .set(bearer(c.token))
        .send({ lng: 72.84, lat: 19.03 })
        .expect(201);
      const msg = await heard;
      expect(msg).toMatchObject({ room: 'admin:ops', event: 'sos:raised', payload: { rideId } });
    } finally {
      subscriber.disconnect();
    }
  });

  it('lets admins acknowledge and resolve, with an audit trail; customers cannot', async () => {
    const admin = await adminToken();
    const { c, rideId } = await acceptedRide();
    const sos = (
      await api().post(`/api/v1/rides/${rideId}/sos`).set(bearer(c.token)).send({}).expect(201)
    ).body;
    await api().get('/api/v1/admin/sos').set(bearer(c.token)).expect(403);
    const queue = await api().get('/api/v1/admin/sos').set(bearer(admin)).expect(200);
    expect(queue.body.items.map((s: { id: string }) => s.id)).toContain(sos.id);

    expect(
      (await api().post(`/api/v1/admin/sos/${sos.id}/acknowledge`).set(bearer(admin)).expect(200))
        .body.status,
    ).toBe('ACKNOWLEDGED');
    await api().post(`/api/v1/admin/sos/${sos.id}/resolve`).set(bearer(admin)).send({}).expect(400);
    const resolved = await api()
      .post(`/api/v1/admin/sos/${sos.id}/resolve`)
      .set(bearer(admin))
      .send({ note: 'Called the rider, all fine' })
      .expect(200);
    expect(resolved.body).toMatchObject({
      status: 'RESOLVED',
      resolutionNote: 'Called the rider, all fine',
    });
    await api()
      .post(`/api/v1/admin/sos/${sos.id}/resolve`)
      .set(bearer(admin))
      .send({ note: 'Again' })
      .expect(409);
    const { rows } = await t.pool.query(
      'SELECT action FROM audit_logs WHERE entity_id = $1 ORDER BY created_at',
      [sos.id],
    );
    expect(rows.map((r) => r.action)).toEqual(['SOS_ACKNOWLEDGED', 'SOS_RESOLVED']);
    // Once resolved, a new press makes a new alert.
    expect(
      (await api().post(`/api/v1/rides/${rideId}/sos`).set(bearer(c.token)).send({}).expect(201))
        .body.id,
    ).not.toBe(sos.id);
  });
});

describe('share-trip link (APP_PERMISSIONS.md §5)', () => {
  it('shows the ride to anyone with the link, without phone numbers, until the ride ends', async () => {
    const { c, d, rideId } = await acceptedRide();
    const link = (
      await api().post(`/api/v1/rides/${rideId}/share`).set(bearer(c.token)).expect(201)
    ).body;
    expect(link.url).toMatch(/\/track\//);

    const seen = (await api().get(`/api/v1/share/${link.token}`).expect(200)).body;
    expect(seen).toMatchObject({ status: 'ACCEPTED', driverFirstName: 'Test' });
    expect(seen.vehicle.registrationNumber).toBeTruthy();
    expect(seen.driverLocation).not.toBeNull();
    expect(JSON.stringify(seen)).not.toMatch(/\+91/);

    await api()
      .get(`/api/v1/share/${link.token.slice(0, -2)}xx`)
      .expect(404);
    await api().post(`/api/v1/rides/${rideId}/share`).set(bearer(d.token)).expect(404); // only the ride's customer
    await api()
      .post(`/api/v1/rides/${rideId}/cancel`)
      .set(bearer(c.token))
      .send({ reason: 'Plans changed' })
      .expect(200);
    await api().get(`/api/v1/share/${link.token}`).expect(404);
  });

  it('refuses links for rides that are not yours', async () => {
    const { rideId } = await acceptedRide();
    const other = await makeCustomer(t);
    await api().post(`/api/v1/rides/${rideId}/share`).set(bearer(other.token)).expect(404);
    await api().get(`/api/v1/share/${randomUUID()}`).expect(404);
  });
});
