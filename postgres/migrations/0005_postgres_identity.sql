-- Phase 5A.3: PostgreSQL identity, MFA, recovery, staff administration and assignment.
--
-- Every new table is RLS-forced with no policy and no grant: the restricted runtime
-- role reaches it only through the SECURITY DEFINER functions below.

ALTER TABLE auth_sessions
  ADD COLUMN mfa_enrollment_only boolean NOT NULL DEFAULT false;

CREATE TABLE mfa_credentials (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret_ciphertext text NOT NULL,
  enabled_at timestamptz,
  last_used_step bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mfa_recovery_codes (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz
);

CREATE TABLE password_resets (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE staff_invitations (
  id uuid PRIMARY KEY,
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('tax_preparer','tax_reviewer','administrator','super_administrator')),
  token_hash text NOT NULL UNIQUE,
  expires_at bigint NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz
);
CREATE INDEX staff_invitations_open_idx ON staff_invitations(email,expires_at) WHERE accepted_at IS NULL;

ALTER TABLE mfa_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfa_credentials FORCE ROW LEVEL SECURITY;
ALTER TABLE mfa_recovery_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE mfa_recovery_codes FORCE ROW LEVEL SECURITY;
ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_resets FORCE ROW LEVEL SECURITY;
ALTER TABLE staff_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_invitations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON mfa_credentials,mfa_recovery_codes,password_resets,staff_invitations FROM protaxfiler_app;

-- Sessions may now only be created by the functions below, which enforce MFA.
REVOKE INSERT (token_hash,user_id,expires_at) ON auth_sessions FROM protaxfiler_app;
GRANT SELECT (mfa_enrollment_only) ON auth_sessions TO protaxfiler_app;

-- The effective role is never NULL, so "<>" and "NOT IN" checks fail closed.
-- Suspended accounts, missing actors and staff without verified MFA have no role.
CREATE OR REPLACE FUNCTION app_actor_role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE((
    SELECT u.role FROM public.users u
    WHERE u.id=public.app_actor_id() AND u.is_active
      AND (u.role='customer' OR EXISTS (
        SELECT 1 FROM public.mfa_credentials m WHERE m.user_id=u.id AND m.enabled_at IS NOT NULL
      ))
  ),'none')
$$;

CREATE POLICY users_admin_directory ON users FOR SELECT USING (
  app_actor_role() IN ('administrator','super_administrator')
);

-- An assignment column only grants access while the actor still holds the matching role.
DROP POLICY applications_customer_staff_select ON applications;
CREATE POLICY applications_customer_staff_select ON applications FOR SELECT
  USING (
    customer_id=app_actor_id()
    OR (assigned_preparer_id=app_actor_id() AND app_actor_role()='tax_preparer')
    OR (assigned_reviewer_id=app_actor_id() AND app_actor_role()='tax_reviewer')
    OR app_actor_role() IN ('administrator','super_administrator')
  );

-- Internal helpers (not executable by the runtime role) -------------------------

CREATE FUNCTION app_has_session(p_user_id uuid,p_token_hash text,p_allow_enrollment boolean)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.auth_sessions s JOIN public.users u ON u.id=s.user_id
    WHERE s.user_id=p_user_id AND s.token_hash=p_token_hash AND u.is_active
      AND s.revoked_at IS NULL AND s.expires_at>extract(epoch FROM now())::bigint
      AND (p_allow_enrollment OR NOT s.mfa_enrollment_only)
  )
$$;

-- Accepts a TOTP time step once; the application verifies the code itself.
CREATE FUNCTION app_claim_totp_step(p_user_id uuid,p_step bigint)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_step IS NULL OR abs(p_step - floor(extract(epoch FROM now())/30)::bigint)>2 THEN RETURN false; END IF;
  UPDATE public.mfa_credentials SET last_used_step=p_step,updated_at=now()
    WHERE user_id=p_user_id AND (last_used_step IS NULL OR last_used_step<p_step);
  RETURN FOUND;
END
$$;

CREATE FUNCTION app_replace_recovery_codes(p_user_id uuid,p_codes text[])
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE next_hash text;
BEGIN
  IF COALESCE(array_length(p_codes,1),0)<>10 THEN
    RAISE EXCEPTION 'ten recovery codes are required' USING ERRCODE='22023';
  END IF;
  DELETE FROM public.mfa_recovery_codes WHERE user_id=p_user_id;
  FOREACH next_hash IN ARRAY p_codes LOOP
    INSERT INTO public.mfa_recovery_codes(id,user_id,code_hash) VALUES(gen_random_uuid(),p_user_id,next_hash);
  END LOOP;
END
$$;

-- Returns the target's role after confirming the actor may manage that account.
CREATE FUNCTION app_require_staff_manager(p_target uuid)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
DECLARE actor_role text := public.app_actor_role();
DECLARE target_role text;
BEGIN
  IF actor_role NOT IN ('administrator','super_administrator') OR actor=p_target THEN
    RAISE EXCEPTION 'not authorized to manage this account' USING ERRCODE='42501';
  END IF;
  SELECT u.role INTO target_role FROM public.users u WHERE u.id=p_target AND u.role<>'customer' FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF target_role IN ('administrator','super_administrator') AND actor_role<>'super_administrator' THEN
    RAISE EXCEPTION 'only a super-administrator may manage administrators' USING ERRCODE='42501';
  END IF;
  RETURN target_role;
END
$$;

-- Authentication and sessions ----------------------------------------------------

CREATE FUNCTION app_authenticate_identity(p_email text)
RETURNS TABLE(
  id uuid,email text,password_hash text,name text,role text,email_verified_at timestamptz,
  is_active boolean,mfa_secret_ciphertext text,mfa_enabled boolean
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT u.id,u.email,u.password_hash,u.name,u.role,u.email_verified_at,u.is_active,
    m.secret_ciphertext,(m.enabled_at IS NOT NULL)
  FROM public.users u LEFT JOIN public.mfa_credentials m ON m.user_id=u.id
  WHERE u.email=lower(p_email)
$$;

-- Returns 'ok', 'enrollment' (staff without MFA: setup-only session) or 'denied'.
-- With MFA enabled a fresh TOTP step or an unused recovery code is consumed atomically.
CREATE FUNCTION app_start_session(
  p_user_id uuid,p_token_hash text,p_expires bigint,p_totp_step bigint,p_recovery_hash text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE account public.users%ROWTYPE;
DECLARE has_mfa boolean;
DECLARE enrollment boolean := false;
BEGIN
  SELECT * INTO account FROM public.users u
    WHERE u.id=p_user_id AND u.is_active AND u.email_verified_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN 'denied'; END IF;
  SELECT EXISTS (SELECT 1 FROM public.mfa_credentials m WHERE m.user_id=p_user_id AND m.enabled_at IS NOT NULL)
    INTO has_mfa;
  IF has_mfa THEN
    IF p_totp_step IS NOT NULL THEN
      IF NOT public.app_claim_totp_step(p_user_id,p_totp_step) THEN RETURN 'denied'; END IF;
    ELSE
      UPDATE public.mfa_recovery_codes c SET used_at=now()
        WHERE c.user_id=p_user_id AND c.code_hash=p_recovery_hash AND c.used_at IS NULL;
      IF NOT FOUND THEN RETURN 'denied'; END IF;
      INSERT INTO public.audit_logs(actor_id,action,target_id)
        VALUES(p_user_id,'account.mfa_recovery_code_used',p_user_id::text);
    END IF;
  ELSIF account.role<>'customer' THEN
    enrollment := true;
  END IF;
  INSERT INTO public.auth_sessions(token_hash,user_id,expires_at,mfa_enrollment_only)
  VALUES(p_token_hash,p_user_id,
    CASE WHEN enrollment THEN LEAST(p_expires,extract(epoch FROM now())::bigint+900) ELSE p_expires END,
    enrollment);
  INSERT INTO public.audit_logs(actor_id,action,target_id)
    VALUES(p_user_id,CASE WHEN enrollment THEN 'login.mfa_enrollment' ELSE 'login.success' END,p_user_id::text);
  RETURN CASE WHEN enrollment THEN 'enrollment' ELSE 'ok' END;
END
$$;

CREATE FUNCTION app_record_mfa_failure(p_user_id uuid)
RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  INSERT INTO public.audit_logs(actor_id,action,target_id)
  SELECT u.id,'login.mfa_failed',u.id::text FROM public.users u WHERE u.id=p_user_id
$$;

CREATE FUNCTION app_pending_staff_enrollment(p_token_hash text)
RETURNS TABLE(id uuid,email text,name text,role text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT u.id,u.email,u.name,u.role
  FROM public.auth_sessions s JOIN public.users u ON u.id=s.user_id
  WHERE s.token_hash=p_token_hash AND s.mfa_enrollment_only
    AND s.expires_at>extract(epoch FROM now())::bigint
    AND s.revoked_at IS NULL AND u.is_active AND u.email_verified_at IS NOT NULL
    AND u.role<>'customer'
$$;

-- MFA ----------------------------------------------------------------------------

CREATE FUNCTION app_get_mfa_state()
RETURNS TABLE(enabled boolean,secret_ciphertext text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT (m.enabled_at IS NOT NULL),m.secret_ciphertext
  FROM public.mfa_credentials m WHERE m.user_id=public.app_actor_id()
$$;

CREATE FUNCTION app_store_mfa_secret(p_secret_ciphertext text,p_session_hash text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
BEGIN
  IF actor IS NULL OR NOT public.app_has_session(actor,p_session_hash,true) THEN
    RAISE EXCEPTION 'active session required' USING ERRCODE='42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.mfa_credentials m WHERE m.user_id=actor AND m.enabled_at IS NOT NULL) THEN
    RETURN false;
  END IF;
  INSERT INTO public.mfa_credentials(user_id,secret_ciphertext)
  VALUES(actor,p_secret_ciphertext)
  ON CONFLICT(user_id) DO UPDATE SET secret_ciphertext=EXCLUDED.secret_ciphertext,
    enabled_at=NULL,last_used_step=NULL,updated_at=now();
  RETURN true;
END
$$;

-- Activates MFA and replaces every session (including the setup session) with a new one.
CREATE FUNCTION app_enable_mfa(
  p_codes text[],p_totp_step bigint,p_session_hash text,p_new_session_hash text,p_expires bigint
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
BEGIN
  IF actor IS NULL OR NOT public.app_has_session(actor,p_session_hash,true) THEN
    RAISE EXCEPTION 'active session required' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.mfa_credentials m WHERE m.user_id=actor AND m.enabled_at IS NULL FOR UPDATE;
  IF NOT FOUND OR NOT public.app_claim_totp_step(actor,p_totp_step) THEN RETURN false; END IF;
  UPDATE public.mfa_credentials SET enabled_at=now(),updated_at=now() WHERE user_id=actor;
  PERFORM public.app_replace_recovery_codes(actor,p_codes);
  UPDATE public.auth_sessions SET revoked_at=now() WHERE user_id=actor AND revoked_at IS NULL;
  INSERT INTO public.auth_sessions(token_hash,user_id,expires_at) VALUES(p_new_session_hash,actor,p_expires);
  INSERT INTO public.audit_logs(actor_id,action,target_id) VALUES(actor,'account.mfa_enabled',actor::text);
  RETURN true;
END
$$;

CREATE FUNCTION app_regenerate_mfa_codes(p_codes text[],p_totp_step bigint,p_session_hash text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
BEGIN
  IF actor IS NULL OR NOT public.app_has_session(actor,p_session_hash,false) THEN
    RAISE EXCEPTION 'active session required' USING ERRCODE='42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.mfa_credentials m WHERE m.user_id=actor AND m.enabled_at IS NOT NULL)
    OR NOT public.app_claim_totp_step(actor,p_totp_step) THEN RETURN false; END IF;
  PERFORM public.app_replace_recovery_codes(actor,p_codes);
  INSERT INTO public.audit_logs(actor_id,action,target_id)
    VALUES(actor,'account.mfa_recovery_codes_regenerated',actor::text);
  RETURN true;
END
$$;

CREATE FUNCTION app_disable_customer_mfa(p_totp_step bigint,p_session_hash text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
BEGIN
  IF actor IS NULL OR public.app_actor_role()<>'customer'
    OR NOT public.app_has_session(actor,p_session_hash,false) THEN
    RAISE EXCEPTION 'only customer MFA may be disabled through self-service' USING ERRCODE='42501';
  END IF;
  IF NOT public.app_claim_totp_step(actor,p_totp_step) THEN RETURN false; END IF;
  DELETE FROM public.mfa_recovery_codes WHERE user_id=actor;
  DELETE FROM public.mfa_credentials WHERE user_id=actor;
  UPDATE public.auth_sessions SET revoked_at=now() WHERE user_id=actor AND revoked_at IS NULL;
  INSERT INTO public.audit_logs(actor_id,action,target_id) VALUES(actor,'account.mfa_disabled',actor::text);
  RETURN true;
END
$$;

-- Password recovery --------------------------------------------------------------

-- Three requests per hour per address, whether or not the account exists.
CREATE FUNCTION app_begin_password_recovery(p_key_hash text,p_now bigint)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE attempts integer;
BEGIN
  INSERT INTO public.auth_rate_limits AS current_limit(key_hash,failures,window_started)
  VALUES(p_key_hash,1,p_now)
  ON CONFLICT(key_hash) DO UPDATE SET
    failures=CASE WHEN p_now-current_limit.window_started<3600 THEN LEAST(current_limit.failures+1,1000) ELSE 1 END,
    window_started=CASE WHEN p_now-current_limit.window_started<3600 THEN current_limit.window_started ELSE p_now END
  RETURNING current_limit.failures INTO attempts;
  RETURN attempts<=3;
END
$$;

CREATE FUNCTION app_request_password_reset(
  p_email text,p_token_hash text,p_expires bigint,p_reset_url text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE account public.users%ROWTYPE;
BEGIN
  SELECT * INTO account FROM public.users u WHERE u.email=lower(p_email) AND u.is_active;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO public.password_resets(user_id,token_hash,expires_at)
  VALUES(account.id,p_token_hash,p_expires)
  ON CONFLICT(user_id) DO UPDATE SET token_hash=EXCLUDED.token_hash,expires_at=EXCLUDED.expires_at,created_at=now();
  INSERT INTO public.email_capture(id,recipient,subject,body)
  VALUES(gen_random_uuid(),account.email,'Reset your Protaxfiler demo password',p_reset_url);
  INSERT INTO public.audit_logs(actor_id,action,target_id)
    VALUES(account.id,'account.password_reset_requested',account.id::text);
END
$$;

CREATE FUNCTION app_complete_password_reset(p_token_hash text,p_password_hash text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE account_id uuid;
BEGIN
  -- Deleting first makes the token single-use even under concurrent requests.
  DELETE FROM public.password_resets r
    WHERE r.token_hash=p_token_hash AND r.expires_at>extract(epoch FROM now())::bigint
    RETURNING r.user_id INTO account_id;
  IF account_id IS NULL THEN RETURN false; END IF;
  UPDATE public.users SET password_hash=p_password_hash WHERE id=account_id AND is_active;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.auth_sessions SET revoked_at=now() WHERE user_id=account_id AND revoked_at IS NULL;
  INSERT INTO public.audit_logs(actor_id,action,target_id)
    VALUES(account_id,'account.password_reset_completed',account_id::text);
  RETURN true;
END
$$;

-- Staff invitations and access management ----------------------------------------

CREATE FUNCTION app_create_staff_invitation(
  p_id uuid,p_email text,p_role text,p_token_hash text,p_expires bigint,p_accept_url text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
DECLARE actor_role text := public.app_actor_role();
BEGIN
  IF actor_role NOT IN ('administrator','super_administrator')
    OR p_role IS NULL
    OR p_role NOT IN ('tax_preparer','tax_reviewer','administrator','super_administrator')
    OR (p_role IN ('administrator','super_administrator') AND actor_role<>'super_administrator') THEN
    RAISE EXCEPTION 'not authorized to invite this staff role' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('staff-invite:'||lower(p_email),0));
  IF EXISTS (SELECT 1 FROM public.users u WHERE u.email=lower(p_email))
    OR EXISTS (SELECT 1 FROM public.staff_invitations i WHERE i.email=lower(p_email)
      AND i.accepted_at IS NULL AND i.expires_at>extract(epoch FROM now())::bigint) THEN
    RAISE EXCEPTION 'account or invitation already exists' USING ERRCODE='23505';
  END IF;
  INSERT INTO public.staff_invitations(id,email,role,token_hash,expires_at,created_by)
  VALUES(p_id,lower(p_email),p_role,p_token_hash,p_expires,actor);
  INSERT INTO public.email_capture(id,recipient,subject,body)
  VALUES(gen_random_uuid(),lower(p_email),'Protaxfiler staff invitation',p_accept_url);
  INSERT INTO public.audit_logs(actor_id,action,target_id,details_json)
    VALUES(actor,'staff.invitation_created',p_id::text,jsonb_build_object('role',p_role));
  RETURN true;
END
$$;

-- Creates the staff account with a setup-only session: MFA is still mandatory.
CREATE FUNCTION app_accept_staff_invitation(
  p_token_hash text,p_user_id uuid,p_name text,p_password_hash text,p_session_hash text,p_session_expires bigint
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE invite public.staff_invitations%ROWTYPE;
BEGIN
  SELECT * INTO invite FROM public.staff_invitations i
  WHERE i.token_hash=p_token_hash AND i.accepted_at IS NULL
    AND i.expires_at>extract(epoch FROM now())::bigint FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.users u WHERE u.email=invite.email) THEN RETURN false; END IF;
  -- The invitation lapses if its sender has since lost the authority to issue it.
  IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id=invite.created_by AND u.is_active
      AND (u.role='super_administrator'
        OR (u.role='administrator' AND invite.role IN ('tax_preparer','tax_reviewer')))) THEN
    RETURN false;
  END IF;
  INSERT INTO public.users(id,email,password_hash,name,role,email_verified_at,is_active)
  VALUES(p_user_id,invite.email,p_password_hash,p_name,invite.role,now(),true);
  UPDATE public.staff_invitations SET accepted_at=now() WHERE id=invite.id;
  INSERT INTO public.auth_sessions(token_hash,user_id,expires_at,mfa_enrollment_only)
  VALUES(p_session_hash,p_user_id,LEAST(p_session_expires,extract(epoch FROM now())::bigint+900),true);
  INSERT INTO public.audit_logs(actor_id,action,target_id)
    VALUES(p_user_id,'staff.invitation_accepted',invite.id::text);
  RETURN true;
END
$$;

CREATE FUNCTION app_staff_directory()
RETURNS TABLE(id uuid,name text,email text,role text,is_active boolean,assigned_applications bigint,mfa_enabled boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF public.app_actor_role() NOT IN ('administrator','super_administrator') THEN
    RAISE EXCEPTION 'administrator required' USING ERRCODE='42501';
  END IF;
  RETURN QUERY SELECT u.id,u.name,u.email,u.role,u.is_active,
    (SELECT count(*) FROM public.applications a
      WHERE (u.role='tax_preparer' AND a.assigned_preparer_id=u.id)
         OR (u.role='tax_reviewer' AND a.assigned_reviewer_id=u.id)),
    EXISTS (SELECT 1 FROM public.mfa_credentials m WHERE m.user_id=u.id AND m.enabled_at IS NOT NULL)
  FROM public.users u
  WHERE u.role<>'customer'
  ORDER BY u.role,u.name;
END
$$;

CREATE FUNCTION app_update_staff_access(p_user_id uuid,p_role text,p_active boolean)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE target_role text;
DECLARE target_active boolean;
BEGIN
  -- Serialise access changes so two administrators cannot remove each other concurrently.
  PERFORM pg_advisory_xact_lock(hashtextextended('staff-access',0));
  target_role := public.app_require_staff_manager(p_user_id);
  IF p_role IS NULL OR p_active IS NULL
    OR p_role NOT IN ('tax_preparer','tax_reviewer','administrator','super_administrator')
    OR (p_role IN ('administrator','super_administrator') AND public.app_actor_role()<>'super_administrator') THEN
    RAISE EXCEPTION 'not authorized to grant this staff access' USING ERRCODE='42501';
  END IF;
  IF target_role IS NULL THEN RETURN false; END IF;
  SELECT u.is_active INTO target_active FROM public.users u WHERE u.id=p_user_id;
  IF target_role='super_administrator' AND target_active AND (p_role<>'super_administrator' OR NOT p_active)
    AND (SELECT count(*) FROM public.users u WHERE u.role='super_administrator' AND u.is_active)<=1 THEN
    RAISE EXCEPTION 'last active super-administrator cannot be demoted or suspended' USING ERRCODE='23514';
  END IF;
  UPDATE public.users SET role=p_role,is_active=p_active WHERE id=p_user_id;
  IF target_role<>p_role THEN
    UPDATE public.applications SET assigned_preparer_id=NULL,updated_at=now() WHERE assigned_preparer_id=p_user_id;
    UPDATE public.applications SET assigned_reviewer_id=NULL,updated_at=now() WHERE assigned_reviewer_id=p_user_id;
  END IF;
  IF NOT p_active OR target_role<>p_role THEN
    UPDATE public.auth_sessions SET revoked_at=now() WHERE user_id=p_user_id AND revoked_at IS NULL;
  END IF;
  INSERT INTO public.audit_logs(actor_id,action,target_id,details_json)
    VALUES(public.app_actor_id(),'staff.access_updated',p_user_id::text,
      jsonb_build_object('fromRole',target_role,'toRole',p_role,'active',p_active));
  RETURN true;
END
$$;

CREATE FUNCTION app_revoke_staff_sessions(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF public.app_require_staff_manager(p_user_id) IS NULL THEN RETURN false; END IF;
  UPDATE public.auth_sessions SET revoked_at=now() WHERE user_id=p_user_id AND revoked_at IS NULL;
  INSERT INTO public.audit_logs(actor_id,action,target_id)
    VALUES(public.app_actor_id(),'staff.sessions_revoked',p_user_id::text);
  RETURN true;
END
$$;

-- Lost-authenticator recovery. The old password is destroyed, so re-enrollment needs
-- control of the captured recovery email rather than knowledge of the old password.
CREATE FUNCTION app_reset_staff_mfa(p_user_id uuid,p_token_hash text,p_expires bigint,p_reset_url text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE target_email text;
BEGIN
  IF public.app_require_staff_manager(p_user_id) IS NULL THEN RETURN false; END IF;
  SELECT u.email INTO target_email FROM public.users u WHERE u.id=p_user_id AND u.is_active;
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM public.mfa_recovery_codes WHERE user_id=p_user_id;
  DELETE FROM public.mfa_credentials WHERE user_id=p_user_id;
  UPDATE public.users SET password_hash='disabled$'||gen_random_uuid()::text||gen_random_uuid()::text
    WHERE id=p_user_id;
  UPDATE public.auth_sessions SET revoked_at=now() WHERE user_id=p_user_id AND revoked_at IS NULL;
  INSERT INTO public.password_resets(user_id,token_hash,expires_at)
  VALUES(p_user_id,p_token_hash,p_expires)
  ON CONFLICT(user_id) DO UPDATE SET token_hash=EXCLUDED.token_hash,expires_at=EXCLUDED.expires_at,created_at=now();
  INSERT INTO public.email_capture(id,recipient,subject,body)
  VALUES(gen_random_uuid(),target_email,'Set a new Protaxfiler password and authenticator',p_reset_url);
  INSERT INTO public.audit_logs(actor_id,action,target_id)
    VALUES(public.app_actor_id(),'staff.mfa_reset',p_user_id::text);
  RETURN true;
END
$$;

-- Assignment ---------------------------------------------------------------------

CREATE FUNCTION app_assign_customer_filing(p_application_id uuid,p_preparer_id uuid,p_reviewer_id uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
DECLARE previous public.applications%ROWTYPE;
BEGIN
  IF public.app_actor_role() NOT IN ('administrator','super_administrator') THEN
    RAISE EXCEPTION 'administrator required' USING ERRCODE='42501';
  END IF;
  IF p_preparer_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.users u JOIN public.mfa_credentials m ON m.user_id=u.id AND m.enabled_at IS NOT NULL
    WHERE u.id=p_preparer_id AND u.role='tax_preparer' AND u.is_active
  ) THEN RAISE EXCEPTION 'active MFA-enabled preparer required' USING ERRCODE='23514'; END IF;
  IF p_reviewer_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.users u JOIN public.mfa_credentials m ON m.user_id=u.id AND m.enabled_at IS NOT NULL
    WHERE u.id=p_reviewer_id AND u.role='tax_reviewer' AND u.is_active
  ) THEN RAISE EXCEPTION 'active MFA-enabled reviewer required' USING ERRCODE='23514'; END IF;
  SELECT * INTO previous FROM public.applications a WHERE a.id=p_application_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.applications SET assigned_preparer_id=p_preparer_id,assigned_reviewer_id=p_reviewer_id,updated_at=now()
    WHERE id=p_application_id;
  INSERT INTO public.application_events(id,application_id,actor_id,event_type,details_json)
    VALUES(gen_random_uuid(),p_application_id,actor,'filing.assigned',
      jsonb_build_object('previousPreparer',previous.assigned_preparer_id,'preparer',p_preparer_id,
        'previousReviewer',previous.assigned_reviewer_id,'reviewer',p_reviewer_id));
  INSERT INTO public.audit_logs(actor_id,action,target_id,details_json)
    VALUES(actor,'filing.assigned',p_application_id::text,
      jsonb_build_object('preparer',p_preparer_id,'reviewer',p_reviewer_id));
  RETURN true;
END
$$;

-- Customer name and email for filings the actor is currently allowed to work on.
CREATE FUNCTION app_filing_contacts()
RETURNS TABLE(application_id uuid,customer_name text,customer_email text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT a.id,u.name,u.email
  FROM public.applications a JOIN public.users u ON u.id=a.customer_id
  WHERE public.app_actor_role() IN ('administrator','super_administrator')
    OR (public.app_actor_role()='tax_preparer' AND a.assigned_preparer_id=public.app_actor_id())
    OR (public.app_actor_role()='tax_reviewer' AND a.assigned_reviewer_id=public.app_actor_id())
$$;

-- Ownership and grants -----------------------------------------------------------

DO $$
DECLARE fn regprocedure;
DECLARE helpers text[] := ARRAY['app_has_session','app_claim_totp_step','app_replace_recovery_codes','app_require_staff_manager'];
DECLARE exposed text[] := ARRAY[
  'app_authenticate_identity','app_start_session','app_record_mfa_failure','app_pending_staff_enrollment',
  'app_get_mfa_state','app_store_mfa_secret','app_enable_mfa','app_regenerate_mfa_codes','app_disable_customer_mfa',
  'app_begin_password_recovery','app_request_password_reset','app_complete_password_reset',
  'app_create_staff_invitation','app_accept_staff_invitation','app_staff_directory','app_update_staff_access',
  'app_revoke_staff_sessions','app_reset_staff_mfa','app_assign_customer_filing','app_filing_contacts'];
BEGIN
  FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND (p.proname=ANY(helpers) OR p.proname=ANY(exposed))
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres',fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, protaxfiler_app',fn);
  END LOOP;
  FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname=ANY(exposed)
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO protaxfiler_app',fn);
  END LOOP;
END
$$;
ALTER FUNCTION app_actor_role() OWNER TO postgres;
