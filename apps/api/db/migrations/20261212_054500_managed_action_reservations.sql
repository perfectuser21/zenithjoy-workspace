CREATE TABLE IF NOT EXISTS zenithjoy.managed_action_reservations (
  reservation_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  company_id uuid NOT NULL,
  quota_namespace text NOT NULL CHECK (quota_namespace ~ '^[a-z][a-z0-9_-]{0,63}$'),
  task_id uuid NOT NULL,
  run_id uuid NOT NULL,
  account_hash text NOT NULL CHECK (account_hash ~ '^[a-f0-9]{64}$'),
  approval_sha256 text NOT NULL CHECK (approval_sha256 ~ '^[a-f0-9]{64}$'),
  source_ref_sha256 text NOT NULL CHECK (source_ref_sha256 ~ '^[a-f0-9]{64}$'),
  source_version_sha256 text NOT NULL CHECK (source_version_sha256 ~ '^[a-f0-9]{64}$'),
  subject_sha256 text NOT NULL CHECK (subject_sha256 ~ '^[a-f0-9]{64}$'),
  body_sha256 text NOT NULL CHECK (body_sha256 ~ '^[a-f0-9]{64}$'),
  expires_at_ms bigint NOT NULL CHECK (expires_at_ms > 0),
  quota_day date NOT NULL,
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, company_id, quota_namespace, approval_sha256),
  UNIQUE (tenant_id, company_id, quota_namespace, source_ref_sha256)
);

CREATE INDEX IF NOT EXISTS managed_action_reservations_quota_idx
  ON zenithjoy.managed_action_reservations (tenant_id, company_id, quota_namespace, quota_day, account_hash);
