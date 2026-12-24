-- Phase 3: fares and coupons. PDF tables 15 fare_rules, 16 coupons; plan §4.3 table 22 coupon_redemptions.
-- Money is integer paise (AI rule R-20). fare_rules.city became service_area_id (plan §4.2 #13).

CREATE TABLE fare_rules (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  service_area_id      UUID NOT NULL REFERENCES service_areas (id),
  vehicle_type_id      UUID NOT NULL REFERENCES vehicle_types (id),
  service_type         VARCHAR(20) NOT NULL DEFAULT 'RIDE'
                         CHECK (service_type IN ('RIDE', 'HELPER', 'PARCEL', 'RENTAL')),
  base_fare_paise      BIGINT NOT NULL CHECK (base_fare_paise >= 0),
  per_km_paise         BIGINT NOT NULL CHECK (per_km_paise >= 0),
  per_minute_paise     BIGINT NOT NULL CHECK (per_minute_paise >= 0),
  minimum_fare_paise   BIGINT NOT NULL CHECK (minimum_fare_paise >= 0),
  -- Surge in basis points: 10000 = 1.0x. Manual, set by admins (Q12 default). Never below 1.0x.
  surge_bps            INTEGER NOT NULL DEFAULT 10000 CHECK (surge_bps >= 10000),
  is_active            BOOLEAN NOT NULL DEFAULT true,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Only one active rule per zone, vehicle type and service.
CREATE UNIQUE INDEX fare_rules_one_active_uq ON fare_rules (service_area_id, vehicle_type_id, service_type) WHERE is_active;

CREATE TABLE coupons (
  id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code                        VARCHAR(30) NOT NULL UNIQUE CHECK (code = upper(code)),
  description                 VARCHAR(200),
  discount_type               VARCHAR(10) NOT NULL CHECK (discount_type IN ('FLAT', 'PERCENT')),
  -- FLAT: paise. PERCENT: basis points (1000 = 10%).
  discount_value              INTEGER NOT NULL CHECK (discount_value > 0),
  maximum_discount_paise      BIGINT CHECK (maximum_discount_paise > 0),
  minimum_ride_amount_paise   BIGINT NOT NULL DEFAULT 0 CHECK (minimum_ride_amount_paise >= 0),
  usage_limit                 INTEGER CHECK (usage_limit > 0),
  used_count                  INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  per_user_limit              INTEGER NOT NULL DEFAULT 1 CHECK (per_user_limit > 0),
  valid_from                  TIMESTAMPTZ NOT NULL,
  valid_until                 TIMESTAMPTZ NOT NULL,
  is_active                   BOOLEAN NOT NULL DEFAULT true,
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT coupons_percent_at_most_100 CHECK (discount_type <> 'PERCENT' OR discount_value <= 10000),
  CONSTRAINT coupons_valid_window CHECK (valid_until > valid_from),
  -- The database itself refuses to go over the global usage limit.
  CONSTRAINT coupons_usage_within_limit CHECK (usage_limit IS NULL OR used_count <= usage_limit)
);

-- One row per use. ride_id gets its foreign key when the rides table arrives (Phase 4).
CREATE TABLE coupon_redemptions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  coupon_id       UUID NOT NULL REFERENCES coupons (id),
  user_id         UUID NOT NULL REFERENCES users (id),
  ride_id         UUID,
  discount_paise  BIGINT NOT NULL CHECK (discount_paise >= 0),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT coupon_redemptions_one_per_ride UNIQUE (coupon_id, ride_id)
);
CREATE INDEX coupon_redemptions_user_idx ON coupon_redemptions (coupon_id, user_id);
