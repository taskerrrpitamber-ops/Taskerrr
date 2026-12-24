-- Phase 4: booking and dispatch. PDF tables 07 rides, 08 ride_requests, 09 ride_status_history,
-- with the fixes from IMPLEMENTATION_PLAN.md §4.2 and the indexes from §4.4.
-- Distances are metres and durations seconds (integers), money is paise (AI rule R-20).

CREATE TABLE rides (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id               UUID NOT NULL REFERENCES users (id),
  driver_id                 UUID REFERENCES drivers (id),
  vehicle_id                UUID REFERENCES vehicles (id),
  vehicle_type_id           UUID NOT NULL REFERENCES vehicle_types (id),
  service_area_id           UUID NOT NULL REFERENCES service_areas (id),
  service_type              VARCHAR(20) NOT NULL DEFAULT 'RIDE'
                              CHECK (service_type IN ('RIDE', 'HELPER', 'PARCEL', 'RENTAL')),
  pickup_location           GEOGRAPHY(Point, 4326) NOT NULL,
  drop_location             GEOGRAPHY(Point, 4326) NOT NULL,
  pickup_address            VARCHAR(300),
  drop_address              VARCHAR(300),
  estimated_distance_m      INTEGER NOT NULL CHECK (estimated_distance_m >= 0),
  estimated_duration_s      INTEGER NOT NULL CHECK (estimated_duration_s >= 0),
  actual_distance_m         INTEGER,
  actual_duration_s         INTEGER,
  estimated_fare_paise      BIGINT NOT NULL CHECK (estimated_fare_paise >= 0),
  discount_paise            BIGINT NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  final_fare_paise          BIGINT,
  fare_breakdown            JSONB NOT NULL,
  fare_rule_id              UUID NOT NULL REFERENCES fare_rules (id),
  coupon_id                 UUID REFERENCES coupons (id),
  ride_status               VARCHAR(30) NOT NULL CHECK (ride_status IN (
                              'SCHEDULED', 'REQUESTED', 'SEARCHING', 'ACCEPTED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED',
                              'OTP_VERIFIED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'NO_DRIVER_FOUND')),
  status_version            INTEGER NOT NULL DEFAULT 1,
  search_round              SMALLINT NOT NULL DEFAULT 0,
  reassignment_count        SMALLINT NOT NULL DEFAULT 0 CHECK (reassignment_count BETWEEN 0 AND 2),
  ride_otp_hash             TEXT,
  otp_attempts              SMALLINT NOT NULL DEFAULT 0,
  payment_method            VARCHAR(20) NOT NULL CHECK (payment_method IN ('CASH', 'UPI', 'CARD', 'WALLET')),
  idempotency_key           VARCHAR(128) NOT NULL,
  cancelled_by              UUID REFERENCES users (id),
  cancellation_reason       VARCHAR(300),
  requested_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  accepted_at               TIMESTAMPTZ,
  started_at                TIMESTAMPTZ,
  completed_at              TIMESTAMPTZ,
  cancelled_at              TIMESTAMPTZ,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- A repeated booking request (same key) finds the first ride instead of creating a second (loop rules B5).
  CONSTRAINT rides_customer_idempotency_uq UNIQUE (customer_id, idempotency_key),
  CONSTRAINT rides_assigned_has_vehicle CHECK ((driver_id IS NULL) = (vehicle_id IS NULL)),
  CONSTRAINT rides_discount_within_fare CHECK (discount_paise <= estimated_fare_paise)
);

-- From the PDF: a driver can hold only one active ride.
CREATE UNIQUE INDEX one_active_ride_per_driver ON rides (driver_id)
  WHERE ride_status IN ('ACCEPTED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'OTP_VERIFIED', 'IN_PROGRESS');
-- Added (plan §4.2 #3): a customer can hold only one active ride. SCHEDULED does not count.
CREATE UNIQUE INDEX one_active_ride_per_customer ON rides (customer_id)
  WHERE ride_status IN ('REQUESTED', 'SEARCHING', 'ACCEPTED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'OTP_VERIFIED', 'IN_PROGRESS');
CREATE INDEX rides_pickup_gix ON rides USING GIST (pickup_location);
CREATE INDEX rides_customer_history_idx ON rides (customer_id, requested_at DESC);
CREATE INDEX rides_driver_history_idx ON rides (driver_id, requested_at DESC) WHERE driver_id IS NOT NULL;
-- The stuck-ride watchdog scans non-terminal rides.
CREATE INDEX rides_open_status_idx ON rides (ride_status, updated_at)
  WHERE ride_status NOT IN ('COMPLETED', 'CANCELLED', 'NO_DRIVER_FOUND');

-- One offer per candidate driver (PDF table 08).
CREATE TABLE ride_requests (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_id             UUID NOT NULL REFERENCES rides (id),
  driver_id           UUID NOT NULL REFERENCES drivers (id),
  round_no            SMALLINT NOT NULL CHECK (round_no >= 1),
  status              VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                        CHECK (status IN ('PENDING', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN')),
  pickup_distance_m   INTEGER NOT NULL CHECK (pickup_distance_m >= 0),
  offered_fare_paise  BIGINT NOT NULL CHECK (offered_fare_paise >= 0),
  sent_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at          TIMESTAMPTZ NOT NULL,
  responded_at        TIMESTAMPTZ,
  -- The same ride is never offered twice to one driver (plan §4.2 #7).
  CONSTRAINT ride_requests_ride_driver_uq UNIQUE (ride_id, driver_id)
);
-- A driver holds at most one pending offer (loop rules B3).
CREATE UNIQUE INDEX one_pending_offer_per_driver ON ride_requests (driver_id) WHERE status = 'PENDING';
CREATE INDEX ride_requests_ride_idx ON ride_requests (ride_id, status);

-- Every status change (PDF table 09), append-only (AI rule R-26).
CREATE TABLE ride_status_history (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_id          UUID NOT NULL REFERENCES rides (id),
  previous_status  VARCHAR(30),
  new_status       VARCHAR(30) NOT NULL,
  changed_by       UUID REFERENCES users (id),    -- NULL for system events
  reason           VARCHAR(300),
  status_version   INTEGER NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX ride_status_history_ride_idx ON ride_status_history (ride_id, created_at);
CREATE TRIGGER ride_status_history_append_only BEFORE UPDATE OR DELETE ON ride_status_history
  FOR EACH ROW EXECUTE FUNCTION forbid_row_change();

ALTER TABLE coupon_redemptions ADD CONSTRAINT coupon_redemptions_ride_fk FOREIGN KEY (ride_id) REFERENCES rides (id);
