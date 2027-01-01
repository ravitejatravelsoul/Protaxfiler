ALTER TABLE email_outbox
  ADD COLUMN first_attempt_at timestamptz,
  ADD COLUMN provider_message_id text CHECK (provider_message_id IS NULL OR length(provider_message_id)<=256);

ALTER TABLE email_attempts DROP CONSTRAINT email_attempts_outcome_check;
ALTER TABLE email_attempts ADD CONSTRAINT email_attempts_outcome_check
  CHECK (outcome IN ('sending','uncertain','sent','confirmed','retry','failed'));

DROP FUNCTION app_claim_email(integer);
CREATE FUNCTION app_claim_email(p_lease_seconds integer,p_daily_limit integer DEFAULT 0)
RETURNS TABLE(
  id uuid,recipient text,template text,title text,link text,attempts integer,reclaimed boolean,
  first_attempt_at timestamptz,provider_message_id text,attempt_id bigint
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE candidate record;
DECLARE claimed record;
BEGIN
  IF p_daily_limit<0 OR p_daily_limit>100 THEN
    RAISE EXCEPTION 'Invalid email daily limit' USING ERRCODE='22023';
  END IF;
  IF p_daily_limit>0 THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('protaxfiler-resend-daily-quota',0));
    IF (SELECT count(*) FROM public.email_attempts
        WHERE attempted_at>clock_timestamp()-interval '24 hours')>=p_daily_limit THEN
      RETURN;
    END IF;
  END IF;

  UPDATE public.email_outbox o SET status='expired',link=NULL,locked_until=NULL
    WHERE o.status IN ('pending','failed','sending') AND o.expires_at<clock_timestamp() AND o.link IS NOT NULL
      AND (o.locked_until IS NULL OR o.locked_until<clock_timestamp());

  SELECT o.id,o.status='sending' AS was_sending
    INTO candidate
    FROM public.email_outbox o
    WHERE (o.status='pending' AND o.next_attempt_at<=clock_timestamp())
      OR (o.status='sending' AND o.locked_until<clock_timestamp())
    ORDER BY o.created_at LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;

  IF candidate.was_sending THEN
    UPDATE public.email_attempts AS previous_attempt SET outcome='uncertain',error='worker lease expired'
      WHERE previous_attempt.id=(SELECT a.id FROM public.email_attempts a
        WHERE a.outbox_id=candidate.id AND a.outcome='sending'
        ORDER BY a.id DESC LIMIT 1);
  END IF;

  UPDATE public.email_outbox o SET status='sending',attempts=o.attempts+1,
    locked_until=clock_timestamp()+make_interval(secs => greatest(p_lease_seconds,1)),
    first_attempt_at=COALESCE(o.first_attempt_at,clock_timestamp())
    WHERE o.id=candidate.id
    RETURNING o.id,o.recipient,o.template,o.title,o.link,o.attempts,candidate.was_sending,
      o.first_attempt_at,o.provider_message_id
    INTO claimed;
  INSERT INTO public.email_attempts AS created_attempt(outbox_id,outcome)
    VALUES(claimed.id,'sending') RETURNING created_attempt.id INTO attempt_id;
  id:=claimed.id;
  recipient:=claimed.recipient;
  template:=claimed.template;
  title:=claimed.title;
  link:=claimed.link;
  attempts:=claimed.attempts;
  reclaimed:=claimed.was_sending;
  first_attempt_at:=claimed.first_attempt_at;
  provider_message_id:=claimed.provider_message_id;
  RETURN NEXT;
END
$$;
ALTER FUNCTION app_claim_email(integer,integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_claim_email(integer,integer) FROM PUBLIC, protaxfiler_app, protaxfiler_ops, protaxfiler_backup;
GRANT EXECUTE ON FUNCTION app_claim_email(integer,integer) TO protaxfiler_worker;

CREATE OR REPLACE FUNCTION app_finish_email(p_id uuid,p_outcome text,p_error text,p_delay_seconds integer)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE source text;
DECLARE attempt bigint;
BEGIN
  IF p_outcome NOT IN ('sent','confirmed','retry','failed') THEN
    RAISE EXCEPTION 'Invalid email outcome' USING ERRCODE='22023';
  END IF;
  UPDATE public.email_outbox SET
    status=CASE p_outcome WHEN 'retry' THEN 'pending' WHEN 'failed' THEN 'failed' ELSE 'sent' END,
    sent_at=CASE WHEN p_outcome IN ('sent','confirmed') THEN clock_timestamp() END,
    link=CASE WHEN p_outcome IN ('sent','confirmed') THEN NULL ELSE link END,
    next_attempt_at=clock_timestamp()+make_interval(secs => greatest(p_delay_seconds,0)),
    locked_until=NULL,last_error=left(p_error,300)
  WHERE id=p_id AND status='sending'
  RETURNING dedupe_key INTO source;
  IF source IS NULL THEN RETURN; END IF;

  SELECT id INTO attempt FROM public.email_attempts
    WHERE outbox_id=p_id AND outcome='sending' ORDER BY id DESC LIMIT 1;
  IF attempt IS NULL THEN RAISE EXCEPTION 'Email attempt history is incomplete'; END IF;
  UPDATE public.email_attempts SET outcome=p_outcome,error=left(p_error,300) WHERE id=attempt;
  IF p_outcome IN ('sent','confirmed') AND source LIKE 'capture:%' THEN
    DELETE FROM public.email_capture WHERE id=substr(source,9)::uuid;
  END IF;
END
$$;
ALTER FUNCTION app_finish_email(uuid,text,text,integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_finish_email(uuid,text,text,integer) FROM PUBLIC, protaxfiler_app, protaxfiler_ops, protaxfiler_backup;
GRANT EXECUTE ON FUNCTION app_finish_email(uuid,text,text,integer) TO protaxfiler_worker;

CREATE FUNCTION app_record_email_provider_id(p_id uuid,p_provider_id text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_provider_id IS NULL OR length(p_provider_id)>256 THEN
    RAISE EXCEPTION 'Invalid provider message identifier' USING ERRCODE='22023';
  END IF;
  UPDATE public.email_outbox SET provider_message_id=p_provider_id
    WHERE id=p_id AND status='sending'
      AND (provider_message_id IS NULL OR provider_message_id=p_provider_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'Email provider identifier could not be recorded'; END IF;
END
$$;
ALTER FUNCTION app_record_email_provider_id(uuid,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_record_email_provider_id(uuid,text) FROM PUBLIC, protaxfiler_app, protaxfiler_ops, protaxfiler_backup;
GRANT EXECUTE ON FUNCTION app_record_email_provider_id(uuid,text) TO protaxfiler_worker;
