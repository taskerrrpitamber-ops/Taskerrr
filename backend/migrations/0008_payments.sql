-- Phase 6 slice A: ride payments and driver earnings. PDF table 10 payments; plan §4.3 tables 23 payment_events,
-- 24 driver_earnings. Money is paise (AI rule R-20). Ride completion and payment are separate events (PDF p.4).

CREATE TABLE payments (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_id              UUID REFERENCES rides (id),
  user_id              UUID NOT NULL REFERENCES users (id),
  purpose              VARCHAR(20) NOT NULL CHECK (purpose IN ('RIDE_FARE', 'WALLET_TOPUP')),
  amount_paise         BIGINT NOT NULL CHECK (amount_paise > 0),
  currency             CHAR(3) NOT NULL DEFAULT 'INR',
  payment_method       VARCHAR(20) NOT NULL CHECK (payment_method IN ('CASH', 'UPI', 'CARD', 'WALLET')),
  payment_status       VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                         CHECK (payment_status IN ('PENDING', 'SUCCESS', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED', 'NEEDS_REVIEW')),
  gateway_name         VARCHAR(20),
  gateway_order_id     VARCHAR(64) UNIQUE,
  gateway_payment_id   VARCHAR(64) UNIQUE,
  -- Each unique to handle retries (PDF table 10, loop rules B5).
  idempotency_key      VARCHAR(160) NOT NULL UNIQUE,
  failure_reason       VARCHAR(300),
  reconcile_attempts   SMALLINT NOT NULL DEFAULT 0,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at              TIMESTAMPTZ,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT payments_ride_fare_has_ride CHECK ((purpose = 'RIDE_FARE') = (ride_id IS NOT NULL)),
  CONSTRAINT payments_paid_when_successful CHECK (payment_status NOT IN ('SUCCESS', 'REFUNDED', 'PARTIALLY_REFUNDED') OR paid_at IS NOT NULL)
);
-- A ride is paid at most once, and has at most one online attempt waiting at a time (no double charge, loop rules C).
CREATE UNIQUE INDEX payments_one_success_per_ride ON payments (ride_id)
  WHERE purpose = 'RIDE_FARE' AND payment_status IN ('SUCCESS', 'REFUNDED', 'PARTIALLY_REFUNDED');
CREATE UNIQUE INDEX payments_one_pending_per_ride ON payments (ride_id)
  WHERE purpose = 'RIDE_FARE' AND payment_status = 'PENDING';
CREATE INDEX payments_user_idx ON payments (user_id, created_at DESC);
CREATE INDEX payments_reconcile_idx ON payments (created_at) WHERE payment_status = 'PENDING' AND gateway_order_id IS NOT NULL;

-- Raw gateway webhooks. A repeated event id is ignored (loop rules B5). Append-only (AI rule R-26).
CREATE TABLE payment_events (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gateway           VARCHAR(20) NOT NULL,
  gateway_event_id  VARCHAR(128) NOT NULL,
  event_type        VARCHAR(60) NOT NULL,
  payload           JSONB NOT NULL,
  received_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT payment_events_once UNIQUE (gateway, gateway_event_id)
);
CREATE TRIGGER payment_events_append_only BEFORE UPDATE OR DELETE ON payment_events
  FOR EACH ROW EXECUTE FUNCTION forbid_row_change();

-- Commission per zone and vehicle type (Q9 default: a configurable percentage). 0 until the owner sets it (Q74).
ALTER TABLE fare_rules ADD COLUMN commission_bps INTEGER NOT NULL DEFAULT 0 CHECK (commission_bps BETWEEN 0 AND 10000);

-- One row per completed ride (PDF: "add separate records for driver earnings and commissions before live settlements").
-- Drivers earn on the full fare; coupon discounts are Taskerrr's cost (D-055, Q72).
CREATE TABLE driver_earnings (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_id             UUID NOT NULL UNIQUE REFERENCES rides (id),
  driver_id           UUID NOT NULL REFERENCES drivers (id),
  gross_fare_paise    BIGINT NOT NULL CHECK (gross_fare_paise >= 0),
  commission_bps      INTEGER NOT NULL CHECK (commission_bps BETWEEN 0 AND 10000),
  commission_paise    BIGINT NOT NULL CHECK (commission_paise >= 0),
  net_earning_paise   BIGINT NOT NULL CHECK (net_earning_paise >= 0),
  -- Cash the driver kept from the customer (cash rides). Settlement = net earning − cash kept.
  cash_collected_paise BIGINT NOT NULL DEFAULT 0 CHECK (cash_collected_paise >= 0),
  status              VARCHAR(15) NOT NULL DEFAULT 'UNSETTLED' CHECK (status IN ('UNSETTLED', 'SETTLED')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT driver_earnings_adds_up CHECK (gross_fare_paise = commission_paise + net_earning_paise)
);
CREATE INDEX driver_earnings_driver_idx ON driver_earnings (driver_id, created_at DESC);
