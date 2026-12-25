CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS password_resets (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS mfa_credentials (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret_ciphertext TEXT NOT NULL,
  enabled_at TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE applications ADD COLUMN taxpayer_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE applications ADD COLUMN submitted_at TEXT;
ALTER TABLE applications ADD COLUMN assigned_reviewer_id TEXT REFERENCES users(id);
ALTER TABLE documents ADD COLUMN version_number INTEGER NOT NULL DEFAULT 1;
ALTER TABLE documents ADD COLUMN replaces_document_id TEXT REFERENCES documents(id);
ALTER TABLE documents ADD COLUMN uploaded_by TEXT REFERENCES users(id);
ALTER TABLE documents ADD COLUMN scan_engine TEXT;
ALTER TABLE documents ADD COLUMN scanned_at TEXT;
ALTER TABLE documents ADD COLUMN reviewed_by TEXT REFERENCES users(id);
ALTER TABLE documents ADD COLUMN reviewed_at TEXT;
ALTER TABLE documents ADD COLUMN deleted_at TEXT;

CREATE TABLE IF NOT EXISTS application_household (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  member_type TEXT NOT NULL CHECK(member_type IN ('spouse','dependent')),
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  relationship TEXT NOT NULL,
  tax_year INTEGER NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS application_events (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  actor_id TEXT REFERENCES users(id),
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS document_requests (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  requested_by TEXT NOT NULL REFERENCES users(id),
  category TEXT NOT NULL,
  instructions TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','fulfilled','cancelled')),
  fulfilled_by_document_id TEXT REFERENCES documents(id),
  fulfilled_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE documents ADD COLUMN request_id TEXT REFERENCES document_requests(id);

CREATE TABLE IF NOT EXISTS preparation_tasks (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  assigned_to TEXT REFERENCES users(id),
  title TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','completed','blocked')),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS referral_redemptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  ledger_entry_id TEXT NOT NULL UNIQUE REFERENCES referral_ledger(id),
  amount REAL NOT NULL CHECK(amount > 0),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS auth_sessions_user_idx ON auth_sessions(user_id, expires_at);
CREATE INDEX IF NOT EXISTS applications_owner_year_idx ON applications(customer_id, tax_year, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS applications_customer_year_type_idx ON applications(customer_id, tax_year, filing_type);
CREATE INDEX IF NOT EXISTS application_events_history_idx ON application_events(application_id, created_at);
CREATE INDEX IF NOT EXISTS household_application_idx ON application_household(application_id, member_type);
CREATE INDEX IF NOT EXISTS documents_owner_app_idx ON documents(customer_id, application_id, tax_year, status);
CREATE INDEX IF NOT EXISTS document_requests_app_idx ON document_requests(application_id, status);
CREATE INDEX IF NOT EXISTS preparation_tasks_owner_idx ON preparation_tasks(assigned_to, status);
CREATE INDEX IF NOT EXISTS referral_ledger_user_idx ON referral_ledger(user_id, created_at);

CREATE TRIGGER IF NOT EXISTS documents_tenant_insert
BEFORE INSERT ON documents
WHEN NOT EXISTS (
  SELECT 1 FROM applications
  WHERE id=NEW.application_id AND customer_id=NEW.customer_id AND tax_year=NEW.tax_year
)
BEGIN
  SELECT RAISE(ABORT, 'document application/customer/tax-year mismatch');
END;

CREATE TRIGGER IF NOT EXISTS documents_tenant_update
BEFORE UPDATE OF application_id,customer_id,tax_year ON documents
WHEN NOT EXISTS (
  SELECT 1 FROM applications
  WHERE id=NEW.application_id AND customer_id=NEW.customer_id AND tax_year=NEW.tax_year
)
BEGIN
  SELECT RAISE(ABORT, 'document application/customer/tax-year mismatch');
END;

CREATE TRIGGER IF NOT EXISTS household_tax_year_insert
BEFORE INSERT ON application_household
WHEN NOT EXISTS (
  SELECT 1 FROM applications WHERE id=NEW.application_id AND tax_year=NEW.tax_year
)
BEGIN
  SELECT RAISE(ABORT, 'household tax-year mismatch');
END;

CREATE TRIGGER IF NOT EXISTS invoice_tenant_insert
BEFORE INSERT ON invoices
WHEN NEW.application_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM applications WHERE id=NEW.application_id AND customer_id=NEW.customer_id
)
BEGIN
  SELECT RAISE(ABORT, 'invoice application/customer mismatch');
END;

CREATE TRIGGER IF NOT EXISTS referral_redemption_owner_insert
BEFORE INSERT ON referral_redemptions
WHEN NOT EXISTS (
  SELECT 1 FROM referral_ledger
  WHERE id=NEW.ledger_entry_id AND user_id=NEW.user_id AND entry_type='credit' AND amount=NEW.amount
)
BEGIN
  SELECT RAISE(ABORT, 'referral redemption does not match credit owner and amount');
END;
