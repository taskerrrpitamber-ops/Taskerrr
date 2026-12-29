import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { grantRole } from '../src/modules/auth/roles.repository.ts';
import { dbOf } from '../src/db/client.ts';
import { rolesGrant, PERMISSIONS } from '../src/modules/auth/permissions.ts';
import { bearer, fakePhone, login, makeTestApp } from './helpers.ts';

const t = makeTestApp();
const api = () => request(t.app);
afterAll(() => t.close());

describe('role → permission map (APP_PERMISSIONS.md)', () => {
  it('gives customers and drivers only their own-account permissions', () => {
    for (const role of ['CUSTOMER', 'DRIVER'] as const) {
      expect(rolesGrant([role], 'user:read_any')).toBe(false);
      expect(rolesGrant([role], 'profile:update_own')).toBe(true);
    }
  });

  it('gives the ADMIN role everything except customer and driver actions', () => {
    // Admins book rides through their CUSTOMER role; the ADMIN role alone never books on anyone's behalf (§5).
    const notAdmin: string[] = [
      'driver_profile:manage_own',
      'offer:respond',
      'presence:manage_own',
      'trip:drive',
      'ride:read_otp',
      'ride:share',
      'ride:pay',
      'earnings:read_own',
      'ride:book',
      'ride:cancel_own',
    ];
    expect(
      PERMISSIONS.filter((p) => !notAdmin.includes(p)).every((p) => rolesGrant(['ADMIN'], p)),
    ).toBe(true);
    expect(
      PERMISSIONS.filter((p) => notAdmin.includes(p)).some((p) => rolesGrant(['ADMIN'], p)),
    ).toBe(false);
    expect(rolesGrant(['ADMIN', 'CUSTOMER'], 'ride:book')).toBe(true);
  });

  it('lets only drivers answer offers and only customers book (APP_PERMISSIONS.md §5, §7)', () => {
    expect(rolesGrant(['CUSTOMER'], 'offer:respond')).toBe(false);
    expect(rolesGrant(['DRIVER'], 'offer:respond')).toBe(true);
    expect(rolesGrant(['DRIVER'], 'ride:book')).toBe(false);
    expect(rolesGrant(['CUSTOMER'], 'ride:book')).toBe(true);
  });

  it('keeps verification and document viewing admin-only (APP_PERMISSIONS.md §4)', () => {
    for (const p of ['driver_verification:review', 'driver_document:view_any'] as const) {
      expect(rolesGrant(['CUSTOMER', 'DRIVER'], p)).toBe(false);
      expect(rolesGrant(['ADMIN'], p)).toBe(true);
    }
    expect(rolesGrant(['CUSTOMER'], 'driver:apply')).toBe(true);
  });
  it('keeps refunds, wallet adjustments and payouts admin-only; everyone has their own wallet (§7)', () => {
    for (const p of [
      'payment:refund',
      'wallet:adjust',
      'wallet:view_any',
      'payout:manage',
    ] as const) {
      expect(rolesGrant(['CUSTOMER', 'DRIVER'], p)).toBe(false);
      expect(rolesGrant(['ADMIN'], p)).toBe(true);
    }
    for (const role of ['CUSTOMER', 'DRIVER', 'ADMIN'] as const)
      expect(rolesGrant([role], 'wallet:manage_own')).toBe(true);
  });
  it('lets everyone read and mark their own notifications (§10)', () => {
    for (const role of ['CUSTOMER', 'DRIVER', 'ADMIN'] as const)
      expect(rolesGrant([role], 'notification:read_own')).toBe(true);
  });
  it('lets everyone handle their own support tickets and only admins the queue (§8)', () => {
    for (const role of ['CUSTOMER', 'DRIVER', 'ADMIN'] as const)
      expect(rolesGrant([role], 'support:manage_own')).toBe(true);
    expect(rolesGrant(['CUSTOMER', 'DRIVER'], 'support:manage_any')).toBe(false);
    expect(rolesGrant(['ADMIN'], 'support:manage_any')).toBe(true);
  });
  it('lets customers and drivers chat on their own bookings and only admins moderate (§12.6)', () => {
    for (const role of ['CUSTOMER', 'DRIVER'] as const)
      expect(rolesGrant([role], 'ride:chat')).toBe(true);
    expect(rolesGrant(['CUSTOMER', 'DRIVER'], 'chat:moderate')).toBe(false);
    expect(rolesGrant(['ADMIN'], 'chat:moderate')).toBe(true);
  });
});

describe('admin user lookup', () => {
  it('is 401 without a token and 403 for a customer', async () => {
    const customer = await login(t);
    await api().get(`/api/v1/admin/users/${customer.user.id}`).expect(401);
    const res = await api()
      .get(`/api/v1/admin/users/${customer.user.id}`)
      .set(bearer(customer.accessToken));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('works for an admin; the role applies from the next login', async () => {
    const phone = fakePhone();
    const before = await login(t, phone);
    await grantRole(dbOf(t.pool), before.user.id, 'ADMIN');
    // The old access token still carries only CUSTOMER.
    await api()
      .get(`/api/v1/admin/users/${before.user.id}`)
      .set(bearer(before.accessToken))
      .expect(403);

    const admin = await login(t, phone);
    expect(admin.user.roles).toEqual(['ADMIN', 'CUSTOMER']);
    const someone = await login(t);
    const res = await api()
      .get(`/api/v1/admin/users/${someone.user.id}`)
      .set(bearer(admin.accessToken))
      .expect(200);
    expect(res.body.id).toBe(someone.user.id);
    await api()
      .get('/api/v1/admin/users/00000000-0000-0000-0000-000000000000')
      .set(bearer(admin.accessToken))
      .expect(404);
  });
});
