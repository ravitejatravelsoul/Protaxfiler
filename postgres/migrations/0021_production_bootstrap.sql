CREATE TABLE production_initialization (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  administrator_id uuid NOT NULL REFERENCES users(id),
  initialized_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE production_initialization ENABLE ROW LEVEL SECURITY;
ALTER TABLE production_initialization FORCE ROW LEVEL SECURITY;
REVOKE ALL ON production_initialization FROM PUBLIC, protaxfiler_app, protaxfiler_worker, protaxfiler_ops, protaxfiler_backup;
GRANT SELECT ON production_initialization TO protaxfiler_backup;
CREATE POLICY migration_data_access ON production_initialization
  FOR ALL TO postgres USING (true) WITH CHECK (true);
CREATE POLICY backup_read_all ON production_initialization
  FOR SELECT TO protaxfiler_backup USING (true);

DELETE FROM content_items
WHERE kind='faq' AND (
  (title='Can I save and return later?'
    AND body='Local demo profiles, filings, questionnaires, messages, support cases and inquiries are saved to the local database.')
  OR (title='Are tax documents uploaded in this demo?'
    AND body='Synthetic PDF, JPEG or PNG files can be uploaded locally and must pass antivirus scanning before release. Production uploads remain disabled.')
  OR (title='Does this calculate my refund?'
    AND body='No. This prototype does not calculate refunds, tax liability, or filing eligibility.')
  OR (title='Is this ready for real tax information?'
    AND body='No. Use fictional data only. Production security and legal reviews are still required.')
);
