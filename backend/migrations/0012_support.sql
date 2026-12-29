-- Phase 7 slice D: support tickets (PDF table 18), optionally linked to a ride, with a reply thread.

CREATE TABLE support_tickets (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            UUID NOT NULL REFERENCES users (id),
  ride_id            UUID REFERENCES rides (id),
  subject            VARCHAR(120) NOT NULL,
  description        VARCHAR(2000) NOT NULL,
  status             VARCHAR(20) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'RESOLVED')),
  assigned_admin_id  UUID REFERENCES users (id),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at        TIMESTAMPTZ,
  CONSTRAINT support_tickets_resolved_has_time CHECK ((status = 'RESOLVED') = (resolved_at IS NOT NULL))
);
CREATE INDEX support_tickets_user_recent_idx ON support_tickets (user_id, created_at DESC, id DESC);
CREATE INDEX support_tickets_queue_idx ON support_tickets (status, created_at DESC, id DESC);
CREATE INDEX support_tickets_ride_idx ON support_tickets (ride_id) WHERE ride_id IS NOT NULL;

-- The reply thread is a record of what was said: never edited or deleted.
CREATE TABLE support_ticket_messages (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id   UUID NOT NULL REFERENCES support_tickets (id),
  author_id   UUID NOT NULL REFERENCES users (id),
  from_role   VARCHAR(10) NOT NULL CHECK (from_role IN ('USER', 'SUPPORT')),
  body        VARCHAR(2000) NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX support_ticket_messages_ticket_idx ON support_ticket_messages (ticket_id, created_at, id);
CREATE TRIGGER support_ticket_messages_append_only BEFORE UPDATE OR DELETE ON support_ticket_messages
  FOR EACH ROW EXECUTE FUNCTION forbid_row_change();
