DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO protaxfiler_app, protaxfiler_worker, protaxfiler_ops, protaxfiler_backup',
    current_database());
END
$$;

GRANT USAGE ON SCHEMA public TO protaxfiler_app, protaxfiler_worker, protaxfiler_ops, protaxfiler_backup;

-- Backups read a consistent database snapshot without BYPASSRLS or broad predefined roles.
GRANT SELECT ON ALL TABLES IN SCHEMA public TO protaxfiler_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO protaxfiler_backup;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO protaxfiler_backup;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON SEQUENCES TO protaxfiler_backup;

DO $$
DECLARE item record;
BEGIN
  FOR item IN
    SELECT c.relname
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relrowsecurity
  LOOP
    EXECUTE format('CREATE POLICY migration_data_access ON %I FOR ALL TO postgres USING (true) WITH CHECK (true)', item.relname);
    EXECUTE format('CREATE POLICY backup_read_all ON %I FOR SELECT TO protaxfiler_backup USING (true)', item.relname);
  END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE ON backup_schedule, backup_jobs, monitor_state, operational_alerts, operational_checks TO protaxfiler_ops;
GRANT SELECT ON service_heartbeats TO protaxfiler_ops;
CREATE POLICY operations_access ON backup_schedule FOR ALL TO protaxfiler_ops USING (true) WITH CHECK (true);
CREATE POLICY operations_access ON backup_jobs FOR ALL TO protaxfiler_ops USING (true) WITH CHECK (true);
CREATE POLICY operations_access ON monitor_state FOR ALL TO protaxfiler_ops USING (true) WITH CHECK (true);
CREATE POLICY operations_access ON operational_alerts FOR ALL TO protaxfiler_ops USING (true) WITH CHECK (true);
CREATE POLICY operations_access ON operational_checks FOR ALL TO protaxfiler_ops USING (true) WITH CHECK (true);
CREATE POLICY operations_read_heartbeats ON service_heartbeats FOR SELECT TO protaxfiler_ops USING (true);

CREATE FUNCTION app_email_delivery_metrics()
RETURNS TABLE(failed integer, retrying integer)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT count(*) FILTER (WHERE status='failed')::int,
    count(*) FILTER (WHERE status IN ('pending','sending') AND attempts>0 AND last_error IS NOT NULL)::int
  FROM public.email_outbox
$$;

ALTER FUNCTION app_email_delivery_metrics() OWNER TO postgres;
REVOKE ALL ON FUNCTION app_email_delivery_metrics() FROM PUBLIC, protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_email_delivery_metrics() TO protaxfiler_ops;

CREATE FUNCTION app_staff_invitation_email(p_token_hash text)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT email FROM public.staff_invitations
  WHERE token_hash=p_token_hash AND expires_at>extract(epoch FROM clock_timestamp())::bigint AND accepted_at IS NULL
$$;
ALTER FUNCTION app_staff_invitation_email(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_staff_invitation_email(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_staff_invitation_email(text) TO protaxfiler_app;

CREATE FUNCTION app_external_services_healthy(p_stale_seconds integer)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT count(DISTINCT service)=3 FROM public.service_heartbeats
  WHERE service IN ('worker','scheduler','monitor')
    AND beat_at>statement_timestamp()-make_interval(secs => greatest(1,p_stale_seconds))
$$;
ALTER FUNCTION app_external_services_healthy(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_external_services_healthy(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_external_services_healthy(integer) TO protaxfiler_app;

GRANT EXECUTE ON FUNCTION app_claim_email(integer), app_finish_email(uuid,text,text,integer), app_heartbeat(text,text) TO protaxfiler_worker;
GRANT EXECUTE ON FUNCTION app_heartbeat(text,text) TO protaxfiler_ops;
GRANT EXECUTE ON FUNCTION app_notify_admins(text,text,text,text,text) TO protaxfiler_ops;
