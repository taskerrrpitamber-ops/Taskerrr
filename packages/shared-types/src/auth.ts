import type { Gender, Role } from './statuses.ts';

// Phase 1 auth and account contracts (IMPLEMENTATION_PLAN.md Phase 1).

export interface OtpRequestResponse {
  /** Same answer whether or not the phone has an account (no account enumeration). */
  expiresInSeconds: number;
}

export interface AuthUser {
  id: string;
  phone: string;
  fullName: string | null;
  email: string | null;
  gender: Gender | null;
  roles: Role[];
  isBlocked: boolean;
  /** True until the user has entered their name. */
  profileIncomplete: boolean;
}

export interface AuthTokens {
  accessToken: string;
  accessTokenExpiresInSeconds: number;
  refreshToken: string;
  refreshTokenExpiresInSeconds: number;
}

export interface LoginResponse extends AuthTokens {
  user: AuthUser;
  isNewUser: boolean;
}

export interface SavedLocation {
  id: string;
  label: string;
  address: string;
  lng: number;
  lat: number;
  createdAt: string;
}
