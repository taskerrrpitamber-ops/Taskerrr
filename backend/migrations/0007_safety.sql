-- Phase 5 slice B: safety. Plan §4.3 tables 27 emergency_contacts and 28 sos_events (Q23 default).

CREATE TABLE emergency_contacts (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name        VARCHAR(60) NOT NULL,
  phone       VARCHAR(16) NOT NULL,          -- E.164
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT emergency_contacts_one_per_phone UNIQUE (user_id, phone)
);

CREATE TABLE sos_events (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_id           UUID NOT NULL REFERENCES rides (id),
  raised_by         UUID NOT NULL REFERENCES users (id),
  raised_as         VARCHAR(10) NOT NULL CHECK (raised_as IN ('CUSTOMER', 'DRIVER')),
  location          GEOGRAPHY(Point, 4326),
  note              VARCHAR(200),
  status            VARCHAR(15) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED')),
  acknowledged_by   UUID REFERENCES users (id),
  acknowledged_at   TIMESTAMPTZ,
  resolved_by       UUID REFERENCES users (id),
  resolved_at       TIMESTAMPTZ,
  resolution_note   VARCHAR(500),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT sos_events_resolution_complete CHECK (status <> 'RESOLVED' OR (resolved_by IS NOT NULL AND resolution_note IS NOT NULL))
);
-- Pressing SOS again while one is open returns the same alert instead of sending a second (no alert storms).
CREATE UNIQUE INDEX sos_events_one_open_per_person ON sos_events (ride_id, raised_by) WHERE status <> 'RESOLVED';
CREATE INDEX sos_events_queue_idx ON sos_events (status, created_at);
