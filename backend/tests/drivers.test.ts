import { randomInt } from 'node:crypto';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import type { DriverProfile, LoginResponse, UploadUrlResponse } from '@taskerrr/shared-types';
import { dbOf } from '../src/db/client.ts';
import { grantRole } from '../src/modules/auth/roles.repository.ts';
import { expireDocuments } from '../src/workers/document-expiry.ts';
import { bearer, fakePhone, login, makeTestApp, type TestApp } from './helpers.ts';

const t = makeTestApp();
const api = () => request(t.app);
afterAll(() => t.close());

// Generated fake identifiers only (AI rule R-47).
const fakeLicence = () => `MH01${randomInt(10 ** 10, 10 ** 11 - 1)}`;
const fakePlate = () => `MH${randomInt(10, 99)}AB${randomInt(1000, 9999)}`;
const nextYear = () => `${new Date().getUTCFullYear() + 1}-06-30`;
const PDF = Buffer.from('%PDF-1.4 fake test document');

async function refreshed(session: LoginResponse): Promise<string> {
  const res = await api()
    .post('/api/v1/auth/refresh')
    .send({ refreshToken: session.refreshToken })
    .expect(200);
  return res.body.accessToken as string;
}

/** Login, apply, and pick up the DRIVER role through a token refresh (as the app does). */
export async function becomeDriver(app: TestApp = t) {
  const session = await login(app);
  await request(app.app)
    .post('/api/v1/drivers/apply')
    .set(bearer(session.accessToken))
    .send({ licenceNumber: fakeLicence() })
    .expect(201);
  return { session, token: await refreshed(session) };
}

async function addVehicle(token: string, vehicleTypeCode = 'BIKE'): Promise<DriverProfile> {
  const res = await api()
    .post('/api/v1/drivers/me/vehicles')
    .set(bearer(token))
    .send({
      vehicleTypeCode,
      registrationNumber: fakePlate(),
      brand: 'TestBrand',
      model: 'T1',
      color: 'Black',
      manufacturingYear: 2022,
    })
    .expect(201);
  return res.body as DriverProfile;
}

async function uploadDocument(
  token: string,
  documentType: string,
  vehicleId?: string,
  expiryDate?: string,
) {
  const slot = await api()
    .post('/api/v1/drivers/me/documents/upload-url')
    .set(bearer(token))
    .send({ documentType, vehicleId, contentType: 'application/pdf', sizeBytes: PDF.length })
    .expect(201);
  const target = slot.body as UploadUrlResponse;
  const url = new URL(target.uploadUrl);
  await api()
    .put(`${url.pathname}${url.search}`)
    .set('Content-Type', 'application/pdf')
    .send(PDF)
    .expect(204);
  const done = await api()
    .post(`/api/v1/drivers/me/documents/${target.documentId}/complete`)
    .set(bearer(token))
    .send(expiryDate ? { expiryDate } : {})
    .expect(200);
  return { documentId: target.documentId, profile: done.body as DriverProfile };
}

async function makeAdmin() {
  const phone = fakePhone();
  const first = await login(t, phone);
  await grantRole(dbOf(t.pool), first.user.id, 'ADMIN');
  return (await login(t, phone)).accessToken;
}

describe('applying to drive', () => {
  it('creates a PENDING driver and adds the DRIVER role from the next token', async () => {
    const session = await login(t);
    const applied = await api()
      .post('/api/v1/drivers/apply')
      .set(bearer(session.accessToken))
      .send({ licenceNumber: 'mh01 20110012345'.replace('2011', String(randomInt(1000, 9999))) })
      .expect(201);
    expect(applied.body).toMatchObject({
      verificationStatus: 'PENDING',
      availabilityStatus: 'OFFLINE',
      vehicles: [],
    });
    // The old token is still CUSTOMER-only.
    await api().get('/api/v1/drivers/me').set(bearer(session.accessToken)).expect(403);
    const me = await api()
      .get('/api/v1/drivers/me')
      .set(bearer(await refreshed(session)))
      .expect(200);
    expect(me.body.onlineBlockers.map((b: { code: string }) => b.code)).toContain(
      'DRIVER_NOT_APPROVED',
    );
  });

  it('is idempotent for the same user and refuses a licence another driver uses', async () => {
    const licenceNumber = fakeLicence();
    const a = await login(t);
    await api()
      .post('/api/v1/drivers/apply')
      .set(bearer(a.accessToken))
      .send({ licenceNumber })
      .expect(201);
    await api()
      .post('/api/v1/drivers/apply')
      .set(bearer(a.accessToken))
      .send({ licenceNumber })
      .expect(201);
    const b = await login(t);
    const res = await api()
      .post('/api/v1/drivers/apply')
      .set(bearer(b.accessToken))
      .send({ licenceNumber })
      .expect(409);
    expect(res.body.error.code).toBe('CONFLICT');
  });

  it('lists only active vehicle types (Sedan and SUV are off at launch; Royal is on, Q83)', async () => {
    const s = await login(t);
    const res = await api().get('/api/v1/vehicle-types').set(bearer(s.accessToken)).expect(200);
    expect(res.body.items.map((v: { code: string }) => v.code)).toEqual([
      'BIKE',
      'AUTO',
      'MINI_CAB',
      'ROYAL',
    ]);
  });
});

describe('vehicles and documents', () => {
  it('refuses an inactive vehicle type and a duplicate number plate', async () => {
    const { token } = await becomeDriver();
    await api()
      .post('/api/v1/drivers/me/vehicles')
      .set(bearer(token))
      .send({
        vehicleTypeCode: 'SUV',
        registrationNumber: fakePlate(),
        brand: 'B',
        model: 'M',
        color: 'C',
        manufacturingYear: 2022,
      })
      .expect(400);
    const plate = fakePlate();
    const body = {
      vehicleTypeCode: 'AUTO',
      registrationNumber: plate,
      brand: 'B',
      model: 'M',
      color: 'C',
      manufacturingYear: 2022,
    };
    await api().post('/api/v1/drivers/me/vehicles').set(bearer(token)).send(body).expect(201);
    const other = await becomeDriver();
    await api().post('/api/v1/drivers/me/vehicles').set(bearer(other.token)).send(body).expect(409);
  });

  it('uploads a document through a signed link and stores only its key', async () => {
    const { token } = await becomeDriver();
    const { documentId, profile } = await uploadDocument(
      token,
      'DRIVING_LICENCE',
      undefined,
      nextYear(),
    );
    expect(profile.documents).toContainEqual(
      expect.objectContaining({
        id: documentId,
        documentType: 'DRIVING_LICENCE',
        verificationStatus: 'PENDING',
      }),
    );
    const { rows } = await t.pool.query('SELECT storage_key FROM driver_documents WHERE id = $1', [
      documentId,
    ]);
    expect(rows[0].storage_key).toMatch(/^driver-documents\/[0-9a-f-]+\/[0-9a-f-]+\.pdf$/);

    const view = await api()
      .get(`/api/v1/drivers/me/documents/${documentId}/view-url`)
      .set(bearer(token))
      .expect(200);
    expect(view.body.expiresInSeconds).toBeLessThanOrEqual(300);
    const url = new URL(view.body.url);
    const file = await api().get(`${url.pathname}${url.search}`).expect(200);
    expect(Buffer.from(file.body).toString()).toContain('%PDF');
  });

  it('rejects tampered or wrong-purpose storage links', async () => {
    const { token } = await becomeDriver();
    const slot = await api()
      .post('/api/v1/drivers/me/documents/upload-url')
      .set(bearer(token))
      .send({ documentType: 'PROFILE_PHOTO', contentType: 'image/jpeg', sizeBytes: 10 })
      .expect(201);
    const url = new URL(slot.body.uploadUrl);
    // Flip a character in the middle of the signature. (The last base64url character carries padding bits,
    // so changing it can leave the decoded signature identical — a flaky "tamper".)
    const dot = url.search.lastIndexOf('.');
    const i = dot + 5;
    const tampered =
      url.search.slice(0, i) + (url.search[i] === 'A' ? 'B' : 'A') + url.search.slice(i + 1);
    await api()
      .put(`${url.pathname}${tampered}`)
      .set('Content-Type', 'image/jpeg')
      .send(Buffer.from('x'))
      .expect(403);
    await api()
      .put(`${url.pathname}${url.search}`)
      .set('Content-Type', 'image/png')
      .send(Buffer.from('x'))
      .expect(400);
    await api().get(`${url.pathname}${url.search}`).expect(403); // an upload link can't be used to read
  });

  it('needs an expiry date for a licence, refuses expired ones, and requires the file to exist', async () => {
    const { token } = await becomeDriver();
    const slot = await api()
      .post('/api/v1/drivers/me/documents/upload-url')
      .set(bearer(token))
      .send({
        documentType: 'DRIVING_LICENCE',
        contentType: 'application/pdf',
        sizeBytes: PDF.length,
      })
      .expect(201);
    const complete = (body: object) =>
      api()
        .post(`/api/v1/drivers/me/documents/${slot.body.documentId}/complete`)
        .set(bearer(token))
        .send(body);
    expect((await complete({ expiryDate: nextYear() })).body.error.code).toBe('INVALID_STATE'); // nothing uploaded yet
    const url = new URL(slot.body.uploadUrl);
    await api()
      .put(`${url.pathname}${url.search}`)
      .set('Content-Type', 'application/pdf')
      .send(PDF)
      .expect(204);
    expect((await complete({})).status).toBe(400);
    expect((await complete({ expiryDate: '2020-01-01' })).status).toBe(400);
    expect((await complete({ expiryDate: nextYear() })).status).toBe(200);
    expect((await complete({ expiryDate: nextYear() })).body.error.code).toBe('INVALID_STATE'); // only once
  });

  it("keeps drivers out of each other's vehicles and documents (AI rule R-41)", async () => {
    const owner = await becomeDriver();
    const profile = await addVehicle(owner.token);
    const vehicleId = profile.vehicles[0]?.id as string;
    const { documentId } = await uploadDocument(owner.token, 'VEHICLE_RC', vehicleId);
    const other = await becomeDriver();
    await api()
      .patch(`/api/v1/drivers/me/vehicles/${vehicleId}`)
      .set(bearer(other.token))
      .send({ color: 'Red' })
      .expect(404);
    await api()
      .get(`/api/v1/drivers/me/documents/${documentId}/view-url`)
      .set(bearer(other.token))
      .expect(404);
    await api()
      .post('/api/v1/drivers/me/documents/upload-url')
      .set(bearer(other.token))
      .send({
        documentType: 'VEHICLE_RC',
        vehicleId,
        contentType: 'application/pdf',
        sizeBytes: 10,
      })
      .expect(404);
  });

  it('caps unfinished upload slots per day', async () => {
    const { token } = await becomeDriver();
    const ask = () =>
      api()
        .post('/api/v1/drivers/me/documents/upload-url')
        .set(bearer(token))
        .send({ documentType: 'PROFILE_PHOTO', contentType: 'image/jpeg', sizeBytes: 10 });
    for (let i = 0; i < 10; i++) expect((await ask()).status).toBe(201);
    expect((await ask()).body.error.code).toBe('LIMIT_REACHED');
  });
});

describe('admin verification', () => {
  it('takes a driver from application to ready-to-go-online, with every step audited', async () => {
    const admin = await makeAdmin();
    const { token } = await becomeDriver();
    const vehicleId = (await addVehicle(token)).vehicles[0]?.id as string;
    const licence = await uploadDocument(token, 'DRIVING_LICENCE', undefined, nextYear());
    const photo = await uploadDocument(token, 'PROFILE_PHOTO');
    const rc = await uploadDocument(token, 'VEHICLE_RC', vehicleId);
    const insurance = await uploadDocument(token, 'VEHICLE_INSURANCE', vehicleId, nextYear());
    const driverId = licence.profile.id;
    const h = bearer(admin);

    const queue = await api()
      .get('/api/v1/admin/verification/drivers?limit=100')
      .set(h)
      .expect(200);
    expect(queue.body.items.map((i: { driverId: string }) => i.driverId)).toContain(driverId);

    // Guards: approval needs approved papers first.
    const early = await api()
      .post(`/api/v1/admin/verification/drivers/${driverId}/review`)
      .set(h)
      .send({ decision: 'APPROVE' })
      .expect(409);
    expect(early.body.error.details.missingDocuments).toEqual(['DRIVING_LICENCE', 'PROFILE_PHOTO']);
    await api()
      .post(`/api/v1/admin/verification/vehicles/${vehicleId}/review`)
      .set(h)
      .send({ decision: 'APPROVE' })
      .expect(409);

    for (const d of [licence, photo, rc, insurance]) {
      await api()
        .post(`/api/v1/admin/verification/documents/${d.documentId}/review`)
        .set(h)
        .send({ decision: 'APPROVE' })
        .expect(200);
    }
    await api()
      .post(`/api/v1/admin/verification/vehicles/${vehicleId}/review`)
      .set(h)
      .send({ decision: 'APPROVE' })
      .expect(200);
    const approved = await api()
      .post(`/api/v1/admin/verification/drivers/${driverId}/review`)
      .set(h)
      .send({ decision: 'APPROVE' })
      .expect(200);
    expect(approved.body.verificationStatus).toBe('APPROVED');
    expect(approved.body.onlineBlockers).toEqual([]);

    // Reviewing twice is refused (conditional update, AI rule R-32).
    await api()
      .post(`/api/v1/admin/verification/documents/${rc.documentId}/review`)
      .set(h)
      .send({ decision: 'REJECT', reason: 'Late change' })
      .expect(409);

    const { rows } = await t.pool.query(
      `SELECT action FROM audit_logs WHERE entity_id = ANY($1::uuid[]) ORDER BY created_at`,
      [
        [
          driverId,
          vehicleId,
          licence.documentId,
          photo.documentId,
          rc.documentId,
          insurance.documentId,
        ],
      ],
    );
    expect(rows.map((r) => r.action)).toEqual([
      'DOCUMENT_APPROVED',
      'DOCUMENT_APPROVED',
      'DOCUMENT_APPROVED',
      'DOCUMENT_APPROVED',
      'VEHICLE_APPROVED',
      'DRIVER_APPROVED',
    ]);
  });

  it('rejects with a reason, and a new upload sends the driver back for review', async () => {
    const admin = await makeAdmin();
    const { token } = await becomeDriver();
    const photo = await uploadDocument(token, 'PROFILE_PHOTO');
    const h = bearer(admin);
    await api()
      .post(`/api/v1/admin/verification/documents/${photo.documentId}/review`)
      .set(h)
      .send({ decision: 'REJECT' })
      .expect(400);
    await api()
      .post(`/api/v1/admin/verification/documents/${photo.documentId}/review`)
      .set(h)
      .send({ decision: 'REJECT', reason: 'Face not visible' })
      .expect(200);
    const rejected = await api()
      .post(`/api/v1/admin/verification/drivers/${photo.profile.id}/review`)
      .set(h)
      .send({ decision: 'REJECT', reason: 'Upload a clear photo' })
      .expect(200);
    expect(rejected.body).toMatchObject({
      verificationStatus: 'REJECTED',
      rejectionReason: 'Upload a clear photo',
    });

    const again = await uploadDocument(token, 'PROFILE_PHOTO');
    expect(again.profile.verificationStatus).toBe('PENDING');
    expect(again.profile.documents.find((d) => d.documentType === 'PROFILE_PHOTO')).toMatchObject({
      verificationStatus: 'PENDING',
    });
  });

  it('audits every admin look at a document', async () => {
    const admin = await makeAdmin();
    const { token } = await becomeDriver();
    const { documentId } = await uploadDocument(token, 'PROFILE_PHOTO');
    const res = await api()
      .get(`/api/v1/admin/verification/documents/${documentId}/view-url`)
      .set(bearer(admin))
      .expect(200);
    expect(res.body.expiresInSeconds).toBeLessThanOrEqual(300);
    const { rows } = await t.pool.query(
      "SELECT count(*)::int AS n FROM audit_logs WHERE action = 'DOCUMENT_VIEWED' AND entity_id = $1",
      [documentId],
    );
    expect(rows[0].n).toBe(1);
  });

  it('is closed to customers and drivers (403)', async () => {
    const { token } = await becomeDriver();
    await api().get('/api/v1/admin/verification/drivers').set(bearer(token)).expect(403);
    const customer = await login(t);
    await api()
      .get('/api/v1/admin/verification/drivers')
      .set(bearer(customer.accessToken))
      .expect(403);
  });

  it('refuses to edit or delete audit history (AI rule R-26)', async () => {
    await t.pool.query("INSERT INTO audit_logs (action, entity_type) VALUES ('TEST', 'test')");
    await expect(
      t.pool.query("UPDATE audit_logs SET action = 'X' WHERE action = 'TEST'"),
    ).rejects.toThrow(/append-only/);
    await expect(t.pool.query("DELETE FROM audit_logs WHERE action = 'TEST'")).rejects.toThrow(
      /append-only/,
    );
  });
});

describe('document expiry job', () => {
  it('expires approved documents past their date and blocks the driver', async () => {
    const admin = await makeAdmin();
    const { token } = await becomeDriver();
    const licence = await uploadDocument(token, 'DRIVING_LICENCE', undefined, nextYear());
    await api()
      .post(`/api/v1/admin/verification/documents/${licence.documentId}/review`)
      .set(bearer(admin))
      .send({ decision: 'APPROVE' })
      .expect(200);
    await t.pool.query('UPDATE driver_documents SET expiry_date = CURRENT_DATE - 2 WHERE id = $1', [
      licence.documentId,
    ]);

    expect(await expireDocuments(t.pool)).toBeGreaterThanOrEqual(1);
    const me = await api().get('/api/v1/drivers/me').set(bearer(token)).expect(200);
    expect(me.body.onlineBlockers).toContainEqual({
      code: 'DOCUMENT_NOT_APPROVED',
      documentType: 'DRIVING_LICENCE',
      status: 'EXPIRED',
    });
    const { rows } = await t.pool.query(
      "SELECT actor_id FROM audit_logs WHERE action = 'DOCUMENT_EXPIRED' AND entity_id = $1",
      [licence.documentId],
    );
    expect(rows).toEqual([{ actor_id: null }]);
    expect(await expireDocuments(t.pool)).toBe(0); // running again changes nothing
  });
});

describe('signed storage links', () => {
  it('accept exactly one spelling of a signature', async () => {
    const { LocalStorageProvider } = await import('../src/modules/storage/storage.ts');
    const provider = new LocalStorageProvider(
      '/tmp/unused-taskerrr',
      'x'.repeat(40),
      'http://api.test',
    );
    const { url } = await provider.createViewUrl('driver-documents/a/b.pdf');
    const token = new URL(url).searchParams.get('token') as string;
    expect(provider.verify(token)).not.toBeNull();
    const last = token.at(-1) as string;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const sibling = alphabet[alphabet.indexOf(last) ^ 1] as string; // differs only in the low (padding) bit
    expect(provider.verify(token.slice(0, -1) + sibling)).toBeNull();
  });
});
