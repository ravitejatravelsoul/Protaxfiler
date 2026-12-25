REVOKE ALL ON TABLE users, profiles, applications, application_household,
  application_events, email_verifications, email_capture, auth_rate_limits,
  auth_sessions, audit_logs FROM protaxfiler_app;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM protaxfiler_app;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM protaxfiler_app;

DROP POLICY users_self_update ON users;
CREATE POLICY users_self_update ON users FOR UPDATE
  USING (id=app_actor_id())
  WITH CHECK (id=app_actor_id());

DROP POLICY applications_customer_staff ON applications;
CREATE POLICY applications_customer_staff_select ON applications FOR SELECT
  USING (
    customer_id=app_actor_id()
    OR assigned_preparer_id=app_actor_id()
    OR assigned_reviewer_id=app_actor_id()
    OR app_actor_role() IN ('administrator','super_administrator')
  );

DROP POLICY household_application_access ON application_household;
CREATE POLICY household_application_access ON application_household FOR SELECT
  USING (EXISTS (SELECT 1 FROM applications a WHERE a.id=application_id));

DROP POLICY events_actor_insert ON application_events;
DROP POLICY events_application_access ON application_events;
CREATE POLICY events_application_access ON application_events FOR SELECT
  USING (EXISTS (SELECT 1 FROM applications a WHERE a.id=application_id));

DROP POLICY auth_sessions_owner ON auth_sessions;
CREATE POLICY auth_sessions_owner_select ON auth_sessions FOR SELECT
  USING (user_id=app_actor_id());
CREATE POLICY auth_sessions_owner_insert ON auth_sessions FOR INSERT
  WITH CHECK (user_id=app_actor_id());
CREATE POLICY auth_sessions_owner_revoke ON auth_sessions FOR UPDATE
  USING (user_id=app_actor_id())
  WITH CHECK (user_id=app_actor_id());

GRANT SELECT (id,email,name,role,email_verified_at,is_active) ON users TO protaxfiler_app;
GRANT UPDATE (name) ON users TO protaxfiler_app;
GRANT SELECT (user_id,data_json,updated_at) ON profiles TO protaxfiler_app;
GRANT INSERT (user_id,data_json) ON profiles TO protaxfiler_app;
GRANT UPDATE (data_json,updated_at) ON profiles TO protaxfiler_app;
GRANT SELECT ON applications,application_household,application_events TO protaxfiler_app;
GRANT SELECT (token_hash,user_id,expires_at,created_at,revoked_at),
  INSERT (token_hash,user_id,expires_at), UPDATE (revoked_at)
  ON auth_sessions TO protaxfiler_app;
GRANT EXECUTE ON FUNCTION register_customer(uuid,text,text,text,text,text,bigint,text,jsonb) TO protaxfiler_app;
GRANT EXECUTE ON FUNCTION authenticate_user(text) TO protaxfiler_app;
GRANT EXECUTE ON FUNCTION verify_email_token(text) TO protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_actor_id() TO protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_actor_role() TO protaxfiler_app;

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
  INSERT INTO public.audit_logs(actor_id,action,target_id,details_json)
  VALUES(actor,p_action,p_target,COALESCE(p_details,'{}'::jsonb));
END
$$;

CREATE OR REPLACE FUNCTION app_record_auth_failure(p_key_hash text, p_now bigint)
RETURNS TABLE(failures integer, window_started bigint)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  INSERT INTO public.auth_rate_limits AS current_limit(key_hash,failures,window_started)
  VALUES(p_key_hash,1,p_now)
  ON CONFLICT(key_hash) DO UPDATE SET
    failures=CASE WHEN EXCLUDED.window_started-current_limit.window_started<900
      THEN current_limit.failures+1 ELSE 1 END,
    window_started=CASE WHEN EXCLUDED.window_started-current_limit.window_started<900
      THEN current_limit.window_started ELSE EXCLUDED.window_started END
  RETURNING current_limit.failures,current_limit.window_started;
END
$$;

CREATE OR REPLACE FUNCTION app_get_auth_failures(p_key_hash text)
RETURNS TABLE(failures integer, window_started bigint)
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$ SELECT current_limit.failures,current_limit.window_started
  FROM public.auth_rate_limits current_limit WHERE current_limit.key_hash=p_key_hash $$;

CREATE OR REPLACE FUNCTION app_clear_auth_failure(p_key_hash text)
RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$ DELETE FROM public.auth_rate_limits WHERE key_hash=p_key_hash $$;

CREATE OR REPLACE FUNCTION app_create_customer_application(
  p_id uuid, p_tax_year integer, p_filing_type text, p_filing_scope text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
BEGIN
  IF actor IS NULL OR public.app_actor_role() <> 'customer' THEN
    RAISE EXCEPTION 'customer actor required' USING ERRCODE='42501';
  END IF;
  IF p_tax_year NOT BETWEEN 2000 AND 2100
    OR p_filing_type NOT IN ('Original return','Amended return','Prior-year return')
    OR p_filing_scope NOT IN ('Federal','State','Federal and state') THEN
    RAISE EXCEPTION 'invalid application details' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.applications(id,customer_id,tax_year,filing_type,filing_scope,taxpayer_json)
  SELECT p_id,actor,p_tax_year,p_filing_type,p_filing_scope,COALESCE(data_json,'{}'::jsonb)
  FROM public.profiles WHERE user_id=actor;
  IF NOT FOUND THEN
    INSERT INTO public.applications(id,customer_id,tax_year,filing_type,filing_scope)
    VALUES(p_id,actor,p_tax_year,p_filing_type,p_filing_scope);
  END IF;
  INSERT INTO public.application_events(id,application_id,actor_id,event_type,to_status)
  VALUES(gen_random_uuid(),p_id,actor,'filing.created','Draft');
  PERFORM public.app_write_audit('filing.created',p_id::text,jsonb_build_object('taxYear',p_tax_year));
  RETURN p_id;
END
$$;

CREATE OR REPLACE FUNCTION app_save_customer_questionnaire(
  p_application_id uuid, p_answers jsonb, p_household jsonb
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  actor uuid := public.app_actor_id();
  filing public.applications%ROWTYPE;
  spouse jsonb;
  dependent jsonb;
  next_status text;
BEGIN
  IF actor IS NULL OR public.app_actor_role() <> 'customer' THEN
    RAISE EXCEPTION 'customer actor required' USING ERRCODE='42501';
  END IF;
  IF p_answers IS NULL OR jsonb_typeof(p_answers) <> 'object'
    OR octet_length(p_answers::text) > 20000
    OR p_household IS NULL OR jsonb_typeof(p_household) <> 'object' THEN
    RAISE EXCEPTION 'invalid questionnaire payload' USING ERRCODE='22023';
  END IF;
  SELECT * INTO filing FROM public.applications
  WHERE id=p_application_id AND customer_id=actor FOR UPDATE;
  IF NOT FOUND OR filing.status NOT IN ('Draft','In Progress','Awaiting Customer Documents') THEN
    RETURN false;
  END IF;
  next_status := CASE WHEN filing.status='Draft' THEN 'In Progress' ELSE filing.status END;
  UPDATE public.applications SET questionnaire_json=p_answers,status=next_status,
    progress=GREATEST(progress,40),updated_at=now()
  WHERE id=p_application_id AND customer_id=actor;
  DELETE FROM public.application_household WHERE application_id=p_application_id;
  spouse := p_household->'spouse';
  IF jsonb_typeof(spouse)='object'
    AND (COALESCE(spouse->>'firstName','')<>'' OR COALESCE(spouse->>'lastName','')<>'') THEN
    IF COALESCE(spouse->>'firstName','')='' OR COALESCE(spouse->>'lastName','')='' THEN
      RAISE EXCEPTION 'both spouse names are required' USING ERRCODE='22023';
    END IF;
    INSERT INTO public.application_household
      (id,application_id,tax_year,member_type,first_name,last_name,relationship)
    VALUES(gen_random_uuid(),p_application_id,filing.tax_year,'spouse',
      spouse->>'firstName',spouse->>'lastName','spouse');
  END IF;
  IF jsonb_typeof(COALESCE(p_household->'dependents','[]'::jsonb)) <> 'array'
    OR jsonb_array_length(COALESCE(p_household->'dependents','[]'::jsonb)) > 20 THEN
    RAISE EXCEPTION 'invalid dependent list' USING ERRCODE='22023';
  END IF;
  FOR dependent IN SELECT value FROM jsonb_array_elements(COALESCE(p_household->'dependents','[]'::jsonb))
  LOOP
    IF COALESCE(dependent->>'firstName','')='' OR COALESCE(dependent->>'lastName','')=''
      OR dependent->>'relationship' NOT IN ('child','parent','other') THEN
      RAISE EXCEPTION 'invalid dependent details' USING ERRCODE='22023';
    END IF;
    INSERT INTO public.application_household
      (id,application_id,tax_year,member_type,first_name,last_name,relationship,details_json)
    VALUES(gen_random_uuid(),p_application_id,filing.tax_year,'dependent',
      dependent->>'firstName',dependent->>'lastName',dependent->>'relationship',
      jsonb_build_object('notes',COALESCE(dependent->>'details','')));
  END LOOP;
  INSERT INTO public.application_events(id,application_id,actor_id,event_type,from_status,to_status)
  VALUES(gen_random_uuid(),p_application_id,actor,'questionnaire.saved',filing.status,next_status);
  IF filing.status<>next_status THEN
    INSERT INTO public.application_events(id,application_id,actor_id,event_type,from_status,to_status)
    VALUES(gen_random_uuid(),p_application_id,actor,'filing.status_changed',filing.status,next_status);
  END IF;
  PERFORM public.app_write_audit('questionnaire.saved',p_application_id::text,'{}'::jsonb);
  RETURN true;
END
$$;

REVOKE ALL ON FUNCTION app_write_audit(text,text,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_record_auth_failure(text,bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_get_auth_failures(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_clear_auth_failure(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_create_customer_application(uuid,integer,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_save_customer_questionnaire(uuid,jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_record_auth_failure(text,bigint) TO protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_get_auth_failures(text) TO protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_clear_auth_failure(text) TO protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_create_customer_application(uuid,integer,text,text) TO protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_save_customer_questionnaire(uuid,jsonb,jsonb) TO protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_write_audit(text,text,jsonb) TO protaxfiler_app;

ALTER FUNCTION register_customer(uuid,text,text,text,text,text,bigint,text,jsonb) OWNER TO postgres;
ALTER FUNCTION authenticate_user(text) OWNER TO postgres;
ALTER FUNCTION verify_email_token(text) OWNER TO postgres;
ALTER FUNCTION app_actor_role() OWNER TO postgres;
ALTER FUNCTION app_write_audit(text,text,jsonb) OWNER TO postgres;
ALTER FUNCTION app_record_auth_failure(text,bigint) OWNER TO postgres;
ALTER FUNCTION app_get_auth_failures(text) OWNER TO postgres;
ALTER FUNCTION app_clear_auth_failure(text) OWNER TO postgres;
ALTER FUNCTION app_create_customer_application(uuid,integer,text,text) OWNER TO postgres;
ALTER FUNCTION app_save_customer_questionnaire(uuid,jsonb,jsonb) OWNER TO postgres;

REVOKE ALL ON FUNCTION register_customer(uuid,text,text,text,text,text,bigint,text,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION authenticate_user(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION verify_email_token(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_actor_role() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_actor_id() FROM PUBLIC;
