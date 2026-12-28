-- Synthetic-only guard, transactional email outbox and service heartbeats.
-- All three are inert until a deployment turns them on.

CREATE TABLE deployment_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  synthetic_only boolean NOT NULL DEFAULT false,
  email_outbox boolean NOT NULL DEFAULT false
);
INSERT INTO deployment_policy DEFAULT VALUES;

-- Synthetic-only guard -----------------------------------------------------------
-- It cannot prove that data is fictional. It refuses data shaped like a real person's:
-- a deliverable email domain, a phone number outside 555-0100..0199, a street address
-- with no marker, or a taxpayer or employer identification number.

CREATE FUNCTION app_require_synthetic() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE record jsonb;
DECLARE item text;
BEGIN
  IF NOT (SELECT p.synthetic_only FROM public.deployment_policy p) THEN RETURN NEW; END IF;
  record := to_jsonb(NEW) - 'password_hash' - 'token_hash';
  FOR item IN SELECT v #>> '{}' FROM jsonb_path_query(record,'strict $.**.email') v LOOP
    IF item<>'' AND lower(item) !~ '@([a-z0-9-]+\.)*(test|example|invalid|example\.com|example\.net|example\.org)$' THEN
      RAISE EXCEPTION 'This environment accepts synthetic data only. Use a reserved address such as name@example.test.' USING ERRCODE='PT422';
    END IF;
  END LOOP;
  FOR item IN SELECT v #>> '{}' FROM jsonb_path_query(record,'strict $.**.phone') v LOOP
    IF item<>'' AND regexp_replace(item,'\D','','g') !~ '55501\d\d$' THEN
      RAISE EXCEPTION 'This environment accepts synthetic data only. Use a fictional number from 555-0100 to 555-0199.' USING ERRCODE='PT422';
    END IF;
  END LOOP;
  FOR item IN SELECT v #>> '{}' FROM jsonb_path_query(record,'strict $.**.address') v LOOP
    IF item<>'' AND item !~* '(synthetic|example|fictional|sample|test)' THEN
      RAISE EXCEPTION 'This environment accepts synthetic data only. Include "Synthetic" or "Example" in the street address.' USING ERRCODE='PT422';
    END IF;
  END LOOP;
  IF record::text ~ '\y\d{3}-\d{2}-\d{4}\y' OR record::text ~ '\y\d{2}-\d{7}\y' THEN
    RAISE EXCEPTION 'This environment accepts synthetic data only. Remove the identification number.' USING ERRCODE='PT422';
  END IF;
  RETURN NEW;
END
$$;

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['users','profiles','applications','application_household','filing_information','staff_invitations',
    'leads','lead_events','appointments','support_requests','support_messages','application_messages','document_requests','preparation_tasks'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION app_require_synthetic()',name||'_synthetic_guard',name);
  END LOOP;
END
$$;

-- Email outbox -------------------------------------------------------------------
-- A row is written in the same transaction as the change that caused it. It holds a
-- title and a link, never document content, amounts or filing values.

CREATE TABLE email_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dedupe_key text NOT NULL UNIQUE,
  recipient text NOT NULL,
  template text NOT NULL,
  title text NOT NULL,
  -- An authentication link is a secret: it is cleared once the message is delivered or expires.
  link text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','expired')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  locked_until timestamptz,
  expires_at timestamptz NOT NULL,
  last_error text CHECK (last_error IS NULL OR length(last_error)<=300),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  sent_at timestamptz
);
CREATE INDEX email_outbox_due_idx ON email_outbox(status,next_attempt_at);

CREATE TABLE email_attempts (
  id bigserial PRIMARY KEY,
  outbox_id uuid NOT NULL REFERENCES email_outbox(id) ON DELETE CASCADE,
  attempted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  outcome text NOT NULL CHECK (outcome IN ('sent','confirmed','retry','failed')),
  error text
);
CREATE INDEX email_attempts_message_idx ON email_attempts(outbox_id,attempted_at);

CREATE TABLE service_heartbeats (
  service text PRIMARY KEY CHECK (service IN ('worker','scheduler','monitor')),
  instance text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  beat_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['deployment_policy','email_outbox','email_attempts','service_heartbeats'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',name);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, protaxfiler_app',name);
  END LOOP;
END
$$;

CREATE FUNCTION app_queue_auth_email() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE kind text;
DECLARE heading text;
DECLARE lifetime interval;
BEGIN
  IF NOT (SELECT p.email_outbox FROM public.deployment_policy p) THEN RETURN NEW; END IF;
  IF NEW.subject LIKE 'Verify%' THEN
    kind := 'verification'; heading := 'Verify your email address'; lifetime := interval '24 hours';
  ELSIF NEW.subject LIKE 'Reset%' THEN
    kind := 'password-reset'; heading := 'Reset your password'; lifetime := interval '20 minutes';
  ELSIF NEW.subject LIKE '%invitation%' THEN
    kind := 'staff-invitation'; heading := 'You have been invited to Protaxfiler'; lifetime := interval '24 hours';
  ELSE
    kind := 'account-recovery'; heading := 'Set a new password and authenticator'; lifetime := interval '20 minutes';
  END IF;
  INSERT INTO public.email_outbox(dedupe_key,recipient,template,title,link,expires_at)
  VALUES('capture:'||NEW.id,NEW.recipient,kind,heading,NEW.body,clock_timestamp()+lifetime)
  ON CONFLICT(dedupe_key) DO NOTHING;
  RETURN NEW;
END
$$;
CREATE TRIGGER email_capture_outbox AFTER INSERT ON email_capture
  FOR EACH ROW EXECUTE FUNCTION app_queue_auth_email();

-- Every in-app notice, including document requests, status changes, messages, return
-- reviews, invoices, referrals and operational alerts. Preferences are already applied.
CREATE FUNCTION app_queue_notification_email() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT (SELECT p.email_outbox FROM public.deployment_policy p) THEN RETURN NEW; END IF;
  INSERT INTO public.email_outbox(dedupe_key,recipient,template,title,link,expires_at)
  SELECT 'notification:'||NEW.id,u.email,'notification.'||NEW.category,NEW.title,NEW.href,clock_timestamp()+interval '7 days'
  FROM public.users u WHERE u.id=NEW.user_id AND u.is_active
  ON CONFLICT(dedupe_key) DO NOTHING;
  RETURN NEW;
END
$$;
CREATE TRIGGER user_notifications_outbox AFTER INSERT ON user_notifications
  FOR EACH ROW EXECUTE FUNCTION app_queue_notification_email();

-- One worker holds a message for the length of its lease, so two never send it together.
CREATE FUNCTION app_claim_email(p_lease_seconds integer)
RETURNS TABLE(id uuid,recipient text,template text,title text,link text,attempts integer,reclaimed boolean)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
BEGIN
  UPDATE public.email_outbox o SET status='expired',link=NULL,locked_until=NULL
    WHERE o.status IN ('pending','failed','sending') AND o.expires_at<clock_timestamp() AND o.link IS NOT NULL
      AND (o.locked_until IS NULL OR o.locked_until<clock_timestamp());
  RETURN QUERY
  WITH due AS (
    SELECT o.id,o.status='sending' AS was_sending FROM public.email_outbox o
    WHERE (o.status='pending' AND o.next_attempt_at<=clock_timestamp())
      OR (o.status='sending' AND o.locked_until<clock_timestamp())
    ORDER BY o.created_at LIMIT 1 FOR UPDATE SKIP LOCKED
  )
  UPDATE public.email_outbox o SET status='sending',attempts=o.attempts+1,
    locked_until=clock_timestamp()+make_interval(secs => greatest(p_lease_seconds,1))
  FROM due WHERE o.id=due.id
  RETURNING o.id,o.recipient,o.template,o.title,o.link,o.attempts,due.was_sending;
END
$$;

CREATE FUNCTION app_finish_email(p_id uuid,p_outcome text,p_error text,p_delay_seconds integer)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE source text;
BEGIN
  UPDATE public.email_outbox SET
    status=CASE p_outcome WHEN 'retry' THEN 'pending' WHEN 'failed' THEN 'failed' ELSE 'sent' END,
    sent_at=CASE WHEN p_outcome IN ('sent','confirmed') THEN clock_timestamp() END,
    link=CASE WHEN p_outcome IN ('sent','confirmed') THEN NULL ELSE link END,
    next_attempt_at=clock_timestamp()+make_interval(secs => greatest(p_delay_seconds,0)),
    locked_until=NULL,last_error=left(p_error,300)
  WHERE id=p_id AND status='sending'
  RETURNING dedupe_key INTO source;
  IF source IS NULL THEN RETURN; END IF;
  INSERT INTO public.email_attempts(outbox_id,outcome,error) VALUES(p_id,p_outcome,left(p_error,300));
  -- Once delivered, the captured copy of an authentication link is no longer needed.
  IF p_outcome IN ('sent','confirmed') AND source LIKE 'capture:%' THEN
    DELETE FROM public.email_capture WHERE id=substr(source,9)::uuid;
  END IF;
END
$$;

CREATE FUNCTION app_heartbeat(p_service text,p_instance text) RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  INSERT INTO public.service_heartbeats(service,instance) VALUES(p_service,p_instance)
  ON CONFLICT(service) DO UPDATE SET beat_at=clock_timestamp(),instance=EXCLUDED.instance,
    started_at=CASE WHEN service_heartbeats.instance=EXCLUDED.instance THEN service_heartbeats.started_at ELSE clock_timestamp() END
$$;

-- Administrators see delivery history with shortened addresses and no links.
CREATE FUNCTION app_email_delivery_status()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT CASE WHEN public.app_actor_role() IN ('administrator','super_administrator') THEN jsonb_build_object(
    'enabled',(SELECT p.email_outbox FROM public.deployment_policy p),
    'counts',(SELECT COALESCE(jsonb_object_agg(c.status,c.total),'{}'::jsonb) FROM
      (SELECT o.status,count(*) AS total FROM public.email_outbox o GROUP BY o.status) c),
    'recent',(SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r."createdAt" DESC),'[]'::jsonb) FROM (
      SELECT o.id,left(o.recipient,2)||'***@'||split_part(o.recipient,'@',2) AS recipient,o.title,o.status,o.attempts,
        o.last_error AS "lastError",o.created_at AS "createdAt",o.sent_at AS "sentAt"
      FROM public.email_outbox o ORDER BY o.created_at DESC LIMIT 15) r),
    'services',(SELECT COALESCE(jsonb_agg(jsonb_build_object('service',h.service,'beatAt',h.beat_at,'startedAt',h.started_at) ORDER BY h.service),'[]'::jsonb)
      FROM public.service_heartbeats h))
  END
$$;

DO $$
DECLARE fn regprocedure;
BEGIN
  FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname IN ('app_require_synthetic','app_queue_auth_email','app_queue_notification_email',
      'app_claim_email','app_finish_email','app_heartbeat','app_email_delivery_status')
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres',fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, protaxfiler_app',fn);
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION app_email_delivery_status() TO protaxfiler_app;
