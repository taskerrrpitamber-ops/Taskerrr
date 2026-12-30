// Single source of truth for status values (AI rule R-25). Migrations mirror these in CHECK constraints.

export const SERVICE_TYPES = ['RIDE', 'HELPER', 'PARCEL', 'RENTAL'] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];

export const ROLES = ['CUSTOMER', 'DRIVER', 'ADMIN'] as const;
export type Role = (typeof ROLES)[number];

export const OFFER_STATUSES = ['PENDING', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN'] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

export const PAYMENT_STATUSES = [
  'PENDING',
  'SUCCESS',
  'FAILED',
  'REFUNDED',
  'PARTIALLY_REFUNDED',
  'NEEDS_REVIEW',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const VERIFICATION_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const DOCUMENT_STATUSES = [...VERIFICATION_STATUSES, 'EXPIRED'] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const DRIVER_AVAILABILITY = ['OFFLINE', 'AVAILABLE', 'BUSY'] as const;
export type DriverAvailability = (typeof DRIVER_AVAILABILITY)[number];

export const TASK_TYPES = ['BUY_AND_BRING', 'PICKUP_AND_DROP', 'WAIT_IN_QUEUE', 'OTHER'] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export const TASK_STATUSES = [
  'PENDING',
  'DECLINED_BY_HELPER',
  'IN_PROGRESS',
  'AWAITING_CUSTOMER',
  'DONE',
  'SKIPPED',
  'CANCELLED',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Stops of a multi-stop booking (V1_SERVICES.md §3). PICKUP, DROP and TASK are for later services. */
export const RIDE_STOP_TYPES = ['PICKUP', 'STOP', 'DROP', 'TASK'] as const;
export type RideStopType = (typeof RIDE_STOP_TYPES)[number];

export const RIDE_STOP_STATUSES = ['PENDING', 'ARRIVED', 'DONE', 'SKIPPED'] as const;
export type RideStopStatus = (typeof RIDE_STOP_STATUSES)[number];

export const GENDERS = ['MALE', 'FEMALE', 'OTHER', 'PREFER_NOT_TO_SAY'] as const;
export type Gender = (typeof GENDERS)[number];

export const DEVICE_PLATFORMS = ['IOS', 'ANDROID', 'WEB'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

export const APP_KINDS = ['CUSTOMER', 'DRIVER', 'ADMIN'] as const;
export type AppKind = (typeof APP_KINDS)[number];
