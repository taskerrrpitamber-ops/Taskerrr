import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  customType,
  date,
  decimal,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

// Typed mirror of the SQL migrations. The migrations in backend/migrations stay the source of truth
// (AI rule R-24); tests/schema-drift.test.ts fails if this file and the database disagree.

/** PostGIS point. Read and write it with the helpers in db/geo.ts, longitude first (R-23). */
const geographyPoint = customType<{ data: string }>({ dataType: () => 'geography(Point,4326)' });
const geographyMultiPolygon = customType<{ data: string }>({
  dataType: () => 'geography(MultiPolygon,4326)',
});

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
};

export const users = pgTable('users', {
  id: uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  fullName: varchar('full_name', { length: 100 }),
  phone: varchar('phone', { length: 16 }).unique(),
  email: varchar('email', { length: 254 }),
  passwordHash: text('password_hash'),
  profileImage: text('profile_image'),
  gender: varchar('gender', { length: 20 }),
  isVerified: boolean('is_verified').notNull().default(false),
  isBlocked: boolean('is_blocked').notNull().default(false),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps,
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const userRoles = pgTable(
  'user_roles',
  {
    userId: uuid('user_id').notNull(),
    role: varchar('role', { length: 20 }).notNull(),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.userId, t.role] })],
);

export const authSessions = pgTable('auth_sessions', {
  id: uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  userId: uuid('user_id').notNull(),
  familyId: uuid('family_id').notNull(),
  refreshTokenHash: text('refresh_token_hash').notNull().unique(),
  deviceId: varchar('device_id', { length: 100 }),
  userAgent: varchar('user_agent', { length: 300 }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  replacedBy: uuid('replaced_by'),
  ...timestamps,
});

export const userDevices = pgTable('user_devices', {
  id: uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  userId: uuid('user_id').notNull(),
  fcmToken: text('fcm_token').notNull().unique(),
  platform: varchar('platform', { length: 10 }).notNull(),
  app: varchar('app', { length: 10 }).notNull(),
  appVersion: varchar('app_version', { length: 30 }),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  ...timestamps,
});

export const savedLocations = pgTable('saved_locations', {
  id: uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  userId: uuid('user_id').notNull(),
  label: varchar('label', { length: 40 }).notNull(),
  address: varchar('address', { length: 300 }).notNull(),
  location: geographyPoint('location').notNull(),
  ...timestamps,
});

// ---- Phase 2 ----

export const auditLogs = pgTable('audit_logs', {
  id: uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  actorId: uuid('actor_id'),
  action: varchar('action', { length: 60 }).notNull(),
  entityType: varchar('entity_type', { length: 40 }).notNull(),
  entityId: uuid('entity_id'),
  before: jsonb('before'),
  after: jsonb('after'),
  reason: varchar('reason', { length: 500 }),
  requestId: varchar('request_id', { length: 64 }),
  ...timestamps,
});

export const serviceAreas = pgTable('service_areas', {
  id: uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  name: varchar('name', { length: 80 }).notNull().unique(),
  city: varchar('city', { length: 60 }).notNull(),
  boundary: geographyMultiPolygon('boundary').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  ...timestamps,
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const vehicleTypes = pgTable('vehicle_types', {
  id: uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  code: varchar('code', { length: 20 }).notNull().unique(),
  name: varchar('name', { length: 40 }).notNull().unique(),
  capacity: integer('capacity').notNull(),
  iconUrl: text('icon_url'),
  isActive: boolean('is_active').notNull().default(true),
  ...timestamps,
});

export const drivers = pgTable('drivers', {
  id: uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  userId: uuid('user_id').notNull().unique(),
  licenceNumber: varchar('licence_number', { length: 20 }).notNull().unique(),
  verificationStatus: varchar('verification_status', { length: 20 }).notNull().default('PENDING'),
  rejectionReason: varchar('rejection_reason', { length: 500 }),
  availabilityStatus: varchar('availability_status', { length: 20 }).notNull().default('OFFLINE'),
  activeVehicleId: uuid('active_vehicle_id'),
  averageRating: decimal('average_rating', { precision: 3, scale: 2 }),
  ratingCount: integer('rating_count').notNull().default(0),
  totalRides: integer('total_rides').notNull().default(0),
  isHelperEnabled: boolean('is_helper_enabled').notNull().default(false),
  helperVerificationStatus: varchar('helper_verification_status', { length: 20 }),
  verifiedBy: uuid('verified_by'),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  ...timestamps,
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const vehicles = pgTable('vehicles', {
  id: uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  driverId: uuid('driver_id').notNull(),
  vehicleTypeId: uuid('vehicle_type_id').notNull(),
  registrationNumber: varchar('registration_number', { length: 15 }).notNull().unique(),
  brand: varchar('brand', { length: 40 }).notNull(),
  model: varchar('model', { length: 40 }).notNull(),
  color: varchar('color', { length: 30 }).notNull(),
  manufacturingYear: smallint('manufacturing_year').notNull(),
  verificationStatus: varchar('verification_status', { length: 20 }).notNull().default('PENDING'),
  rejectionReason: varchar('rejection_reason', { length: 500 }),
  isActive: boolean('is_active').notNull().default(true),
  ...timestamps,
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const driverDocuments = pgTable('driver_documents', {
  id: uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  driverId: uuid('driver_id').notNull(),
  vehicleId: uuid('vehicle_id'),
  documentType: varchar('document_type', { length: 30 }).notNull(),
  storageKey: text('storage_key').notNull().unique(),
  contentType: varchar('content_type', { length: 50 }).notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  uploadedAt: timestamp('uploaded_at', { withTimezone: true }),
  expiryDate: date('expiry_date', { mode: 'string' }),
  verificationStatus: varchar('verification_status', { length: 20 }).notNull().default('PENDING'),
  rejectionReason: varchar('rejection_reason', { length: 500 }),
  verifiedBy: uuid('verified_by'),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  ...timestamps,
});

// ---- Phase 3 ----

export const fareRules = pgTable('fare_rules', {
  id: uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  serviceAreaId: uuid('service_area_id').notNull(),
  vehicleTypeId: uuid('vehicle_type_id').notNull(),
  serviceType: varchar('service_type', { length: 20 }).notNull().default('RIDE'),
  baseFarePaise: bigint('base_fare_paise', { mode: 'number' }).notNull(),
  perKmPaise: bigint('per_km_paise', { mode: 'number' }).notNull(),
  perMinutePaise: bigint('per_minute_paise', { mode: 'number' }).notNull(),
  minimumFarePaise: bigint('minimum_fare_paise', { mode: 'number' }).notNull(),
  surgeBps: integer('surge_bps').notNull().default(10000),
  commissionBps: integer('commission_bps').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  ...timestamps,
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const coupons = pgTable('coupons', {
  id: uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  code: varchar('code', { length: 30 }).notNull().unique(),
  description: varchar('description', { length: 200 }),
  discountType: varchar('discount_type', { length: 10 }).notNull(),
  discountValue: integer('discount_value').notNull(),
  maximumDiscountPaise: bigint('maximum_discount_paise', { mode: 'number' }),
  minimumRideAmountPaise: bigint('minimum_ride_amount_paise', { mode: 'number' })
    .notNull()
    .default(0),
  usageLimit: integer('usage_limit'),
  usedCount: integer('used_count').notNull().default(0),
  perUserLimit: integer('per_user_limit').notNull().default(1),
  validFrom: timestamp('valid_from', { withTimezone: true }).notNull(),
  validUntil: timestamp('valid_until', { withTimezone: true }).notNull(),
  isActive: boolean('is_active').notNull().default(true),
  ...timestamps,
});

export const couponRedemptions = pgTable('coupon_redemptions', {
  id: uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  couponId: uuid('coupon_id').notNull(),
  userId: uuid('user_id').notNull(),
  rideId: uuid('ride_id'),
  discountPaise: bigint('discount_paise', { mode: 'number' }).notNull(),
  ...timestamps,
});

export const allTables = {
  users,
  userRoles,
  authSessions,
  userDevices,
  savedLocations,
  auditLogs,
  serviceAreas,
  vehicleTypes,
  drivers,
  vehicles,
  driverDocuments,
  fareRules,
  coupons,
  couponRedemptions,
};
