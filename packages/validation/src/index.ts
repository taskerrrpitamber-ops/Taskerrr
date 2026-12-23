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
