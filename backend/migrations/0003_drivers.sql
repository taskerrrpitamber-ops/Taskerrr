-- Phase 2: driver onboarding and verification.
-- PDF tables 03 drivers, 04 vehicle_types, 05 vehicles, 06 driver_documents; plan §4.3 tables 19 service_areas, 26 audit_logs.
-- Status / enum values mirror packages/shared-types (AI rule R-25).

-- Append-only guard (AI rule R-26): the database itself refuses UPDATE and DELETE.
CREATE FUNCTION forbid_row_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TABLE audit_logs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id     UUID REFERENCES users (id),          -- NULL for system jobs
  action       VARCHAR(60) NOT NULL,
  entity_type  VARCHAR(40) NOT NULL,
  entity_id    UUID,
  before       JSONB,
  after        JSONB,
  reason       VARCHAR(500),
  request_id   VARCHAR(64),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id, created_at DESC);
CREATE INDEX audit_logs_actor_idx ON audit_logs (actor_id, created_at DESC);
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_row_change();

-- City zones for geofencing and per-zone pricing. Admins draw them in Phase 8.
CREATE TABLE service_areas (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        VARCHAR(80) NOT NULL UNIQUE,
  city        VARCHAR(60) NOT NULL,
  boundary    GEOGRAPHY(MultiPolygon, 4326) NOT NULL,
  is_active   BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX service_areas_boundary_gix ON service_areas USING GIST (boundary);

CREATE TABLE vehicle_types (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        VARCHAR(20) NOT NULL UNIQUE,
  name        VARCHAR(40) NOT NULL UNIQUE,
  capacity    INTEGER NOT NULL CHECK (capacity > 0),
  icon_url    TEXT,
  is_active   BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Owner decision D-020: Bike, Auto, Mini cab at launch; Sedan and SUV switched on later from admin.
INSERT INTO vehicle_types (code, name, capacity, is_active) VALUES
  ('BIKE', 'Bike', 1, true),
  ('AUTO', 'Auto', 3, true),
  ('MINI_CAB', 'Mini cab', 4, true),
  ('SEDAN', 'Sedan', 4, false),
  ('SUV', 'SUV', 6, false);

CREATE TABLE drivers (
  id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                     UUID NOT NULL UNIQUE REFERENCES users (id),
  licence_number              VARCHAR(20) NOT NULL UNIQUE,
  verification_status         VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                                CHECK (verification_status IN ('PENDING', 'APPROVED', 'REJECTED')),
  rejection_reason            VARCHAR(500),
  availability_status         VARCHAR(20) NOT NULL DEFAULT 'OFFLINE'
                                CHECK (availability_status IN ('OFFLINE', 'AVAILABLE', 'BUSY')),
  active_vehicle_id           UUID,                 -- FK added below, after vehicles exists
  average_rating              DECIMAL(3, 2),
  rating_count                INTEGER NOT NULL DEFAULT 0,
  total_rides                 INTEGER NOT NULL DEFAULT 0,
  is_helper_enabled           BOOLEAN NOT NULL DEFAULT false,
  helper_verification_status  VARCHAR(20)
                                CHECK (helper_verification_status IN ('PENDING', 'APPROVED', 'REJECTED')),
  verified_by                 UUID REFERENCES users (id),
  verified_at                 TIMESTAMPTZ,
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT drivers_rejection_has_reason CHECK (verification_status <> 'REJECTED' OR rejection_reason IS NOT NULL)
);
CREATE INDEX drivers_verification_queue_idx ON drivers (verification_status, created_at);

CREATE TABLE vehicles (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id            UUID NOT NULL REFERENCES drivers (id),
  vehicle_type_id      UUID NOT NULL REFERENCES vehicle_types (id),
  registration_number  VARCHAR(15) NOT NULL UNIQUE,
  brand                VARCHAR(40) NOT NULL,
  model                VARCHAR(40) NOT NULL,
  color                VARCHAR(30) NOT NULL,
  manufacturing_year   SMALLINT NOT NULL CHECK (manufacturing_year BETWEEN 1990 AND 2100),
  verification_status  VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                         CHECK (verification_status IN ('PENDING', 'APPROVED', 'REJECTED')),
  rejection_reason     VARCHAR(500),
  is_active            BOOLEAN NOT NULL DEFAULT true,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT vehicles_rejection_has_reason CHECK (verification_status <> 'REJECTED' OR rejection_reason IS NOT NULL)
);
CREATE INDEX vehicles_driver_idx ON vehicles (driver_id);

ALTER TABLE drivers ADD CONSTRAINT drivers_active_vehicle_fk FOREIGN KEY (active_vehicle_id) REFERENCES vehicles (id);

-- Files live in private storage; only the key is stored here (AI rule R-44).
CREATE TABLE driver_documents (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id            UUID NOT NULL REFERENCES drivers (id),
  vehicle_id           UUID REFERENCES vehicles (id),
  document_type        VARCHAR(30) NOT NULL CHECK (document_type IN
                         ('DRIVING_LICENCE', 'PROFILE_PHOTO', 'VEHICLE_RC', 'VEHICLE_INSURANCE', 'POLICE_VERIFICATION')),
  storage_key          TEXT NOT NULL UNIQUE,
  content_type         VARCHAR(50) NOT NULL,
  size_bytes           INTEGER NOT NULL CHECK (size_bytes > 0),
  uploaded_at          TIMESTAMPTZ,                  -- NULL until the client finished the upload
  expiry_date          DATE,
  verification_status  VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                         CHECK (verification_status IN ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED')),
  rejection_reason     VARCHAR(500),
  verified_by          UUID REFERENCES users (id),
  verified_at          TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT driver_documents_vehicle_docs_need_vehicle CHECK (
    (document_type IN ('VEHICLE_RC', 'VEHICLE_INSURANCE')) = (vehicle_id IS NOT NULL)),
  CONSTRAINT driver_documents_rejection_has_reason CHECK (verification_status <> 'REJECTED' OR rejection_reason IS NOT NULL)
);
CREATE INDEX driver_documents_driver_idx ON driver_documents (driver_id, document_type, created_at DESC);
CREATE INDEX driver_documents_expiry_idx ON driver_documents (expiry_date) WHERE verification_status = 'APPROVED';
