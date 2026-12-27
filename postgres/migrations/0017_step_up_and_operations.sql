-- A fresh authenticator code before hidden values, and records for scheduled backups and alerts.

-- One short-lived grant per session. The application verifies the code; the database accepts
-- each time step once, so the code that signed someone in cannot be used again here.
CREATE TABLE mfa_step_up_grants (
  session_hash text PRIMARY KEY REFERENCES auth_sessions(token_hash) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL
);
ALTER TABLE mfa_step_up_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfa_step_up_grants FORCE ROW LEVEL SECURITY;
REVOKE ALL ON mfa_step_up_grants FROM PUBLIC, protaxfiler_app;

CREATE FUNCTION app_grant_step_up(p_totp_step bigint, p_session_hash text)
RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
DECLARE until_time timestamptz := clock_timestamp()+interval '5 minutes';
BEGIN
  IF actor IS NULL OR NOT public.app_has_session(actor,p_session_hash,false) THEN
    RAISE EXCEPTION 'active session required' USING ERRCODE='42501';
  END IF;
  IF public.app_actor_role() NOT IN ('tax_preparer','tax_reviewer') THEN
    RAISE EXCEPTION 'Only the assigned preparer or reviewer can show hidden values.' USING ERRCODE='PT403';
  END IF;
  IF NOT public.app_claim_totp_step(actor,p_totp_step) THEN RETURN NULL; END IF;
  INSERT INTO public.mfa_step_up_grants(session_hash,user_id,expires_at) VALUES(p_session_hash,actor,until_time)
  ON CONFLICT(session_hash) DO UPDATE SET granted_at=clock_timestamp(),expires_at=EXCLUDED.expires_at;
  INSERT INTO public.audit_logs(actor_id,action,target_id) VALUES(actor,'security.step_up_granted',actor::text);
  RETURN until_time;
END
$$;

-- As in 0015, and additionally requires an unexpired grant for this very session.
CREATE OR REPLACE FUNCTION app_reveal_filing_field(p_application_id uuid, p_field text, p_revision integer, p_session_hash text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
DECLARE relation text;
DECLARE latest public.filing_information%ROWTYPE;
BEGIN
  IF actor IS NULL OR NOT public.app_has_session(actor,p_session_hash,false) THEN
    RAISE EXCEPTION 'active session required' USING ERRCODE='42501';
  END IF;
  relation := public.app_filing_relation(p_application_id);
  IF relation IS NULL THEN
    RAISE EXCEPTION 'Filing not found or not assigned to you.' USING ERRCODE='PT404';
  END IF;
  IF relation NOT IN ('preparer','reviewer') THEN
    RAISE EXCEPTION 'Only the assigned preparer or reviewer can show hidden values.' USING ERRCODE='PT403';
  END IF;
  IF p_field IS NULL OR p_field NOT IN ('phone','address') THEN
    RAISE EXCEPTION 'That value cannot be shown.' USING ERRCODE='PT400';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.mfa_step_up_grants g WHERE g.session_hash=p_session_hash
      AND g.user_id=actor AND g.expires_at>clock_timestamp()) THEN
    RAISE EXCEPTION 'Enter your authenticator code to show hidden values.' USING ERRCODE='PT428';
  END IF;
  SELECT * INTO latest FROM public.filing_information f WHERE f.application_id=p_application_id
    ORDER BY f.revision DESC LIMIT 1;
  IF latest.id IS NULL OR latest.revision IS DISTINCT FROM p_revision THEN
    RAISE EXCEPTION 'This information changed. Reload the case.' USING ERRCODE='PT409';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('reveal:'||actor::text,0));
  IF (SELECT count(*) FROM public.audit_logs l WHERE l.actor_id=actor AND l.action='filing_information.field_revealed'
      AND l.created_at>clock_timestamp()-interval '10 minutes')>=30 THEN
    RAISE EXCEPTION 'Too many hidden values were shown recently. Wait a few minutes.' USING ERRCODE='PT429';
  END IF;
  INSERT INTO public.audit_logs(actor_id,action,target_id,details_json)
  VALUES(actor,'filing_information.field_revealed',p_application_id::text,
    jsonb_build_object('field',p_field,'revision',latest.revision));
  RETURN latest.data->>p_field;
END
$$;

-- Written only by the local scheduler and monitor, with the administrator connection.
CREATE TABLE backup_schedule (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  interval_minutes numeric NOT NULL CHECK (interval_minutes>0),
  grace_minutes numeric NOT NULL CHECK (grace_minutes>=0),
  secondary_configured boolean NOT NULL DEFAULT false,
  configured_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE backup_jobs (
  id uuid PRIMARY KEY,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  status text NOT NULL CHECK (status IN ('running','succeeded','failed','abandoned')),
  attempts integer NOT NULL DEFAULT 0,
  backup_id text,
  bytes bigint,
  seconds numeric,
  secondary_status text CHECK (secondary_status IN ('verified','failed','not_configured')),
  failure text CHECK (failure IS NULL OR length(failure)<=300)
);
CREATE INDEX backup_jobs_recent_idx ON backup_jobs(started_at DESC);
CREATE TABLE monitor_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  last_run_at timestamptz NOT NULL
);
CREATE TABLE operational_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_key text NOT NULL,
  title text NOT NULL,
  detail text NOT NULL DEFAULT '' CHECK (length(detail)<=500),
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  occurrences integer NOT NULL DEFAULT 1,
  resolved_at timestamptz
);
-- One open alert per condition, however often it is observed.
CREATE UNIQUE INDEX operational_alerts_open_idx ON operational_alerts(alert_key) WHERE resolved_at IS NULL;

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['backup_schedule','backup_jobs','monitor_state','operational_alerts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',name);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, protaxfiler_app',name);
  END LOOP;
END
$$;

-- What administrators see; everyone else gets nothing.
CREATE FUNCTION app_backup_status()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT CASE WHEN public.app_actor_role() IN ('administrator','super_administrator') THEN jsonb_build_object(
    'schedule',(SELECT jsonb_build_object('intervalMinutes',s.interval_minutes,'graceMinutes',s.grace_minutes,
      'secondaryConfigured',s.secondary_configured,'configuredAt',s.configured_at) FROM public.backup_schedule s),
    'lastSuccessAt',(SELECT max(j.started_at) FROM public.backup_jobs j WHERE j.status='succeeded'),
    'monitorLastRunAt',(SELECT m.last_run_at FROM public.monitor_state m),
    'jobs',(SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r."startedAt" DESC),'[]'::jsonb) FROM (
      SELECT j.id,j.started_at AS "startedAt",j.status,j.attempts,j.bytes,j.seconds,j.secondary_status AS secondary,j.failure
      FROM public.backup_jobs j ORDER BY j.started_at DESC LIMIT 10) r))
  END
$$;

CREATE FUNCTION app_operational_alerts()
RETURNS TABLE(id uuid,alert_key text,title text,detail text,opened_at timestamptz,last_seen_at timestamptz,
  occurrences integer,resolved_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT a.id,a.alert_key,a.title,a.detail,a.opened_at,a.last_seen_at,a.occurrences,a.resolved_at
  FROM public.operational_alerts a
  WHERE public.app_actor_role() IN ('administrator','super_administrator')
  ORDER BY (a.resolved_at IS NOT NULL),a.opened_at DESC LIMIT 50
$$;

DO $$
DECLARE fn regprocedure;
BEGIN
  FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname IN ('app_grant_step_up','app_backup_status','app_operational_alerts')
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres',fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, protaxfiler_app',fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO protaxfiler_app',fn);
  END LOOP;
END
$$;
