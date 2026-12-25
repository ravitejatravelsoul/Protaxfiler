DROP POLICY auth_sessions_owner_revoke ON auth_sessions;
CREATE POLICY auth_sessions_owner_revoke ON auth_sessions FOR UPDATE
  USING (user_id=app_actor_id())
  WITH CHECK (user_id=app_actor_id() AND revoked_at IS NOT NULL);

CREATE OR REPLACE FUNCTION app_write_audit(
  p_action text, p_target text, p_details jsonb DEFAULT '{}'::jsonb
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
BEGIN
  IF actor IS NULL OR NOT EXISTS (SELECT 1 FROM public.users WHERE id=actor AND is_active) THEN
    RAISE EXCEPTION 'authenticated actor context required' USING ERRCODE='42501';
  END IF;
  IF p_action NOT IN ('login.success','profile.updated','filing.created','questionnaire.saved') THEN
    RAISE EXCEPTION 'audit action is not permitted' USING ERRCODE='42501';
  END IF;
  IF p_action IN ('login.success','profile.updated') AND p_target IS DISTINCT FROM actor::text THEN
    RAISE EXCEPTION 'audit target does not match actor' USING ERRCODE='42501';
  END IF;
  IF p_action IN ('filing.created','questionnaire.saved') AND NOT EXISTS (
    SELECT 1 FROM public.applications WHERE id::text=p_target AND customer_id=actor
  ) THEN
    RAISE EXCEPTION 'audit target is not owned by actor' USING ERRCODE='42501';
  END IF;
  INSERT INTO public.audit_logs(actor_id,action,target_id,details_json)
  VALUES(actor,p_action,p_target,COALESCE(p_details,'{}'::jsonb));
END
$$;
ALTER FUNCTION app_write_audit(text,text,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_write_audit(text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_write_audit(text,text,jsonb) TO protaxfiler_app;
