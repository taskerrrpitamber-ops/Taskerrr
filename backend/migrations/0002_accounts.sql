-- Phase 1: accounts, roles, login sessions, push devices, saved places.
-- PDF tables 01 users, 02 user_roles, 14 saved_locations; plan §4.3 tables 20 auth_sessions, 21 user_devices.
-- Status / enum values mirror packages/shared-types (AI rule R-25).

CREATE TABLE users (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Collected after the first OTP login, so nullable (PDF: required before booking).
  full_name      VARCHAR(100),
  -- E.164 (+91XXXXXXXXXX). NULL only after account deletion (plan §4.2 #14).
  phone          VARCHAR(16) UNIQUE,
  email          VARCHAR(254),
  password_hash  TEXT,
  profile_image  TEXT,
  gender         VARCHAR(20) CHECK (gender IN ('MALE', 'FEMALE', 'OTHER', 'PREFER_NOT_TO_SAY')),
  is_verified    BOOLEAN NOT NULL DEFAULT false,
  is_blocked     BOOLEAN NOT NULL DEFAULT false,
  deleted_at     TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT users_phone_required_unless_deleted CHECK (phone IS NOT NULL OR deleted_at IS NOT NULL)
);
CREATE UNIQUE INDEX users_email_lower_uq ON users (lower(email)) WHERE email IS NOT NULL;

CREATE TABLE user_roles (
  user_id     UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role        VARCHAR(20) NOT NULL CHECK (role IN ('CUSTOMER', 'DRIVER', 'ADMIN')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, role)
);

-- One row per issued refresh token. Rotation: the old row is revoked and points at its replacement.
-- Re-using a revoked token (outside a short grace window) revokes the whole family.
CREATE TABLE auth_sessions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  family_id           UUID NOT NULL,
  refresh_token_hash  TEXT NOT NULL UNIQUE,
  device_id           VARCHAR(100),
  user_agent          VARCHAR(300),
  expires_at          TIMESTAMPTZ NOT NULL,
  revoked_at          TIMESTAMPTZ,
  replaced_by         UUID REFERENCES auth_sessions (id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX auth_sessions_user_idx ON auth_sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX auth_sessions_family_idx ON auth_sessions (family_id);

CREATE TABLE user_devices (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  fcm_token     TEXT NOT NULL UNIQUE,
  platform      VARCHAR(10) NOT NULL CHECK (platform IN ('IOS', 'ANDROID', 'WEB')),
  app           VARCHAR(10) NOT NULL CHECK (app IN ('CUSTOMER', 'DRIVER', 'ADMIN')),
  app_version   VARCHAR(30),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX user_devices_user_idx ON user_devices (user_id);

CREATE TABLE saved_locations (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  label       VARCHAR(40) NOT NULL,
  address     VARCHAR(300) NOT NULL,
  -- Longitude first, then latitude (AI rule R-23).
  location    GEOGRAPHY(Point, 4326) NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX saved_locations_user_idx ON saved_locations (user_id);
