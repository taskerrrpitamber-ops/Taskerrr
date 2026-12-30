-- Phase 8 slice B: multi-stop bookings (V1_SERVICES.md §3, Q56 default; owner approved the table, D-087).
-- rides.pickup_location / drop_location stay the first and last point; this table holds the stops in between,
-- in order (seq 1 = first). Lock order (loop rules B1): always after the ride row, several rows by ascending seq.
CREATE TABLE ride_stops (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_id       UUID NOT NULL REFERENCES rides (id),
  seq           SMALLINT NOT NULL CHECK (seq BETWEEN 1 AND 20),
  stop_type     VARCHAR(10) NOT NULL CHECK (stop_type IN ('PICKUP', 'STOP', 'DROP', 'TASK')),
  location      GEOGRAPHY(Point, 4326) NOT NULL,
  address       VARCHAR(300),
  contact_name  VARCHAR(100),
  contact_phone VARCHAR(20),
  status        VARCHAR(10) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ARRIVED', 'DONE', 'SKIPPED')),
  arrived_at    TIMESTAMPTZ,
  departed_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ride_stops_ride_seq_uq UNIQUE (ride_id, seq),
  CONSTRAINT ride_stops_arrived_has_time CHECK (status NOT IN ('ARRIVED', 'DONE') OR arrived_at IS NOT NULL),
  CONSTRAINT ride_stops_done_has_time CHECK (status <> 'DONE' OR departed_at >= arrived_at)
);
