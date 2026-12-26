-- Phase 5: trip execution. Arrival time, the final fare's breakdown, and the ride OTP version.
-- The ride OTP is derived from a server secret + ride id + otp_version (never stored in plain text, AI rule R-45);
-- ride_otp_hash keeps a hash of the current code, and an admin "regenerate" bumps otp_version (Phase 8).

ALTER TABLE rides
  ADD COLUMN arrived_at            TIMESTAMPTZ,
  ADD COLUMN final_fare_breakdown  JSONB,
  ADD COLUMN otp_version           SMALLINT NOT NULL DEFAULT 1 CHECK (otp_version >= 1),
  ADD CONSTRAINT rides_otp_attempts_bounded CHECK (otp_attempts BETWEEN 0 AND 5),
  ADD CONSTRAINT rides_final_fare_after_completion CHECK (final_fare_paise IS NULL OR ride_status = 'COMPLETED');

-- Fare rules that priced a ride must not change under it (the final fare re-uses their rates).
-- Admins create a new rule instead of editing a used one (Phase 8 enforces this in the UI).
CREATE INDEX rides_fare_rule_idx ON rides (fare_rule_id);
