import type {
  ApiErrorBody,
  AuthTokens,
  AuthUser,
  ChatMessage,
  ChatPhotoContentType,
  ChatPhotoUpload,
  ChatThread,
  CheckoutOrder,
  DocumentType,
  DriverEarnings,
  DriverProfile,
  EmergencyContact,
  Gender,
  HealthResponse,
  LoginResponse,
  OtpRequestResponse,
  LocationAck,
  LocationUpdate,
  NotificationApp,
  NotificationPage,
  PaymentMethod,
  Payout,
  PresenceState,
  Quote,
  Ride,
  RideHistoryPage,
  RidePayment,
  RideRating,
  RideOffer,
  RideOtp,
  ReadyResponse,
  ReviewDecision,
  SavedLocation,
  Wallet,
  SharedTrip,
  ShareLink,
  SosAlert,
  SupportTicket,
  SupportTicketDetail,
  SupportTicketPage,
  TicketMessage,
  UploadContentType,
  UploadUrlResponse,
  VehicleType,
  VerificationQueueItem,
  ViewUrlResponse,
} from '@taskerrr/shared-types';
import { API_PREFIX } from '@taskerrr/shared-types';

// Limits from LOOP_AND_DEADLOCK_RULES.md B4 / B8.
const REQUEST_TIMEOUT_MS = 15_000;
const GET_BACKOFF_MS = [1_000, 2_000, 4_000];
const POST_BACKOFF_MS = [1_000, 3_000];

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody | undefined,
  ) {
    // Proxies and gateways may answer with a body that isn't our error shape.
    super(body?.error?.message ?? `Request failed with status ${status}`);
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  getAccessToken?: () => string | undefined;
  /** Sent as X-Device-Id so OTP limits count per phone handset, not per shared mobile IP. */
  getDeviceId?: () => string | undefined;
  fetchImpl?: typeof fetch;
  /** Overridable so tests don't wait for real backoff. */
  sleep?: (ms: number) => Promise<void>;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** POST/PATCH/DELETE are retried only when an idempotency key is given (B4). */
  idempotencyKey?: string;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const withJitter = (ms: number) => Math.round(ms * (0.5 + Math.random()));

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export function createApiClient(options: ApiClientOptions) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? defaultSleep;

  async function request<T>(path: string, req: RequestOptions = {}): Promise<T> {
    const method = req.method ?? 'GET';
    const backoff = method === 'GET' ? GET_BACKOFF_MS : req.idempotencyKey ? POST_BACKOFF_MS : [];
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (req.body !== undefined) headers['Content-Type'] = 'application/json';
    if (req.idempotencyKey) headers['Idempotency-Key'] = req.idempotencyKey;
    const token = options.getAccessToken?.();
    if (token) headers.Authorization = `Bearer ${token}`;
    const deviceId = options.getDeviceId?.();
    if (deviceId) headers['X-Device-Id'] = deviceId;

    for (let attempt = 0; ; attempt++) {
      let response: Response | undefined;
      // AbortController + timer instead of AbortSignal.timeout(), which not every React Native runtime has.
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        response = await fetchImpl(`${options.baseUrl}${API_PREFIX}${path}`, {
          method,
          headers,
          body: req.body === undefined ? undefined : JSON.stringify(req.body),
          signal: controller.signal,
        });
      } catch (networkError) {
        if (attempt >= backoff.length) throw networkError;
      } finally {
        clearTimeout(timer);
      }
      if (response) {
        if (response.status === 204) return undefined as T;
        if (response.ok) return (await response.json()) as T;
        if (!isRetryableStatus(response.status) || attempt >= backoff.length) {
          const body = (await response.json().catch(() => undefined)) as ApiErrorBody | undefined;
          throw new ApiError(response.status, body);
        }
      }
      await sleep(withJitter(backoff[attempt] as number));
    }
  }

  return {
    request,
    health: () => request<HealthResponse>('/health'),
    ready: () => request<ReadyResponse>('/ready'),

    // ---- auth (Phase 1). Login calls are not retried: no idempotency key (loop rules B4). ----
    requestOtp: (phone: string) =>
      request<OtpRequestResponse>('/auth/otp/request', { method: 'POST', body: { phone } }),
    verifyOtp: (phone: string, code: string) =>
      request<LoginResponse>('/auth/otp/verify', { method: 'POST', body: { phone, code } }),
    refresh: (refreshToken: string) =>
      request<AuthTokens>('/auth/refresh', { method: 'POST', body: { refreshToken } }),
    logout: () => request<void>('/auth/logout', { method: 'POST' }),

    // ---- account ----
    me: () => request<AuthUser>('/me'),
    updateMe: (patch: { fullName?: string; email?: string | null; gender?: Gender | null }) =>
      request<AuthUser>('/me', { method: 'PATCH', body: patch }),
    deleteMe: () => request<void>('/me', { method: 'DELETE' }),
    savedLocations: () => request<{ items: SavedLocation[] }>('/me/saved-locations'),
    addSavedLocation: (input: { label: string; address: string; lng: number; lat: number }) =>
      request<SavedLocation>('/me/saved-locations', { method: 'POST', body: input }),
    deleteSavedLocation: (id: string) =>
      request<void>(`/me/saved-locations/${encodeURIComponent(id)}`, { method: 'DELETE' }),

    // ---- driver onboarding (Phase 2) ----
    vehicleTypes: () => request<{ items: VehicleType[] }>('/vehicle-types'),
    applyToDrive: (licenceNumber: string) =>
      request<DriverProfile>('/drivers/apply', { method: 'POST', body: { licenceNumber } }),
    driverMe: () => request<DriverProfile>('/drivers/me'),
    addVehicle: (input: {
      vehicleTypeCode: string;
      registrationNumber: string;
      brand: string;
      model: string;
      color: string;
      manufacturingYear: number;
    }) => request<DriverProfile>('/drivers/me/vehicles', { method: 'POST', body: input }),
    documentUploadUrl: (input: {
      documentType: DocumentType;
      vehicleId?: string;
      contentType: UploadContentType;
      sizeBytes: number;
    }) =>
      request<UploadUrlResponse>('/drivers/me/documents/upload-url', {
        method: 'POST',
        body: input,
      }),
    completeDocument: (documentId: string, expiryDate?: string) =>
      request<DriverProfile>(`/drivers/me/documents/${encodeURIComponent(documentId)}/complete`, {
        method: 'POST',
        body: expiryDate ? { expiryDate } : {},
      }),

    // ---- quotes (Phase 3). Not retried on failure: the customer taps again (no idempotency key). ----
    createQuote: (input: {
      pickup: { lng: number; lat: number };
      drop: { lng: number; lat: number };
      couponCode?: string;
    }) => request<Quote>('/quotes', { method: 'POST', body: input }),
    getQuote: (quoteId: string) => request<Quote>(`/quotes/${encodeURIComponent(quoteId)}`),

    // ---- booking (Phase 4). POST /rides carries an Idempotency-Key, so it may be retried (loop rules B4/B5). ----
    bookRide: (
      idempotencyKey: string,
      input: {
        quoteId: string;
        vehicleTypeId: string;
        paymentMethod: PaymentMethod;
        pickupAddress?: string;
        dropAddress?: string;
      },
    ) => request<Ride>('/rides', { method: 'POST', body: input, idempotencyKey }),
    activeRide: () => request<{ ride: Ride | null }>('/rides/active'),
    ride: (rideId: string) => request<Ride>(`/rides/${encodeURIComponent(rideId)}`),
    cancelRide: (rideId: string, reason: string) =>
      request<Ride>(`/rides/${encodeURIComponent(rideId)}/cancel`, {
        method: 'POST',
        body: { reason },
      }),
    // ---- trip (Phase 5). Driver steps are conditional on the ride's state, so a repeat is refused, not doubled. ----
    rideOtp: (rideId: string) => request<RideOtp>(`/rides/${encodeURIComponent(rideId)}/otp`),
    startPickup: (rideId: string) =>
      request<Ride>(`/rides/${encodeURIComponent(rideId)}/start-pickup`, { method: 'POST' }),
    markArrived: (rideId: string) =>
      request<Ride>(`/rides/${encodeURIComponent(rideId)}/arrived`, { method: 'POST' }),
    verifyRideOtp: (rideId: string, otp: string) =>
      request<Ride>(`/rides/${encodeURIComponent(rideId)}/verify-otp`, {
        method: 'POST',
        body: { otp },
      }),
    completeRide: (rideId: string) =>
      request<Ride>(`/rides/${encodeURIComponent(rideId)}/complete`, { method: 'POST' }),
    driverCancelRide: (rideId: string, reason: string, customerNoShow = false) =>
      request<Ride>(`/rides/${encodeURIComponent(rideId)}/driver-cancel`, {
        method: 'POST',
        body: { reason, customerNoShow },
      }),
    // ---- safety (Phase 5) ----
    emergencyContacts: () => request<{ items: EmergencyContact[] }>('/me/emergency-contacts'),
    addEmergencyContact: (input: { name: string; phone: string }) =>
      request<EmergencyContact>('/me/emergency-contacts', { method: 'POST', body: input }),
    deleteEmergencyContact: (id: string) =>
      request<void>(`/me/emergency-contacts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    /** Safe to press twice: the server returns the same open alert (no second alert). */
    raiseSos: (rideId: string, input: { lng?: number; lat?: number; note?: string } = {}) =>
      request<SosAlert>(`/rides/${encodeURIComponent(rideId)}/sos`, {
        method: 'POST',
        body: input,
      }),
    shareRide: (rideId: string) =>
      request<ShareLink>(`/rides/${encodeURIComponent(rideId)}/share`, { method: 'POST' }),
    /** Public, no login: the share-trip page. */
    sharedTrip: (token: string) => request<SharedTrip>(`/share/${encodeURIComponent(token)}`),

    // ---- payments (Phase 6). Paying carries an Idempotency-Key; a repeat returns the same waiting order. ----
    ridePayment: (rideId: string) =>
      request<RidePayment>(`/rides/${encodeURIComponent(rideId)}/payment`),
    payRide: (rideId: string, method: 'UPI' | 'CARD', idempotencyKey: string) =>
      request<CheckoutOrder>(`/rides/${encodeURIComponent(rideId)}/pay`, {
        method: 'POST',
        body: { method },
        idempotencyKey,
      }),
    verifyPayment: (paymentId: string, gatewayPaymentId: string, signature: string) =>
      request<RidePayment>(`/payments/${encodeURIComponent(paymentId)}/verify`, {
        method: 'POST',
        body: { gatewayPaymentId, signature },
      }),
    confirmCash: (rideId: string) =>
      request<RidePayment>(`/rides/${encodeURIComponent(rideId)}/cash-collected`, {
        method: 'POST',
      }),
    driverEarnings: () => request<DriverEarnings>('/drivers/me/earnings'),
    driverPayouts: () => request<Payout[]>('/drivers/me/earnings/payouts'),
    payRideFromWallet: (rideId: string) =>
      request<RidePayment>(`/rides/${encodeURIComponent(rideId)}/pay-from-wallet`, {
        method: 'POST',
      }),
    wallet: () => request<Wallet>('/me/wallet'),

    // ---- Phase 7: history and ratings ----
    rideHistory: (cursor?: string) =>
      request<RideHistoryPage>(`/rides${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`),
    driverTrips: (cursor?: string) =>
      request<RideHistoryPage>(
        `/drivers/me/trips${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
      ),
    myRating: (rideId: string) =>
      request<{ rating: RideRating | null }>(`/rides/${encodeURIComponent(rideId)}/rating`),
    /** Not retried (no idempotency key): rating twice is refused by the server anyway (ALREADY_RATED). */
    rateRide: (rideId: string, score: number, comment?: string) =>
      request<RideRating>(`/rides/${encodeURIComponent(rideId)}/rating`, {
        method: 'POST',
        body: comment ? { score, comment } : { score },
      }),
    notifications: (app: NotificationApp, cursor?: string) =>
      request<NotificationPage>(
        `/me/notifications?app=${app}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      ),
    /** Leave `ids` out to mark all of that app's notifications read. Safe to repeat. */
    markNotificationsRead: (app: NotificationApp, ids?: string[]) =>
      request<{ unreadCount: number }>('/me/notifications/read', {
        method: 'POST',
        body: ids ? { app, ids } : { app },
      }),
    rideChat: (rideId: string) => request<ChatThread>(`/rides/${encodeURIComponent(rideId)}/chat`),
    chatPhotoUploadUrl: (
      rideId: string,
      input: { contentType: ChatPhotoContentType; sizeBytes: number },
    ) =>
      request<ChatPhotoUpload>(`/rides/${encodeURIComponent(rideId)}/chat/photo-upload-url`, {
        method: 'POST',
        body: input,
      }),
    /** Not retried: a repeat would send the text twice (a repeated photo is refused by the server). */
    sendChatMessage: (rideId: string, input: { body?: string; photoKey?: string }) =>
      request<ChatMessage>(`/rides/${encodeURIComponent(rideId)}/chat/messages`, {
        method: 'POST',
        body: input,
      }),
    supportTickets: (cursor?: string) =>
      request<SupportTicketPage>(
        `/support/tickets${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
      ),
    supportTicket: (ticketId: string) =>
      request<SupportTicketDetail>(`/support/tickets/${encodeURIComponent(ticketId)}`),
    createSupportTicket: (input: { subject: string; description: string; rideId?: string }) =>
      request<SupportTicket>('/support/tickets', { method: 'POST', body: input }),
    replySupportTicket: (ticketId: string, body: string) =>
      request<TicketMessage>(`/support/tickets/${encodeURIComponent(ticketId)}/messages`, {
        method: 'POST',
        body: { body },
      }),
    topupWallet: (amountPaise: number, idempotencyKey: string) =>
      request<CheckoutOrder>('/me/wallet/topup', {
        method: 'POST',
        body: { amountPaise },
        idempotencyKey,
      }),
    /** Development only (fake gateway): plays the gateway and settles the order. */
    devSettlePayment: (gatewayOrderId: string, outcome: 'succeed' | 'fail') =>
      request<{ simulated: string }>(
        `/dev-payments/${encodeURIComponent(gatewayOrderId)}/${outcome}`,
        { method: 'POST' },
      ),

    driverOffers: () => request<{ items: RideOffer[] }>('/drivers/me/offers'),
    acceptOffer: (offerId: string) =>
      request<Ride>(`/drivers/me/offers/${encodeURIComponent(offerId)}/accept`, { method: 'POST' }),
    driverActiveRide: () => request<{ ride: Ride | null }>('/drivers/me/offers/active-ride'),
    presence: () => request<PresenceState>('/drivers/me/presence'),
    goOnline: (input: { vehicleId: string; lng: number; lat: number }) =>
      request<PresenceState>('/drivers/me/online', { method: 'POST', body: input }),
    goOffline: () => request<PresenceState>('/drivers/me/offline', { method: 'POST' }),
    /** HTTP fallback when the socket is down; each update replaces the last, so it is never retried. */
    sendLocation: (update: LocationUpdate) =>
      request<LocationAck>('/drivers/me/location', { method: 'POST', body: update }),
    declineOffer: (offerId: string) =>
      request<void>(`/drivers/me/offers/${encodeURIComponent(offerId)}/decline`, {
        method: 'POST',
      }),

    // ---- admin verification (Phase 2) ----
    verificationQueue: (params: { status?: string; limit?: number; cursor?: string } = {}) => {
      const query = new URLSearchParams(
        Object.entries(params)
          .filter((e): e is [string, string] => e[1] !== undefined)
          .map(([k, v]) => [k, String(v)]),
      );
      return request<{ items: VerificationQueueItem[]; nextCursor: string | null }>(
        `/admin/verification/drivers?${query.toString()}`,
      );
    },
    verificationDriver: (driverId: string) =>
      request<DriverProfile & { isBlocked: boolean }>(
        `/admin/verification/drivers/${encodeURIComponent(driverId)}`,
      ),
    review: (
      target: 'drivers' | 'vehicles' | 'documents',
      id: string,
      decision: ReviewDecision,
      reason?: string,
    ) =>
      request<DriverProfile & { isBlocked: boolean }>(
        `/admin/verification/${target}/${encodeURIComponent(id)}/review`,
        { method: 'POST', body: reason ? { decision, reason } : { decision } },
      ),
    adminDocumentViewUrl: (documentId: string) =>
      request<ViewUrlResponse>(
        `/admin/verification/documents/${encodeURIComponent(documentId)}/view-url`,
      ),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
