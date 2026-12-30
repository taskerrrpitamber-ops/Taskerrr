-- Phase 8 slice A: scheduled bookings (V1_SERVICES.md §2, Q55 default; owner approved the column, D-087).
-- A ride booked for later is inserted as SCHEDULED with its time; the worker moves it to SEARCHING 15 minutes before.
ALTER TABLE rides ADD COLUMN scheduled_at TIMESTAMPTZ NULL;

-- A SCHEDULED ride always knows when it is due.
ALTER TABLE rides ADD CONSTRAINT rides_scheduled_has_time
  CHECK (ride_status <> 'SCHEDULED' OR scheduled_at IS NOT NULL);

-- The every-minute starter looks for due bookings; the booking limit counts a customer's upcoming ones.
CREATE INDEX rides_scheduled_due_idx ON rides (scheduled_at) WHERE ride_status = 'SCHEDULED';
CREATE INDEX rides_scheduled_customer_idx ON rides (customer_id) WHERE ride_status = 'SCHEDULED';
