import type {
  ApiErrorBody,
  AuthTokens,
  AuthUser,
  Gender,
  HealthResponse,
  LoginResponse,
  OtpRequestResponse,
  ReadyResponse,
  SavedLocation,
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
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
