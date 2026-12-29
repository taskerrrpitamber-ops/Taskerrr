import type { Role } from '@taskerrr/shared-types';

// Role → permission map (APP_PERMISSIONS.md §11). Routes check permission names, never role names,
// so splitting ADMIN into sub-roles later (Q24) is a change to this table only.
// Ownership and ride-state checks happen in each module's policies, not here.
const OWN_ACCOUNT = [
  'profile:read_own',
  'profile:update_own',
  'account:delete_own',
  'saved_location:manage_own',
  'device:manage_own',
] as const;

/** Phase 2 (APP_PERMISSIONS.md §4). Every logged-in user may apply to drive and read vehicle types. */
/** Phase 3: anyone logged in can get a quote (APP_PERMISSIONS.md §5; blocked users are refused at booking). */
const EVERYONE = [
  ...OWN_ACCOUNT,
  'driver:apply',
  'vehicle_type:read',
  'quote:create',
  'ride:read_own',
  'emergency_contact:manage_own',
  'ride:sos',
  'wallet:manage_own',
  'ride:rate',
  'notification:read_own',
  'support:manage_own',
  'ride:chat',
] as const;
/** Phase 4 (APP_PERMISSIONS.md §5): every user is a CUSTOMER; booking and cancelling are customer actions. */
const CUSTOMER_ONLY = [
  'ride:book',
  'ride:cancel_own',
  'ride:read_otp',
  'ride:share',
  'ride:pay',
] as const;
const DRIVER_ONLY = [
  'driver_profile:manage_own',
  'offer:respond',
  'presence:manage_own',
  'trip:drive',
  'earnings:read_own',
] as const;
const ADMIN_ONLY = [
  'user:read_any',
  'driver_verification:review',
  'driver_document:view_any',
  'sos:manage',
  'wallet:view_any',
  'wallet:adjust',
  'payment:refund',
  'payout:manage',
  'rating:moderate',
  'support:manage_any',
  'chat:moderate',
] as const;

export const PERMISSIONS = [...EVERYONE, ...CUSTOMER_ONLY, ...DRIVER_ONLY, ...ADMIN_ONLY] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  CUSTOMER: [...EVERYONE, ...CUSTOMER_ONLY],
  DRIVER: [...EVERYONE, ...DRIVER_ONLY],
  ADMIN: [...EVERYONE, ...ADMIN_ONLY],
};

export function rolesGrant(roles: readonly Role[], permission: Permission): boolean {
  return roles.some((role) => ROLE_PERMISSIONS[role].includes(permission));
}
