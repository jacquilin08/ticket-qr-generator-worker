-- Provisional PostgreSQL Migration for Ticket QR Code Generator Worker (ENG-139055)
-- Source: DATABASE_DESIGN.md (v0.1 Draft Baseline)
-- NOTE: Provisional local development schema [ASSUMED pending client confirmation of OQ-007, OQ-011, OQ-014, OQ-017].

BEGIN;

CREATE TYPE ticket_lifecycle_status AS ENUM ('ACTIVE', 'CANCELLED', 'REFUNDED', 'EXPIRED');
CREATE TYPE signing_key_status AS ENUM ('ACTIVE', 'VERIFY_ONLY', 'RETIRED');
CREATE TYPE qr_version_status AS ENUM ('ACTIVE', 'SUPERSEDED', 'INVALIDATED', 'EXPIRED');
CREATE TYPE qr_error_correction_level AS ENUM ('L', 'M', 'Q', 'H');
CREATE TYPE qr_asset_format AS ENUM ('PNG', 'SVG');
CREATE TYPE qr_storage_status AS ENUM ('STORED', 'DELETED', 'EXPIRED');
CREATE TYPE qr_request_type AS ENUM ('GENERATE', 'REGENERATE', 'INVALIDATE');
CREATE TYPE job_status AS ENUM (
  'PENDING',
  'PROCESSING',
  'COMPLETED',
  'SKIPPED',
  'FAILED_RETRYABLE',
  'FAILED_PERMANENT',
  'DLQ'
);
CREATE TYPE attempt_outcome AS ENUM ('SUCCESS', 'SKIPPED', 'FAILED_RETRYABLE', 'FAILED_PERMANENT');
CREATE TYPE audit_actor_type AS ENUM ('SERVICE', 'OPERATOR', 'SYSTEM');
CREATE TYPE audit_action AS ENUM (
  'GENERATE',
  'REGENERATE',
  'SUPERSEDE',
  'INVALIDATE',
  'EXPIRE',
  'ASSET_DELETED',
  'DLQ_REPLAY'
);
CREATE TYPE audit_outcome AS ENUM ('SUCCESS', 'FAILURE', 'SKIPPED');
CREATE TYPE outbox_status AS ENUM ('PENDING', 'PUBLISHED', 'FAILED');

CREATE TABLE tickets (
  id uuid PRIMARY KEY NOT NULL,
  tenant_id varchar(64) NOT NULL,
  event_ref varchar(128),
  external_ticket_id varchar(128) NOT NULL,
  order_ref varchar(128),
  current_version integer NOT NULL DEFAULT 1,
  lifecycle_status ticket_lifecycle_status NOT NULL DEFAULT 'ACTIVE',
  expires_at timestamptz,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT uq_tickets_tenant_external UNIQUE (tenant_id, external_ticket_id)
);

CREATE INDEX idx_tickets_tenant_event ON tickets (tenant_id, event_ref);
CREATE INDEX idx_tickets_order_ref ON tickets (order_ref);
CREATE INDEX idx_tickets_status_expiry ON tickets (lifecycle_status, expires_at);

CREATE TABLE signing_keys (
  id uuid PRIMARY KEY NOT NULL,
  key_id varchar(64) NOT NULL,
  algorithm varchar(32) NOT NULL,
  kms_key_ref varchar(256) NOT NULL,
  status signing_key_status NOT NULL DEFAULT 'ACTIVE',
  valid_from timestamptz NOT NULL,
  valid_until timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT uq_signing_keys_key_id UNIQUE (key_id)
);

CREATE INDEX idx_signing_keys_active_window ON signing_keys (status, valid_from, valid_until);

CREATE TABLE qr_generation_jobs (
  id uuid PRIMARY KEY NOT NULL,
  ticket_id uuid REFERENCES tickets (id),
  idempotency_key varchar(256) NOT NULL,
  event_id varchar(128) NOT NULL,
  correlation_id varchar(128) NOT NULL,
  schema_version varchar(32) NOT NULL,
  request_type qr_request_type NOT NULL,
  requested_version integer,
  status job_status NOT NULL DEFAULT 'PENDING',
  attempt_count integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  next_retry_at timestamptz,
  lease_owner varchar(128),
  lease_expires_at timestamptz,
  last_error_code varchar(64),
  last_error_message text,
  requested_at timestamptz NOT NULL,
  completed_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT uq_jobs_idempotency_key UNIQUE (idempotency_key)
);

CREATE INDEX idx_jobs_ticket_version ON qr_generation_jobs (ticket_id, requested_version);
CREATE INDEX idx_jobs_status_retry ON qr_generation_jobs (status, next_retry_at);
CREATE INDEX idx_jobs_status_lease ON qr_generation_jobs (status, lease_expires_at);
CREATE INDEX idx_jobs_correlation_id ON qr_generation_jobs (correlation_id);
CREATE INDEX idx_jobs_event_id ON qr_generation_jobs (event_id);

CREATE TABLE ticket_qr_versions (
  id uuid PRIMARY KEY NOT NULL,
  ticket_id uuid NOT NULL REFERENCES tickets (id),
  ticket_version integer NOT NULL,
  generated_by_job_id uuid UNIQUE REFERENCES qr_generation_jobs (id),
  signing_key_id uuid REFERENCES signing_keys (id),
  payload_hash_sha256 char(64) NOT NULL,
  payload_byte_length integer NOT NULL,
  human_readable_code varchar(32),
  accessible_label varchar(256) NOT NULL,
  error_correction_level qr_error_correction_level NOT NULL DEFAULT 'M',
  quiet_zone_modules smallint NOT NULL DEFAULT 4 CHECK (quiet_zone_modules >= 4),
  status qr_version_status NOT NULL DEFAULT 'ACTIVE',
  superseded_at timestamptz,
  invalidated_at timestamptz,
  invalidation_reason varchar(128),
  expires_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT uq_qr_versions_ticket_version UNIQUE (ticket_id, ticket_version),
  CONSTRAINT uq_qr_versions_payload_hash UNIQUE (payload_hash_sha256)
);

-- Guarantees at most one ACTIVE QR version per ticket (ASM-008, FR-022)
CREATE UNIQUE INDEX uq_ticket_one_active_qr ON ticket_qr_versions (ticket_id) WHERE status = 'ACTIVE';
CREATE INDEX idx_qr_versions_ticket_status ON ticket_qr_versions (ticket_id, status);
CREATE INDEX idx_qr_versions_fallback_code ON ticket_qr_versions (human_readable_code);
CREATE INDEX idx_qr_versions_status_expiry ON ticket_qr_versions (status, expires_at);

CREATE TABLE qr_assets (
  id uuid PRIMARY KEY NOT NULL,
  qr_version_id uuid NOT NULL REFERENCES ticket_qr_versions (id),
  format qr_asset_format NOT NULL,
  mime_type varchar(64) NOT NULL,
  storage_bucket varchar(128) NOT NULL,
  storage_key varchar(512) NOT NULL,
  width_px integer,
  height_px integer,
  dpi integer,
  file_size_bytes bigint NOT NULL CHECK (file_size_bytes > 0),
  checksum_sha256 char(64) NOT NULL,
  storage_status qr_storage_status NOT NULL DEFAULT 'STORED',
  verified_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL,
  CONSTRAINT uq_qr_assets_version_format UNIQUE (qr_version_id, format),
  CONSTRAINT uq_qr_assets_bucket_key UNIQUE (storage_bucket, storage_key)
);

CREATE INDEX idx_qr_assets_status_created ON qr_assets (storage_status, created_at);

CREATE TABLE job_attempt_logs (
  id uuid PRIMARY KEY NOT NULL,
  job_id uuid NOT NULL REFERENCES qr_generation_jobs (id),
  attempt_number integer NOT NULL,
  worker_id varchar(128) NOT NULL,
  outcome attempt_outcome NOT NULL,
  error_code varchar(64),
  error_detail text,
  is_retryable boolean,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  duration_ms integer,
  CONSTRAINT uq_job_attempts_job_num UNIQUE (job_id, attempt_number)
);

CREATE INDEX idx_job_attempts_job_started ON job_attempt_logs (job_id, started_at);
CREATE INDEX idx_job_attempts_error_started ON job_attempt_logs (error_code, started_at);

CREATE TABLE qr_audit_logs (
  id uuid PRIMARY KEY NOT NULL,
  ticket_id uuid REFERENCES tickets (id),
  qr_version_id uuid REFERENCES ticket_qr_versions (id),
  job_id uuid REFERENCES qr_generation_jobs (id),
  action audit_action NOT NULL,
  outcome audit_outcome NOT NULL,
  actor_type audit_actor_type NOT NULL,
  actor_id varchar(128) NOT NULL,
  previous_status varchar(32),
  new_status varchar(32),
  reason_code varchar(64),
  correlation_id varchar(128) NOT NULL,
  metadata_json jsonb,
  occurred_at timestamptz NOT NULL
);

CREATE INDEX idx_audit_ticket_occurred ON qr_audit_logs (ticket_id, occurred_at);
CREATE INDEX idx_audit_action_occurred ON qr_audit_logs (action, occurred_at);
CREATE INDEX idx_audit_correlation_id ON qr_audit_logs (correlation_id);
CREATE INDEX idx_audit_actor_occurred ON qr_audit_logs (actor_id, occurred_at);

CREATE TABLE outbox_events (
  id uuid PRIMARY KEY NOT NULL,
  ticket_id uuid REFERENCES tickets (id),
  job_id uuid NOT NULL REFERENCES qr_generation_jobs (id),
  event_type varchar(64) NOT NULL,
  correlation_id varchar(128) NOT NULL,
  payload_json jsonb NOT NULL,
  status outbox_status NOT NULL DEFAULT 'PENDING',
  publish_attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  published_at timestamptz,
  last_error_message text,
  created_at timestamptz NOT NULL
);

CREATE INDEX idx_outbox_status_next_attempt ON outbox_events (status, next_attempt_at);
CREATE INDEX idx_outbox_job_id ON outbox_events (job_id);
CREATE INDEX idx_outbox_correlation_id ON outbox_events (correlation_id);

COMMIT;
