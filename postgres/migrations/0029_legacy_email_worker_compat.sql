ALTER FUNCTION app_claim_email(integer,integer) RENAME TO app_claim_email_with_limit;
REVOKE ALL ON FUNCTION app_claim_email_with_limit(integer,integer)
  FROM PUBLIC, protaxfiler_app, protaxfiler_ops, protaxfiler_backup, protaxfiler_worker;

CREATE FUNCTION app_claim_email(p_lease_seconds integer,p_daily_limit integer)
RETURNS TABLE(
  id uuid,recipient text,template text,title text,link text,attempts integer,reclaimed boolean,
  first_attempt_at timestamptz,provider_message_id text,attempt_id bigint
)
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT claim.id,claim.recipient,claim.template,claim.title,claim.link,claim.attempts,claim.reclaimed,
    claim.first_attempt_at,claim.provider_message_id,claim.attempt_id
  FROM public.app_claim_email_with_limit(p_lease_seconds,p_daily_limit) AS claim
$$;
ALTER FUNCTION app_claim_email(integer,integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_claim_email(integer,integer) FROM PUBLIC, protaxfiler_app, protaxfiler_ops, protaxfiler_backup;
GRANT EXECUTE ON FUNCTION app_claim_email(integer,integer) TO protaxfiler_worker;

CREATE FUNCTION app_claim_email(p_lease_seconds integer)
RETURNS TABLE(id uuid,recipient text,template text,title text,link text,attempts integer,reclaimed boolean)
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT claim.id,claim.recipient,claim.template,claim.title,claim.link,claim.attempts,claim.reclaimed
  FROM public.app_claim_email_with_limit(p_lease_seconds,0) AS claim
$$;
ALTER FUNCTION app_claim_email(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_claim_email(integer) FROM PUBLIC, protaxfiler_app, protaxfiler_ops, protaxfiler_backup;
GRANT EXECUTE ON FUNCTION app_claim_email(integer) TO protaxfiler_worker;
