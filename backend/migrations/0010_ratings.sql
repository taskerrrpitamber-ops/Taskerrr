-- Phase 7 slice A: two-way ratings (PDF table 13; plan §4.4 item 10; Q20 default).
-- One rating per reviewer per ride. Scores are never edited; an admin may only hide an abusive comment.

CREATE TABLE ratings (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_id        UUID NOT NULL REFERENCES rides (id),
  reviewer_id    UUID NOT NULL REFERENCES users (id),
  reviewee_id    UUID NOT NULL REFERENCES users (id),
  reviewer_role  VARCHAR(10) NOT NULL CHECK (reviewer_role IN ('CUSTOMER', 'DRIVER')),
  score          SMALLINT NOT NULL CHECK (score BETWEEN 1 AND 5),
  comment        VARCHAR(300),
  is_hidden      BOOLEAN NOT NULL DEFAULT false,
  hidden_by      UUID REFERENCES users (id),
  hidden_reason  VARCHAR(200),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ratings_one_per_reviewer_per_ride UNIQUE (ride_id, reviewer_id),
  CONSTRAINT ratings_not_self CHECK (reviewer_id <> reviewee_id),
  CONSTRAINT ratings_hidden_has_reason CHECK (NOT is_hidden OR (hidden_by IS NOT NULL AND hidden_reason IS NOT NULL))
);
CREATE INDEX ratings_reviewee_idx ON ratings (reviewee_id, reviewer_role);
CREATE INDEX ratings_recent_idx ON ratings (created_at DESC);
