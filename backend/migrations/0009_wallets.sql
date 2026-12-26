-- Phase 6 slice B: wallet ledger, refunds, driver payouts. PDF tables 11 wallets, 12 wallet_transactions;
-- plan §4.3 table 25 payouts. Money is paise (AI rule R-20).

CREATE TABLE wallets (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL UNIQUE REFERENCES users (id),
  balance_paise  BIGINT NOT NULL DEFAULT 0,
  currency       CHAR(3) NOT NULL DEFAULT 'INR',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Plan §4.4 / loop rules C: a wallet can never go negative.
  CONSTRAINT wallet_balance_non_negative CHECK (balance_paise >= 0)
);

-- Immutable ledger (PDF: "keep entries immutable"; AI rule R-26). Corrections are new entries.
CREATE TABLE wallet_transactions (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id            UUID NOT NULL REFERENCES wallets (id),
  ride_id              UUID REFERENCES rides (id),
  payment_id           UUID REFERENCES payments (id),
  transaction_type     VARCHAR(10) NOT NULL CHECK (transaction_type IN ('CREDIT', 'DEBIT')),
  reason               VARCHAR(20) NOT NULL CHECK (reason IN ('TOPUP', 'RIDE_PAYMENT', 'REFUND', 'ADJUSTMENT')),
  amount_paise         BIGINT NOT NULL CHECK (amount_paise > 0),
  balance_after_paise  BIGINT NOT NULL CHECK (balance_after_paise >= 0),
  description          VARCHAR(200),
  idempotency_key      VARCHAR(160) NOT NULL UNIQUE,
  created_by           UUID REFERENCES users (id),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX wallet_transactions_wallet_idx ON wallet_transactions (wallet_id, created_at DESC);
CREATE TRIGGER wallet_transactions_append_only BEFORE UPDATE OR DELETE ON wallet_transactions
  FOR EACH ROW EXECUTE FUNCTION forbid_row_change();

-- v1 refunds go to the customer's wallet; refunds to the original card/UPI arrive with live Razorpay (Q75).
CREATE TABLE refunds (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id       UUID NOT NULL REFERENCES payments (id),
  amount_paise     BIGINT NOT NULL CHECK (amount_paise > 0),
  destination      VARCHAR(10) NOT NULL DEFAULT 'WALLET' CHECK (destination IN ('WALLET', 'GATEWAY')),
  reason           VARCHAR(300) NOT NULL,
  idempotency_key  VARCHAR(160) NOT NULL UNIQUE,
  created_by       UUID NOT NULL REFERENCES users (id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX refunds_payment_idx ON refunds (payment_id);
CREATE TRIGGER refunds_append_only BEFORE UPDATE OR DELETE ON refunds FOR EACH ROW EXECUTE FUNCTION forbid_row_change();

-- Weekly manual payouts (Q25 default): an admin transfers the money, then records it here with the bank reference.
-- amount = unsettled net earnings − cash the driver kept; negative means the driver owes Taskerrr.
CREATE TABLE payouts (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id           UUID NOT NULL REFERENCES drivers (id),
  amount_paise        BIGINT NOT NULL,
  rides_count         INTEGER NOT NULL CHECK (rides_count > 0),
  reference           VARCHAR(100) NOT NULL,
  created_by          UUID NOT NULL REFERENCES users (id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX payouts_driver_idx ON payouts (driver_id, created_at DESC);
CREATE TRIGGER payouts_append_only BEFORE UPDATE OR DELETE ON payouts FOR EACH ROW EXECUTE FUNCTION forbid_row_change();

ALTER TABLE driver_earnings ADD COLUMN payout_id UUID REFERENCES payouts (id);
ALTER TABLE driver_earnings ADD CONSTRAINT driver_earnings_settled_has_payout CHECK ((status = 'SETTLED') = (payout_id IS NOT NULL));
