CREATE OR REPLACE FUNCTION app_can_read_external_filing(p_application uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE(public.app_filing_relation(p_application) IN ('preparer','reviewer','admin'),false)
$$;

ALTER FUNCTION app_can_read_external_filing(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_can_read_external_filing(uuid) FROM PUBLIC, protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_can_read_external_filing(uuid) TO protaxfiler_app;

DROP POLICY external_filing_milestones_select ON external_filing_milestones;
CREATE POLICY external_filing_milestones_select ON external_filing_milestones FOR SELECT
  USING (public.app_can_read_external_filing(application_id));
