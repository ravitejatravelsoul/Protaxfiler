-- Phase 5A.5: administrator audit history and administrator-assisted customer MFA
-- recovery.
--
-- Recovery FAILS CLOSED. It works only while identity_verification_policies holds an
-- active policy, and the runtime role cannot create one: the business owner's approved
-- identity-verification requirements have to be recorded by the database owner.

-- Metadata only; event details are never returned.
CREATE FUNCTION app_audit_history(p_action text,p_actor text,p_from date,p_to date)
RETURNS TABLE(id bigint,actor_id uuid,actor_name text,action text,target_id text,created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public.app_require_admin();
  RETURN QUERY
    SELECT l.id,l.actor_id,COALESCE(u.name,'Public visitor or system'),l.action,l.target_id,l.created_at
    FROM public.audit_logs l LEFT JOIN public.users u ON u.id=l.actor_id
    WHERE (p_action='' OR starts_with(l.action,p_action))
      AND (p_actor='' OR strpos(lower(u.name),lower(p_actor))>0)
      AND (p_from IS NULL OR l.created_at>=p_from)
      AND (p_to IS NULL OR l.created_at<p_to+1)
    ORDER BY l.id DESC LIMIT 500;
END
$$;

-- Delivery totals only: an administrator never reads another person's notifications.
CREATE FUNCTION app_notification_stats()
RETURNS TABLE(category text,total integer,unread integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public.app_require_admin();
  RETURN QUERY SELECT n.category,count(*)::int,(count(*) FILTER (WHERE n.read_at IS NULL))::int
    FROM public.user_notifications n GROUP BY n.category ORDER BY n.category;
END
$$;

-- Customer MFA recovery -------------------------------------------------------------

ALTER TABLE users ADD COLUMN mfa_reenrollment_required boolean NOT NULL DEFAULT false;

CREATE TABLE identity_verification_policies (
  id uuid PRIMARY KEY,
  version text NOT NULL,
  methods text[] NOT NULL CHECK (cardinality(methods)>0),
  approved_by text NOT NULL CHECK (length(approved_by)>0),
  approved_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz
);
CREATE UNIQUE INDEX identity_verification_one_active ON identity_verification_policies((true)) WHERE retired_at IS NULL;

CREATE TABLE mfa_recovery_requests (
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES users(id),
  customer_name text NOT NULL,
  policy_id uuid NOT NULL REFERENCES identity_verification_policies(id),
  method text NOT NULL,
  evidence_reference text NOT NULL CHECK (length(evidence_reference) BETWEEN 4 AND 120),
  requested_by uuid NOT NULL REFERENCES users(id),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  CHECK (decided_by IS NULL OR status<>'approved' OR decided_by<>requested_by)
);
CREATE UNIQUE INDEX mfa_recovery_one_pending ON mfa_recovery_requests(customer_id) WHERE status='pending';

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['identity_verification_policies','mfa_recovery_requests']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',name);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, protaxfiler_app',name);
    EXECUTE format('GRANT SELECT ON %I TO protaxfiler_app',name);
  END LOOP;
END
$$;
CREATE POLICY identity_policies_admin ON identity_verification_policies FOR SELECT
  USING (app_actor_role() IN ('administrator','super_administrator'));
CREATE POLICY mfa_recovery_requests_admin ON mfa_recovery_requests FOR SELECT
  USING (app_actor_role() IN ('administrator','super_administrator'));

CREATE FUNCTION app_request_customer_mfa_recovery(p_id uuid,p_email text,p_method text,p_evidence text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
DECLARE policy public.identity_verification_policies%ROWTYPE;
DECLARE account public.users%ROWTYPE;
BEGIN
  SELECT * INTO policy FROM public.identity_verification_policies p WHERE p.retired_at IS NULL;
  IF policy.id IS NULL THEN
    RAISE EXCEPTION 'MFA recovery is unavailable: no identity-verification policy has been approved.' USING ERRCODE='PT503';
  END IF;
  SELECT * INTO account FROM public.users u WHERE u.email=lower(p_email) AND u.role='customer' AND u.is_active;
  IF account.id IS NULL OR NOT EXISTS (SELECT 1 FROM public.mfa_credentials m
      WHERE m.user_id=account.id AND m.enabled_at IS NOT NULL) THEN
    RAISE EXCEPTION 'No active customer account with authenticator MFA matches that email.' USING ERRCODE='PT404';
  END IF;
  IF p_method IS NULL OR NOT (p_method = ANY(policy.methods)) THEN
    RAISE EXCEPTION 'Choose a verification method allowed by the approved policy.' USING ERRCODE='PT400';
  END IF;
  INSERT INTO public.mfa_recovery_requests(id,customer_id,customer_name,policy_id,method,evidence_reference,requested_by)
  VALUES(p_id,account.id,account.name,policy.id,p_method,p_evidence,actor);
  PERFORM public.app_audit_event('security.mfa_recovery_requested',p_id::text,
    jsonb_build_object('customerId',account.id,'policy',policy.version,'method',p_method));
  PERFORM public.app_notify(account.id,'security','MFA recovery requested',
    'An administrator opened an authenticator recovery for your account. Contact support if you did not ask for it.',
    '/help','mfa-recovery:'||p_id);
END
$$;

-- Approval by a different super-administrator removes the old credentials and every
-- session, and requires fresh authenticator enrollment at the next sign-in.
CREATE FUNCTION app_decide_customer_mfa_recovery(
  p_id uuid,p_approve boolean,p_token_hash text,p_expires bigint,p_reset_url text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
DECLARE request public.mfa_recovery_requests%ROWTYPE;
DECLARE target_email text;
BEGIN
  SELECT * INTO request FROM public.mfa_recovery_requests r WHERE r.id=p_id FOR UPDATE;
  IF request.id IS NULL THEN RAISE EXCEPTION 'Recovery request not found.' USING ERRCODE='PT404'; END IF;
  IF request.status<>'pending' THEN RAISE EXCEPTION 'This request was already decided.' USING ERRCODE='PT409'; END IF;
  IF p_approve IS NOT TRUE THEN
    UPDATE public.mfa_recovery_requests SET status='rejected',decided_by=actor,decided_at=now() WHERE id=p_id;
    PERFORM public.app_audit_event('security.mfa_recovery_rejected',p_id::text,'{}'::jsonb);
    RETURN;
  END IF;
  IF public.app_actor_role()<>'super_administrator' OR actor=request.requested_by THEN
    RAISE EXCEPTION 'A different super-administrator must approve this recovery.' USING ERRCODE='PT403';
  END IF;
  IF request.requested_at<now()-interval '24 hours' THEN
    RAISE EXCEPTION 'This request has expired. Verify the person again.' USING ERRCODE='PT409';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.identity_verification_policies p WHERE p.id=request.policy_id AND p.retired_at IS NULL) THEN
    RAISE EXCEPTION 'The verification policy used for this request is no longer approved.' USING ERRCODE='PT409';
  END IF;
  SELECT u.email INTO target_email FROM public.users u
    WHERE u.id=request.customer_id AND u.role='customer' AND u.is_active FOR UPDATE;
  IF target_email IS NULL THEN RAISE EXCEPTION 'The customer account is not active.' USING ERRCODE='PT409'; END IF;
  DELETE FROM public.mfa_recovery_codes WHERE user_id=request.customer_id;
  DELETE FROM public.mfa_credentials WHERE user_id=request.customer_id;
  UPDATE public.users SET password_hash='disabled$'||gen_random_uuid()::text||gen_random_uuid()::text,
    mfa_reenrollment_required=true WHERE id=request.customer_id;
  UPDATE public.auth_sessions SET revoked_at=now() WHERE user_id=request.customer_id AND revoked_at IS NULL;
  INSERT INTO public.password_resets(user_id,token_hash,expires_at) VALUES(request.customer_id,p_token_hash,p_expires)
  ON CONFLICT(user_id) DO UPDATE SET token_hash=EXCLUDED.token_hash,expires_at=EXCLUDED.expires_at,created_at=now();
  INSERT INTO public.email_capture(id,recipient,subject,body)
  VALUES(gen_random_uuid(),target_email,'Set a new Protaxfiler password and authenticator',p_reset_url);
  UPDATE public.mfa_recovery_requests SET status='approved',decided_by=actor,decided_at=now() WHERE id=p_id;
  PERFORM public.app_audit_event('security.mfa_recovery_approved',p_id::text,jsonb_build_object('customerId',request.customer_id));
  PERFORM public.app_notify(request.customer_id,'security','Authenticator recovery approved',
    'Your old authenticator and sessions were removed. Set a new password, then enroll a new authenticator.',
    '/account-settings','mfa-recovery-approved:'||p_id);
END
$$;

-- Enrolling a new authenticator satisfies the requirement.
CREATE FUNCTION app_clear_mfa_reenrollment()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.users SET mfa_reenrollment_required=false WHERE id=NEW.user_id AND mfa_reenrollment_required;
  RETURN NEW;
END
$$;
CREATE TRIGGER mfa_credentials_reenrolled AFTER UPDATE OF enabled_at ON mfa_credentials
  FOR EACH ROW WHEN (NEW.enabled_at IS NOT NULL) EXECUTE FUNCTION app_clear_mfa_reenrollment();

-- A recovering customer has no data access until the new authenticator is verified.
CREATE OR REPLACE FUNCTION app_actor_role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE((
    SELECT u.role FROM public.users u
    WHERE u.id=public.app_actor_id() AND u.is_active
      AND ((u.role='customer' AND NOT u.mfa_reenrollment_required) OR EXISTS (
        SELECT 1 FROM public.mfa_credentials m WHERE m.user_id=u.id AND m.enabled_at IS NOT NULL
      ))
  ),'none')
$$;

CREATE OR REPLACE FUNCTION app_start_session(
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
  ELSIF account.role<>'customer' OR account.mfa_reenrollment_required THEN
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

CREATE OR REPLACE FUNCTION app_pending_staff_enrollment(p_token_hash text)
RETURNS TABLE(id uuid,email text,name text,role text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT u.id,u.email,u.name,u.role
  FROM public.auth_sessions s JOIN public.users u ON u.id=s.user_id
  WHERE s.token_hash=p_token_hash AND s.mfa_enrollment_only
    AND s.expires_at>extract(epoch FROM now())::bigint
    AND s.revoked_at IS NULL AND u.is_active AND u.email_verified_at IS NOT NULL
    AND (u.role<>'customer' OR u.mfa_reenrollment_required)
$$;

DO $$
DECLARE fn regprocedure;
DECLARE helpers text[] := ARRAY['app_clear_mfa_reenrollment'];
DECLARE exposed text[] := ARRAY['app_notification_stats','app_audit_history','app_request_customer_mfa_recovery','app_decide_customer_mfa_recovery'];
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
