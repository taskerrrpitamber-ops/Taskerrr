-- Phase 7 slice E: in-app chat with photos per booking (plan §4.3 table 29, APP_PERMISSIONS.md §12.6, Q51).
-- A conversation is one ride with one driver: if the driver cancels and another accepts, they start a new one,
-- and neither driver sees the other's messages.

CREATE TABLE chat_messages (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_id            UUID NOT NULL REFERENCES rides (id),
  driver_id          UUID NOT NULL REFERENCES drivers (id),
  sender_id          UUID NOT NULL REFERENCES users (id),
  sender_role        VARCHAR(10) NOT NULL CHECK (sender_role IN ('CUSTOMER', 'DRIVER')),
  body               VARCHAR(1000),
  -- Private storage key only (AI rule R-44); links are signed when the chat is read.
  image_storage_key  TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chat_messages_has_content CHECK (body IS NOT NULL OR image_storage_key IS NOT NULL)
);
CREATE INDEX chat_messages_conversation_idx ON chat_messages (ride_id, driver_id, created_at, id);
-- One uploaded photo becomes at most one message.
CREATE UNIQUE INDEX chat_messages_one_use_per_photo ON chat_messages (image_storage_key)
  WHERE image_storage_key IS NOT NULL;
CREATE TRIGGER chat_messages_append_only BEFORE UPDATE OR DELETE ON chat_messages
  FOR EACH ROW EXECUTE FUNCTION forbid_row_change();

-- An admin hides an abusive message by adding a row here; the message itself is never changed (append-only).
CREATE TABLE chat_message_removals (
  message_id  UUID PRIMARY KEY REFERENCES chat_messages (id),
  removed_by  UUID NOT NULL REFERENCES users (id),
  reason      VARCHAR(200) NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TRIGGER chat_message_removals_append_only BEFORE UPDATE OR DELETE ON chat_message_removals
  FOR EACH ROW EXECUTE FUNCTION forbid_row_change();
