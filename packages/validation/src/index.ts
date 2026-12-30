import {
  APP_KINDS,
  CHAT_PHOTO_CONTENT_TYPES,
  BOOKABLE_PAYMENT_METHODS,
  DEVICE_PLATFORMS,
  DOCUMENT_TYPES,
  GENDERS,
  MAX_CHAT_PHOTO_BYTES,
  MAX_UPLOAD_BYTES,
  NOTIFICATION_APPS,
  REVIEW_DECISIONS,
  TICKET_STATUSES,
  UPLOAD_CONTENT_TYPES,
} from '@taskerrr/shared-types';
import { z } from 'zod';

/** Longitude first, then latitude (AI rule R-23). */
export const lngLatSchema = z.object({
  lng: z.number().min(-180).max(180),
  lat: z.number().min(-90).max(90),
});
export type LngLat = z.infer<typeof lngLatSchema>;

/** Indian mobile number, normalised to E.164 (+91XXXXXXXXXX). */
export const indianPhoneSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^(?:\+91|91|0)?[6-9]\d{9}$/, 'Enter a valid Indian mobile number'))
  .transform((v) => `+91${v.slice(-10)}`);

/** Client-generated key for POST retries (loop rules B5). */
export const idempotencyKeySchema = z
  .string()
  .min(16)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

/** Page size is capped at 100 (loop rules B7). */
export const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(200).optional(),
});

// ---- Phase 1: auth and account inputs ----

export const otpRequestSchema = z.object({ phone: indianPhoneSchema });

export const otpVerifySchema = z.object({
  phone: indianPhoneSchema,
  code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'),
  deviceId: z.string().min(8).max(100).optional(),
});

export const refreshSchema = z.object({ refreshToken: z.string().min(32).max(200) });

export const profileUpdateSchema = z
  .object({
    fullName: z.string().trim().min(2).max(100).optional(),
    email: z.string().trim().toLowerCase().email().max(254).nullable().optional(),
    gender: z.enum(GENDERS).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const savedLocationInputSchema = z.object({
  label: z.string().trim().min(1).max(40),
  address: z.string().trim().min(1).max(300),
  lng: lngLatSchema.shape.lng,
  lat: lngLatSchema.shape.lat,
});

export const savedLocationUpdateSchema = savedLocationInputSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update')
  .refine((v) => (v.lng === undefined) === (v.lat === undefined), 'Send lng and lat together');

export const deviceRegisterSchema = z.object({
  fcmToken: z.string().min(20).max(4096),
  platform: z.enum(DEVICE_PLATFORMS),
  app: z.enum(APP_KINDS),
  appVersion: z.string().max(30).optional(),
});

export const deviceRemoveSchema = z.object({ fcmToken: z.string().min(20).max(4096) });

// ---- Phase 2: driver onboarding inputs ----

/** Indian driving licence, normalised: e.g. "MH01 20110012345" → "MH0120110012345". */
export const licenceNumberSchema = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase().replace(/[\s-]/g, ''))
  .pipe(
    z.string().regex(/^[A-Z]{2}[0-9A-Z]{8,16}$/, 'Enter the licence number as printed on the card'),
  );

/** Indian registration, normalised: "MH 01 AB 1234" → "MH01AB1234". Also BH series ("22BH1234AA"). */
export const registrationNumberSchema = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase().replace(/[\s-]/g, ''))
  .pipe(
    z
      .string()
      .regex(
        /^([A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}|\d{2}BH\d{4}[A-Z]{1,2})$/,
        'Enter the number plate, e.g. MH01AB1234',
      ),
  );

export const driverApplySchema = z.object({ licenceNumber: licenceNumberSchema });

const currentYear = () => new Date().getUTCFullYear();
export const vehicleInputSchema = z.object({
  vehicleTypeCode: z.string().trim().toUpperCase().min(2).max(20),
  registrationNumber: registrationNumberSchema,
  brand: z.string().trim().min(1).max(40),
  model: z.string().trim().min(1).max(40),
  color: z.string().trim().min(1).max(30),
  manufacturingYear: z.coerce
    .number()
    .int()
    .min(1990)
    .refine((y) => y <= currentYear() + 1, 'Year is in the future'),
});

export const vehicleUpdateSchema = vehicleInputSchema
  .omit({ vehicleTypeCode: true, registrationNumber: true })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const uploadUrlRequestSchema = z.object({
  documentType: z.enum(DOCUMENT_TYPES),
  vehicleId: z.string().uuid().optional(),
  contentType: z.enum(UPLOAD_CONTENT_TYPES),
  sizeBytes: z.number().int().min(1).max(MAX_UPLOAD_BYTES, 'Files can be up to 10 MB'),
});

export const completeUploadSchema = z.object({
  expiryDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
    .optional(),
});

export const reviewSchema = z
  .object({
    decision: z.enum(REVIEW_DECISIONS),
    reason: z.string().trim().min(3).max(500).optional(),
  })
  .refine((v) => v.decision === 'APPROVE' || v.reason !== undefined, {
    message: 'A rejection needs a reason the driver can act on',
    path: ['reason'],
  });

export const verificationQueueQuerySchema = paginationSchema.extend({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).default('PENDING'),
});

// ---- Phase 3: quotes ----

export const couponCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{3,30}$/, 'Coupon codes are 3–30 letters or digits');

/** Q56 default: at most 3 stops between pickup and drop. */
export const MAX_RIDE_STOPS = 3;

export const quoteRequestSchema = z.object({
  pickup: lngLatSchema,
  drop: lngLatSchema,
  stops: z
    .array(lngLatSchema.extend({ address: z.string().trim().min(1).max(300).optional() }))
    .max(MAX_RIDE_STOPS, `Add at most ${MAX_RIDE_STOPS} stops`)
    .optional(),
  couponCode: couponCodeSchema.optional(),
});

// ---- Phase 4: booking ----

export const bookRideSchema = z.object({
  quoteId: z.string().uuid(),
  vehicleTypeId: z.string().uuid(),
  paymentMethod: z.enum(BOOKABLE_PAYMENT_METHODS),
  pickupAddress: z.string().trim().min(1).max(300).optional(),
  dropAddress: z.string().trim().min(1).max(300).optional(),
  /** Book for later (Phase 8). The server checks the allowed window against its own clock. */
  scheduledAt: z.iso.datetime({ offset: true }).optional(),
});

export const cancelRideSchema = z.object({ reason: z.string().trim().min(3).max(300) });

// ---- Phase 4 slice B: presence ----

export const goOnlineSchema = z.object({
  vehicleId: z.string().uuid(),
  lng: lngLatSchema.shape.lng,
  lat: lngLatSchema.shape.lat,
});

export const locationUpdateSchema = z.object({
  lng: lngLatSchema.shape.lng,
  lat: lngLatSchema.shape.lat,
  ts: z.number().int().positive(),
  heading: z.number().min(0).max(360).optional(),
  speed: z.number().min(0).max(100).optional(),
});

// ---- Phase 5: trip ----

export const verifyRideOtpSchema = z.object({
  otp: z.string().regex(/^\d{4}$/, 'Enter the 4-digit code'),
});

export const driverCancelSchema = z.object({
  reason: z.string().trim().min(3).max(300),
  /** Only after waiting 5 minutes at the pickup (APP_PERMISSIONS.md §5). */
  customerNoShow: z.boolean().default(false),
});

// ---- Phase 5 slice B: safety ----

export const emergencyContactSchema = z.object({
  name: z.string().trim().min(1).max(60),
  phone: indianPhoneSchema,
});

export const raiseSosSchema = z.object({
  lng: lngLatSchema.shape.lng.optional(),
  lat: lngLatSchema.shape.lat.optional(),
  note: z.string().trim().max(200).optional(),
});

export const resolveSosSchema = z.object({ note: z.string().trim().min(3).max(500) });

export const sosQueueQuerySchema = z.object({
  status: z.enum(['OPEN', 'ACKNOWLEDGED', 'RESOLVED']).default('OPEN'),
});

// ---- Phase 6: payments ----

export const payRideSchema = z.object({ method: z.enum(['UPI', 'CARD']) });

export const verifyPaymentSchema = z.object({
  gatewayPaymentId: z.string().min(4).max(64),
  signature: z.string().min(16).max(256),
});

// ---- Phase 6 slice B: wallet, refunds, payouts ----

const paise = z.number().int();
export const walletTopupSchema = z.object({ amountPaise: paise.positive() });
export const refundSchema = z.object({
  amountPaise: paise.positive(),
  reason: z.string().trim().min(3).max(300),
});
export const walletAdjustSchema = z.object({
  amountPaise: paise.refine((v) => v !== 0, 'Amount cannot be zero'),
  reason: z.string().trim().min(3).max(200),
});
export const payoutSchema = z.object({
  driverId: z.string().uuid(),
  reference: z.string().trim().min(3).max(100),
});
export const payoutPreviewQuerySchema = z.object({ driverId: z.string().uuid() });

// ---- Phase 7: ratings and ride history ----
export const rateRideSchema = z.object({
  score: z.number().int().min(1).max(5),
  comment: z.string().trim().max(300).optional(),
});
/** Keyset pagination: an opaque cursor from the previous page; at most 50 rows a page (loop rules B7). */
export const historyQuerySchema = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const hideRatingSchema = z.object({ reason: z.string().trim().min(3).max(200) });
export const adminRatingsQuerySchema = z.object({
  revieweeId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Phase 7 notifications: each app lists its own (one phone can use both apps). */
export const notificationsQuerySchema = historyQuerySchema.extend({
  app: z.enum(NOTIFICATION_APPS).default('CUSTOMER'),
});
/** Mark these as read, or every notification of that app when `ids` is left out. */
export const markNotificationsReadSchema = z.object({
  app: z.enum(NOTIFICATION_APPS).default('CUSTOMER'),
  ids: z.array(z.string().uuid()).min(1).max(100).optional(),
});

/** Phase 7 support tickets (APP_PERMISSIONS.md §8). An optional ride the person took part in. */
export const createTicketSchema = z.object({
  subject: z.string().trim().min(3).max(120),
  description: z.string().trim().min(10).max(2000),
  rideId: z.string().uuid().optional(),
});
export const ticketMessageSchema = z.object({ body: z.string().trim().min(1).max(2000) });
export const ticketStatusSchema = z.object({ status: z.enum(TICKET_STATUSES) });
export const adminTicketsQuerySchema = historyQuerySchema.extend({
  status: z.enum(TICKET_STATUSES).optional(),
  mine: z.enum(['true', 'false']).optional(),
});
/** Leave `adminId` out to take the ticket yourself. */
export const assignTicketSchema = z.object({ adminId: z.string().uuid().optional() });

/** Phase 7 chat (APP_PERMISSIONS.md §12.6). A message has text, a photo, or both. */
export const chatMessageSchema = z
  .object({
    body: z.string().trim().min(1).max(1000).optional(),
    photoKey: z.string().max(200).optional(),
  })
  .refine((m) => m.body !== undefined || m.photoKey !== undefined, {
    message: 'Write a message or add a photo',
  });
export const chatPhotoUploadSchema = z.object({
  contentType: z.enum(CHAT_PHOTO_CONTENT_TYPES),
  sizeBytes: z.number().int().min(1).max(MAX_CHAT_PHOTO_BYTES),
});
export const hideChatMessageSchema = z.object({ reason: z.string().trim().min(3).max(200) });
