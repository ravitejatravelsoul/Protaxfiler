CREATE TABLE IF NOT EXISTS schema_migrations (
  version integer PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('customer','tax_preparer','tax_reviewer','administrator','super_administrator')),
  email_verified_at timestamptz,
  referral_code text UNIQUE,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE applications (
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tax_year integer NOT NULL CHECK (tax_year BETWEEN 2000 AND 2100),
  filing_type text NOT NULL DEFAULT 'Original return',
  filing_scope text NOT NULL DEFAULT 'Federal and state',
  status text NOT NULL DEFAULT 'Draft',
  progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  questionnaire_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  taxpayer_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  submitted_at timestamptz,
  assigned_preparer_id uuid REFERENCES users(id),
  assigned_reviewer_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer_id,tax_year,filing_type),
  UNIQUE (id,tax_year)
);

CREATE TABLE application_household (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL,
  tax_year integer NOT NULL,
  member_type text NOT NULL CHECK (member_type IN ('spouse','dependent')),
  first_name text NOT NULL,
  last_name text NOT NULL,
  relationship text NOT NULL,
  details_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(application_id,tax_year) REFERENCES applications(id,tax_year) ON DELETE CASCADE
);

CREATE TABLE application_events (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  from_status text,
  to_status text,
  details_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE email_verifications (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE email_capture (
  id uuid PRIMARY KEY,
  recipient text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auth_rate_limits (
  key_hash text PRIMARY KEY,
  failures integer NOT NULL CHECK (failures >= 0),
  window_started bigint NOT NULL
);

CREATE TABLE auth_sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE INDEX applications_customer_year_idx ON applications(customer_id,tax_year,created_at DESC);
CREATE INDEX application_events_history_idx ON application_events(application_id,created_at DESC);
CREATE INDEX household_application_idx ON application_household(application_id,member_type);
CREATE INDEX auth_sessions_user_idx ON auth_sessions(user_id,expires_at);

CREATE OR REPLACE FUNCTION app_actor_id() RETURNS uuid
LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('app.user_id',true),'')::uuid $$;

CREATE OR REPLACE FUNCTION app_actor_role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$ SELECT role FROM public.users WHERE id=public.app_actor_id() AND is_active $$;

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY users_self_select ON users FOR SELECT USING (id=app_actor_id());
CREATE POLICY users_self_update ON users FOR UPDATE USING (id=app_actor_id()) WITH CHECK (id=app_actor_id());

ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY profiles_owner ON profiles FOR ALL USING (user_id=app_actor_id()) WITH CHECK (user_id=app_actor_id());

ALTER TABLE applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE applications FORCE ROW LEVEL SECURITY;
CREATE POLICY applications_customer_staff ON applications FOR ALL
  USING (
    customer_id=app_actor_id()
    OR assigned_preparer_id=app_actor_id()
    OR assigned_reviewer_id=app_actor_id()
    OR app_actor_role() IN ('administrator','super_administrator')
  )
  WITH CHECK (
    customer_id=app_actor_id()
    OR app_actor_role() IN ('administrator','super_administrator')
  );

ALTER TABLE application_household ENABLE ROW LEVEL SECURITY;
ALTER TABLE application_household FORCE ROW LEVEL SECURITY;
CREATE POLICY household_application_access ON application_household FOR ALL
  USING (EXISTS (SELECT 1 FROM applications a WHERE a.id=application_id))
  WITH CHECK (EXISTS (SELECT 1 FROM applications a WHERE a.id=application_id));

ALTER TABLE application_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE application_events FORCE ROW LEVEL SECURITY;
CREATE POLICY events_application_access ON application_events FOR SELECT
  USING (EXISTS (SELECT 1 FROM applications a WHERE a.id=application_id));
CREATE POLICY events_actor_insert ON application_events FOR INSERT
  WITH CHECK (actor_id=app_actor_id() AND EXISTS (SELECT 1 FROM applications a WHERE a.id=application_id));

ALTER TABLE auth_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY auth_sessions_owner ON auth_sessions FOR ALL
  USING (user_id=app_actor_id()) WITH CHECK (user_id=app_actor_id());

ALTER TABLE email_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_verifications FORCE ROW LEVEL SECURITY;
ALTER TABLE email_capture ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_capture FORCE ROW LEVEL SECURITY;
ALTER TABLE email_capture ADD CONSTRAINT email_capture_sensitive_access CHECK (length(body)>0);

CREATE OR REPLACE FUNCTION register_customer(
  p_id uuid,p_email text,p_password_hash text,p_name text,p_referral_code text,
  p_token_hash text,p_expires bigint,p_verify_url text,p_profile jsonb
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public.users(id,email,password_hash,name,role,referral_code)
  VALUES(p_id,lower(p_email),p_password_hash,p_name,'customer',p_referral_code);
  INSERT INTO public.profiles(user_id,data_json)
  VALUES(p_id,p_profile);
  INSERT INTO public.email_verifications(user_id,token_hash,expires_at)
  VALUES(p_id,p_token_hash,p_expires);
  INSERT INTO public.email_capture(id,recipient,subject,body)
  VALUES(gen_random_uuid(),lower(p_email),'Verify your Protaxfiler demo account',p_verify_url);
  INSERT INTO public.audit_logs(actor_id,action,target_id,details_json)
  VALUES(p_id,'account.registered',p_id::text,jsonb_build_object('referralAttributed',false));
END
$$;

CREATE OR REPLACE FUNCTION authenticate_user(p_email text)
RETURNS TABLE(id uuid,email text,password_hash text,name text,role text,email_verified_at timestamptz,is_active boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT u.id,u.email,u.password_hash,u.name,u.role,u.email_verified_at,u.is_active
  FROM public.users u WHERE u.email=lower(p_email)
$$;

CREATE OR REPLACE FUNCTION verify_email_token(p_token_hash text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE target_id uuid;
BEGIN
  SELECT user_id INTO target_id FROM public.email_verifications
  WHERE token_hash=p_token_hash AND expires_at>=extract(epoch FROM now())::bigint
  FOR UPDATE;
  IF target_id IS NULL THEN RETURN false; END IF;
  UPDATE public.users SET email_verified_at=now() WHERE id=target_id;
  DELETE FROM public.email_verifications WHERE user_id=target_id;
  INSERT INTO public.audit_logs(actor_id,action,target_id) VALUES(target_id,'account.email_verified',target_id::text);
  RETURN true;
END
$$;

CREATE TABLE audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  target_id text,
  details_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_insert_self ON audit_logs FOR INSERT
  WITH CHECK (actor_id=app_actor_id());

REVOKE ALL ON FUNCTION register_customer(uuid,text,text,text,text,text,bigint,text,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION authenticate_user(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION verify_email_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION register_customer(uuid,text,text,text,text,text,bigint,text,jsonb) TO protaxfiler_app;
GRANT EXECUTE ON FUNCTION authenticate_user(text) TO protaxfiler_app;
GRANT EXECUTE ON FUNCTION verify_email_token(text) TO protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_actor_id() TO protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_actor_role() TO protaxfiler_app;
GRANT USAGE ON SCHEMA public TO protaxfiler_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON users,profiles,applications,application_household,application_events,auth_sessions,audit_logs TO protaxfiler_app;
GRANT USAGE,SELECT ON SEQUENCE audit_logs_id_seq TO protaxfiler_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON auth_rate_limits TO protaxfiler_app;
