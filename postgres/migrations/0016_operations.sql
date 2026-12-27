-- Operational evidence (backup verification, restore tests, reconciliation) and legal holds.
--
-- Only the local maintenance commands, using the administrator connection, write these.
-- The runtime role can read a summary through the functions below and nothing else.

CREATE TABLE operational_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('backup_verification','restore_test','document_reconciliation')),
  status text NOT NULL CHECK (status IN ('passed','failed')),
  subject text NOT NULL DEFAULT '',
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX operational_checks_latest_idx ON operational_checks(kind,checked_at DESC);

CREATE TABLE legal_holds (
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES users(id),
  application_id uuid REFERENCES applications(id),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  placed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  released_at timestamptz
);

ALTER TABLE operational_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE operational_checks FORCE ROW LEVEL SECURITY;
ALTER TABLE legal_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_holds FORCE ROW LEVEL SECURITY;
REVOKE ALL ON operational_checks,legal_holds FROM PUBLIC, protaxfiler_app;

-- The latest result of each kind, for administrators.
CREATE FUNCTION app_operational_checks()
RETURNS TABLE(kind text,status text,subject text,summary jsonb,checked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT DISTINCT ON (c.kind) c.kind,c.status,c.subject,c.summary,c.checked_at
  FROM public.operational_checks c
  WHERE public.app_actor_role() IN ('administrator','super_administrator')
  ORDER BY c.kind,c.checked_at DESC
$$;

-- Yes or no only, so readiness can be answered without signing in.
CREATE FUNCTION app_readiness_summary()
RETURNS TABLE(backup_verified_within_day boolean,reconciliation_clean boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    COALESCE((SELECT c.status='passed' AND c.checked_at>clock_timestamp()-interval '24 hours'
      FROM public.operational_checks c WHERE c.kind='backup_verification' ORDER BY c.checked_at DESC LIMIT 1),false),
    COALESCE((SELECT c.status='passed' FROM public.operational_checks c
      WHERE c.kind='document_reconciliation' ORDER BY c.checked_at DESC LIMIT 1),false)
$$;

DO $$
DECLARE fn regprocedure;
BEGIN
  FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname IN ('app_operational_checks','app_readiness_summary')
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres',fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, protaxfiler_app',fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO protaxfiler_app',fn);
  END LOOP;
END
$$;
