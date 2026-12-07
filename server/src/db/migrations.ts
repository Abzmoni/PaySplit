/**
 * Schema migrations, embedded so they ship with the compiled build.
 * Each migration runs once, in order, inside a transaction.
 *
 * Money is always BIGINT minor units (kobo). Currency is explicit on every
 * money-bearing row. Ledger tables are append-only and balanced per entry,
 * both enforced by triggers so no code path can bypass them.
 */
export const migrations: { id: string; sql: string }[] = [
  {
    id: '001_init',
    sql: `
CREATE TABLE users (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email               TEXT NOT NULL,
  first_name          TEXT NOT NULL,
  last_name           TEXT NOT NULL,
  password_hash       TEXT NOT NULL,
  role                TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
  email_verified_at   TIMESTAMPTZ,
  country             TEXT,
  phone               TEXT,
  timezone            TEXT NOT NULL DEFAULT 'Africa/Lagos',
  expected_salary_day INT CHECK (expected_salary_day BETWEEN 1 AND 31),
  expected_salary_amount BIGINT CHECK (expected_salary_amount > 0),
  kyc_status          TEXT NOT NULL DEFAULT 'not_started',
  notification_prefs  JSONB NOT NULL DEFAULT '{"email_salary_received":true,"email_split_summary":true,"email_receipts":true,"email_reminders":true}',
  failed_logins       INT NOT NULL DEFAULT 0,
  locked_until        TIMESTAMPTZ,
  last_login_at       TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email));

CREATE TABLE sessions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash  TEXT NOT NULL UNIQUE,
  user_id     UUID NOT NULL REFERENCES users(id),
  ip          TEXT,
  user_agent  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL,
  revoked_at  TIMESTAMPTZ
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

CREATE TABLE email_tokens (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id),
  purpose     TEXT NOT NULL CHECK (purpose IN ('verify_email','reset_password')),
  token_hash  TEXT NOT NULL UNIQUE,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE kyc_verifications (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            UUID NOT NULL REFERENCES users(id),
  provider           TEXT NOT NULL,
  country            TEXT NOT NULL,
  id_type            TEXT NOT NULL CHECK (id_type IN ('bvn','nin')),
  id_number_enc      TEXT NOT NULL,
  id_last4           TEXT NOT NULL,
  status             TEXT NOT NULL,
  identity_status    TEXT NOT NULL DEFAULT 'pending',
  liveness_status    TEXT NOT NULL DEFAULT 'not_started',
  provider_reference TEXT,
  checks             JSONB NOT NULL DEFAULT '{}',
  failure_reason     TEXT,
  liveness_attempts  INT NOT NULL DEFAULT 0,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_at        TIMESTAMPTZ
);
CREATE INDEX kyc_user_idx ON kyc_verifications (user_id, created_at DESC);

-- ---------------------------------------------------------------- ledger
CREATE TABLE ledger_accounts (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code           TEXT NOT NULL UNIQUE,
  user_id        UUID REFERENCES users(id),
  kind           TEXT NOT NULL CHECK (kind IN ('salary','wallet','system')),
  normal_balance TEXT NOT NULL CHECK (normal_balance IN ('debit','credit')),
  currency       TEXT NOT NULL DEFAULT 'NGN',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE salary_accounts (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               UUID NOT NULL UNIQUE REFERENCES users(id),
  ledger_account_id     UUID NOT NULL REFERENCES ledger_accounts(id),
  provider              TEXT NOT NULL,
  status                TEXT NOT NULL CHECK (status IN ('pending','active','failed')),
  account_number        TEXT,
  account_name          TEXT,
  bank_name             TEXT,
  provider_customer_code TEXT,
  provider_account_id   TEXT,
  failure_reason        TEXT,
  currency              TEXT NOT NULL DEFAULT 'NGN',
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX salary_accounts_number_uq ON salary_accounts (account_number) WHERE account_number IS NOT NULL;

CREATE TABLE wallets (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID NOT NULL REFERENCES users(id),
  ledger_account_id UUID NOT NULL REFERENCES ledger_accounts(id),
  name              TEXT NOT NULL,
  category          TEXT NOT NULL,
  target_amount     BIGINT CHECK (target_amount > 0),
  description       TEXT,
  currency          TEXT NOT NULL DEFAULT 'NGN',
  archived_at       TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX wallets_user_idx ON wallets (user_id);

CREATE TABLE beneficiaries (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                 UUID NOT NULL REFERENCES users(id),
  name                    TEXT NOT NULL,
  category                TEXT NOT NULL,
  bank_code               TEXT NOT NULL,
  bank_name               TEXT NOT NULL,
  account_number_enc      TEXT NOT NULL,
  account_last4           TEXT NOT NULL,
  account_name            TEXT NOT NULL,
  account_name_verified   BOOLEAN NOT NULL DEFAULT false,
  narration               TEXT,
  provider_recipient_code TEXT,
  archived_at             TIMESTAMPTZ,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX beneficiaries_user_idx ON beneficiaries (user_id);

CREATE TABLE split_rules (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES users(id),
  name             TEXT NOT NULL,
  destination_type TEXT NOT NULL CHECK (destination_type IN ('wallet','beneficiary')),
  wallet_id        UUID REFERENCES wallets(id),
  beneficiary_id   UUID REFERENCES beneficiaries(id),
  method           TEXT NOT NULL CHECK (method IN ('fixed','percentage')),
  fixed_amount     BIGINT CHECK (fixed_amount > 0),
  percent_bp       INT CHECK (percent_bp BETWEEN 1 AND 10000),
  priority         INT NOT NULL CHECK (priority BETWEEN 1 AND 10),
  status           TEXT NOT NULL CHECK (status IN ('draft','active','paused')),
  deleted_at       TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((destination_type = 'wallet' AND wallet_id IS NOT NULL AND beneficiary_id IS NULL)
      OR (destination_type = 'beneficiary' AND beneficiary_id IS NOT NULL AND wallet_id IS NULL)),
  CHECK ((method = 'fixed' AND fixed_amount IS NOT NULL AND percent_bp IS NULL)
      OR (method = 'percentage' AND percent_bp IS NOT NULL AND fixed_amount IS NULL))
);
-- One live rule per destination.
CREATE UNIQUE INDEX split_rules_wallet_uq ON split_rules (wallet_id) WHERE deleted_at IS NULL AND wallet_id IS NOT NULL;
CREATE UNIQUE INDEX split_rules_beneficiary_uq ON split_rules (beneficiary_id) WHERE deleted_at IS NULL AND beneficiary_id IS NOT NULL;
CREATE INDEX split_rules_user_idx ON split_rules (user_id);

CREATE TABLE salary_receipts (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            UUID NOT NULL REFERENCES users(id),
  salary_account_id  UUID NOT NULL REFERENCES salary_accounts(id),
  amount             BIGINT NOT NULL CHECK (amount > 0),
  currency           TEXT NOT NULL DEFAULT 'NGN',
  provider           TEXT NOT NULL,
  provider_reference TEXT NOT NULL,
  source             TEXT NOT NULL CHECK (source IN ('virtual_account','admin_test')),
  initiated_by       UUID REFERENCES users(id),
  payer_name         TEXT,
  pay_cycle          TEXT NOT NULL,
  split_status       TEXT NOT NULL DEFAULT 'unsplit' CHECK (split_status IN ('unsplit','split','awaiting_eligibility','not_auto_split')),
  split_note         TEXT,
  received_at        TIMESTAMPTZ NOT NULL,
  confirmed_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_reference)
);
CREATE INDEX salary_receipts_user_idx ON salary_receipts (user_id, received_at DESC);

CREATE TABLE split_executions (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference         TEXT NOT NULL UNIQUE,
  user_id           UUID NOT NULL REFERENCES users(id),
  salary_receipt_id UUID NOT NULL UNIQUE REFERENCES salary_receipts(id),
  trigger           TEXT NOT NULL CHECK (trigger IN ('automatic','manual','admin')),
  pay_cycle         TEXT NOT NULL,
  base_amount       BIGINT NOT NULL,
  available_amount  BIGINT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('pending','successful','partially_completed','failed')),
  initiated_by      UUID REFERENCES users(id),
  currency          TEXT NOT NULL DEFAULT 'NGN',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at      TIMESTAMPTZ
);
-- At most one automatic execution per user per pay cycle.
CREATE UNIQUE INDEX split_exec_auto_cycle_uq ON split_executions (user_id, pay_cycle) WHERE trigger = 'automatic';
CREATE INDEX split_exec_user_idx ON split_executions (user_id, created_at DESC);

CREATE TABLE transactions (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference          TEXT NOT NULL UNIQUE,
  user_id            UUID NOT NULL REFERENCES users(id),
  type               TEXT NOT NULL CHECK (type IN ('salary_credit','wallet_allocation','beneficiary_transfer','wallet_to_salary')),
  status             TEXT NOT NULL CHECK (status IN ('pending','success','failed','retrying','reversed')),
  amount             BIGINT NOT NULL CHECK (amount > 0),
  fee                BIGINT NOT NULL DEFAULT 0,
  currency           TEXT NOT NULL DEFAULT 'NGN',
  description        TEXT NOT NULL,
  source_label       TEXT NOT NULL,
  destination_label  TEXT NOT NULL,
  wallet_id          UUID REFERENCES wallets(id),
  beneficiary_id     UUID REFERENCES beneficiaries(id),
  rule_id            UUID REFERENCES split_rules(id),
  execution_id       UUID REFERENCES split_executions(id),
  salary_receipt_id  UUID REFERENCES salary_receipts(id),
  provider           TEXT,
  provider_reference TEXT,
  provider_status    TEXT,
  failure_reason     TEXT,
  attempts           INT NOT NULL DEFAULT 0,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at       TIMESTAMPTZ
);
CREATE INDEX transactions_user_idx ON transactions (user_id, created_at DESC);
CREATE INDEX transactions_status_idx ON transactions (status) WHERE status IN ('pending','retrying');

CREATE TABLE split_allocations (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  execution_id      UUID NOT NULL REFERENCES split_executions(id),
  seq               INT NOT NULL,
  rule_id           UUID NOT NULL REFERENCES split_rules(id),
  rule_name         TEXT NOT NULL,
  method            TEXT NOT NULL,
  fixed_amount      BIGINT,
  percent_bp        INT,
  priority          INT NOT NULL,
  destination_type  TEXT NOT NULL,
  destination_id    UUID NOT NULL,
  destination_name  TEXT NOT NULL,
  requested_amount  BIGINT NOT NULL,
  allocated_amount  BIGINT NOT NULL DEFAULT 0,
  available_before  BIGINT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('success','pending','failed','skipped')),
  skip_reason       TEXT,
  transaction_id    UUID REFERENCES transactions(id),
  UNIQUE (execution_id, rule_id)
);

CREATE TABLE journal_entries (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id UUID REFERENCES transactions(id),
  kind           TEXT NOT NULL,
  memo           TEXT NOT NULL,
  currency       TEXT NOT NULL DEFAULT 'NGN',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX journal_entries_tx_idx ON journal_entries (transaction_id);

CREATE TABLE journal_lines (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id   UUID NOT NULL REFERENCES journal_entries(id),
  account_id UUID NOT NULL REFERENCES ledger_accounts(id),
  direction  TEXT NOT NULL CHECK (direction IN ('debit','credit')),
  amount     BIGINT NOT NULL CHECK (amount > 0)
);
CREATE INDEX journal_lines_account_idx ON journal_lines (account_id);
CREATE INDEX journal_lines_entry_idx ON journal_lines (entry_id);

-- Every journal entry must balance (checked at commit, after all lines exist).
CREATE FUNCTION check_entry_balanced() RETURNS trigger AS $$
DECLARE d BIGINT; c BIGINT;
BEGIN
  SELECT COALESCE(SUM(amount) FILTER (WHERE direction='debit'),0),
         COALESCE(SUM(amount) FILTER (WHERE direction='credit'),0)
    INTO d, c FROM journal_lines WHERE entry_id = NEW.entry_id;
  IF d <> c OR d = 0 THEN
    RAISE EXCEPTION 'journal entry % is unbalanced: debits % credits %', NEW.entry_id, d, c;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER journal_lines_balanced AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_entry_balanced();

-- The ledger is append-only.
CREATE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$ LANGUAGE plpgsql;
CREATE TRIGGER journal_lines_immutable BEFORE UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER journal_entries_immutable BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------- ops
CREATE TABLE admin_payins (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id           UUID NOT NULL REFERENCES users(id),
  user_id            UUID NOT NULL REFERENCES users(id),
  amount             BIGINT NOT NULL CHECK (amount > 0),
  currency           TEXT NOT NULL DEFAULT 'NGN',
  provider           TEXT NOT NULL,
  provider_reference TEXT NOT NULL UNIQUE,
  checkout_url       TEXT,
  status             TEXT NOT NULL CHECK (status IN ('initiated','confirmed','failed')),
  salary_receipt_id  UUID REFERENCES salary_receipts(id),
  failure_reason     TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE webhook_events (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider     TEXT NOT NULL,
  event_key    TEXT NOT NULL,
  event_type   TEXT NOT NULL,
  payload      JSONB NOT NULL,
  received_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  error        TEXT,
  UNIQUE (provider, event_key)
);

CREATE TABLE jobs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type        TEXT NOT NULL,
  payload     JSONB NOT NULL DEFAULT '{}',
  dedupe_key  TEXT UNIQUE,
  status      TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
  run_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts    INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 8,
  locked_at   TIMESTAMPTZ,
  last_error  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX jobs_due_idx ON jobs (run_at) WHERE status = 'queued';

CREATE TABLE notifications (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id),
  type         TEXT NOT NULL,
  severity     TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','success','warning','error')),
  title        TEXT NOT NULL,
  body         TEXT NOT NULL,
  link         TEXT,
  dedupe_key   TEXT UNIQUE,
  email_status TEXT NOT NULL DEFAULT 'none' CHECK (email_status IN ('none','queued','sent','failed','skipped')),
  read_at      TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);

CREATE TABLE audit_logs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id    UUID REFERENCES users(id),
  actor_role  TEXT,
  action      TEXT NOT NULL,
  target_type TEXT,
  target_id   TEXT,
  metadata    JSONB NOT NULL DEFAULT '{}',
  ip          TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_actor_idx ON audit_logs (actor_id, created_at DESC);
CREATE TRIGGER audit_logs_immutable BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE idempotency_keys (
  user_id       UUID NOT NULL REFERENCES users(id),
  key           TEXT NOT NULL,
  request_hash  TEXT NOT NULL,
  status_code   INT,
  response      JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

CREATE TABLE reconciliation_runs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  checks      JSONB NOT NULL DEFAULT '[]',
  mismatches  INT NOT NULL DEFAULT 0
);

INSERT INTO ledger_accounts (code, kind, normal_balance) VALUES
  ('sys:provider_clearing', 'system', 'debit'),   -- funds held at the payment provider (asset)
  ('sys:transfers_in_flight', 'system', 'credit'); -- payouts submitted, not yet settled (liability)
`,
  },
];
