-- Phase 7 slice C: in-app notifications (PDF table 17) for the key events: offer, driver assigned, driver
-- arrived, ride completed, payment received. A push goes out once, when the row is first inserted.

CREATE TABLE notifications (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- One phone number can use both apps; each app lists only its own notifications.
  app         VARCHAR(10) NOT NULL CHECK (app IN ('CUSTOMER', 'DRIVER')),
  type        VARCHAR(30) NOT NULL CHECK (
                type IN ('RIDE_OFFER', 'DRIVER_ASSIGNED', 'DRIVER_ARRIVED', 'RIDE_COMPLETED', 'PAYMENT_RECEIVED')
              ),
  title       VARCHAR(80) NOT NULL,
  message     VARCHAR(300) NOT NULL,
  ride_id     UUID REFERENCES rides (id),
  -- Names the event that caused it, so a repeated event adds no second row and no second push (loop rules B5).
  dedupe_key  VARCHAR(150) NOT NULL,
  is_read     BOOLEAN NOT NULL DEFAULT false,
  read_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT notifications_one_per_event UNIQUE (dedupe_key),
  CONSTRAINT notifications_read_has_time CHECK (is_read = (read_at IS NOT NULL))
);
CREATE INDEX notifications_user_recent_idx ON notifications (user_id, app, created_at DESC, id DESC);
CREATE INDEX notifications_user_unread_idx ON notifications (user_id, app) WHERE NOT is_read;

-- A notification is a record of what we told someone: only the read flag may change afterwards.
CREATE FUNCTION notifications_only_read_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.user_id, NEW.app, NEW.type, NEW.title, NEW.message, NEW.ride_id, NEW.dedupe_key, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.user_id, OLD.app, OLD.type, OLD.title, OLD.message, OLD.ride_id, OLD.dedupe_key, OLD.created_at) THEN
    RAISE EXCEPTION 'notifications: only is_read and read_at may change';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER notifications_only_read_changes BEFORE UPDATE ON notifications
  FOR EACH ROW EXECUTE FUNCTION notifications_only_read_changes();
