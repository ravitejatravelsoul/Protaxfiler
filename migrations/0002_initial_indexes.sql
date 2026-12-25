CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS applications_customer_year_idx ON applications(customer_id, tax_year);
CREATE INDEX IF NOT EXISTS documents_application_idx ON documents(application_id, tax_year);
CREATE INDEX IF NOT EXISTS messages_thread_idx ON messages(application_id, created_at);
CREATE INDEX IF NOT EXISTS leads_email_idx ON leads(email);
CREATE INDEX IF NOT EXISTS referrals_owner_idx ON referrals(referrer_id, status);
