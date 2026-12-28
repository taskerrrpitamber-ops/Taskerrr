// Error codes and their HTTP status (AI rule R-51). Changing these is a contract change (YELLOW).
export const ERROR_CODES = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  OTP_INVALID: 400,
  OTP_LOCKED: 429,
  SESSION_INVALID: 401,
  LIMIT_REACHED: 409,
  OUT_OF_SERVICE_AREA: 400,
  PROFILE_INCOMPLETE: 409,
  ACTIVE_RIDE_EXISTS: 409,
  COUPON_UNAVAILABLE: 409,
  OFFER_EXPIRED: 409,
  UNPAID_DUES: 409,
  ALREADY_PAID: 409,
  INSUFFICIENT_BALANCE: 409,
  ALREADY_RATED: 409,
  INVALID_STATE: 409,
  RIDE_NOT_AVAILABLE: 409,
  DRIVER_BUSY: 409,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  SERVICE_UNAVAILABLE: 503,
} as const;
export type ErrorCode = keyof typeof ERROR_CODES;

export interface ApiErrorBody {
  error: { code: ErrorCode; message: string; details?: Record<string, unknown> };
}
