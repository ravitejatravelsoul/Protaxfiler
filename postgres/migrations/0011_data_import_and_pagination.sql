-- Phase 5A.6: SQLite data import history, imported-account activation and list pagination.

-- Imported accounts ---------------------------------------------------------------

-- Set only by the import utility. The account has no usable password and an unverified
-- address until its owner completes a password-setup link sent to that address.
ALTER TABLE users ADD COLUMN activation_required boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION app_complete_password_reset(p_token_hash text,p_password_hash text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE account_id uuid;
DECLARE activated boolean;
BEGIN
  -- Deleting first makes the token single-use even under concurrent requests.
  DELETE FROM public.password_resets r
    WHERE r.token_hash=p_token_hash AND r.expires_at>extract(epoch FROM now())::bigint
    RETURNING r.user_id INTO account_id;
  IF account_id IS NULL THEN RETURN false; END IF;
  SELECT u.activation_required INTO activated FROM public.users u WHERE u.id=account_id AND u.is_active FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.users SET password_hash=p_password_hash,
      -- Completing the link proves control of the address.
      email_verified_at=CASE WHEN activation_required THEN now() ELSE email_verified_at END,
      activation_required=false
    WHERE id=account_id;
  UPDATE public.auth_sessions SET revoked_at=now() WHERE user_id=account_id AND revoked_at IS NULL;
  INSERT INTO public.audit_logs(actor_id,action,target_id)
    VALUES(account_id,CASE WHEN activated THEN 'account.imported_identity_activated' ELSE 'account.password_reset_completed' END,account_id::text);
  RETURN true;
END
$$;

-- Legacy referral campaigns -------------------------------------------------------

-- SQLite mode offered "application completed". No PostgreSQL workflow reaches a
-- completed filing, so such a campaign is kept as history and can never be enabled.
ALTER TABLE referral_campaigns DROP CONSTRAINT referral_campaigns_qualifying_event_check;
ALTER TABLE referral_campaigns ADD CONSTRAINT referral_campaigns_qualifying_event_check
  CHECK (qualifying_event IN ('account_verified','return_acknowledged','invoice_paid','application_completed'));
ALTER TABLE referral_campaigns ADD CONSTRAINT referral_campaigns_legacy_disabled
  CHECK (qualifying_event<>'application_completed' OR NOT enabled);

-- Import history (administrator connection only) ----------------------------------

CREATE TABLE import_batches (
  id uuid PRIMARY KEY,
  dataset text NOT NULL,
  source_sha256 text NOT NULL,
  status text NOT NULL CHECK (status IN ('completed','failed')),
  operator_id uuid NOT NULL REFERENCES users(id),
  report jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- One successful import per dataset name and per source file.
CREATE UNIQUE INDEX import_batches_dataset_once ON import_batches(dataset) WHERE status='completed';
CREATE UNIQUE INDEX import_batches_source_once ON import_batches(source_sha256) WHERE status='completed';

CREATE TABLE import_id_map (
  batch_id uuid NOT NULL REFERENCES import_batches(id),
  source_table text NOT NULL,
  legacy_id text NOT NULL,
  target_id text NOT NULL,
  PRIMARY KEY (batch_id,source_table,legacy_id)
);

ALTER TABLE import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_batches FORCE ROW LEVEL SECURITY;
ALTER TABLE import_id_map ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_id_map FORCE ROW LEVEL SECURITY;
REVOKE ALL ON import_batches,import_id_map FROM PUBLIC, protaxfiler_app;

-- Paged audit history ---------------------------------------------------------------

CREATE FUNCTION app_audit_page(p_action text,p_actor text,p_from date,p_to date,p_limit integer,p_offset integer,p_ascending boolean)
RETURNS TABLE(id bigint,actor_id uuid,actor_name text,action text,target_id text,created_at timestamptz,total bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public.app_require_admin();
  RETURN QUERY
    WITH matches AS (
      SELECT l.id,l.actor_id,COALESCE(u.name,'Public visitor or system') AS actor_name,l.action,l.target_id,l.created_at
      FROM public.audit_logs l LEFT JOIN public.users u ON u.id=l.actor_id
      WHERE (p_action='' OR starts_with(l.action,p_action))
        AND (p_actor='' OR strpos(lower(u.name),lower(p_actor))>0)
        AND (p_from IS NULL OR l.created_at>=p_from)
        AND (p_to IS NULL OR l.created_at<p_to+1)
    ), counted AS (SELECT count(*) AS total FROM matches)
    -- The total is returned even for a page past the end (as one row with a null id).
    SELECT page.id,page.actor_id,page.actor_name,page.action,page.target_id,page.created_at,counted.total
    FROM counted LEFT JOIN (
      SELECT m.* FROM matches m
      ORDER BY CASE WHEN p_ascending THEN m.id END ASC,CASE WHEN NOT p_ascending THEN m.id END DESC
      LIMIT least(greatest(p_limit,1),100) OFFSET greatest(p_offset,0)
    ) page ON true
    ORDER BY CASE WHEN p_ascending THEN page.id END ASC,CASE WHEN NOT p_ascending THEN page.id END DESC;
END
$$;
ALTER FUNCTION app_audit_page(text,text,date,date,integer,integer,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_audit_page(text,text,date,date,integer,integer,boolean) FROM PUBLIC, protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_audit_page(text,text,date,date,integer,integer,boolean) TO protaxfiler_app;

-- Indexes for the paged lists -------------------------------------------------------

CREATE INDEX users_role_created_idx ON users(role,created_at DESC,id);
CREATE INDEX applications_updated_idx ON applications(updated_at DESC,id);
CREATE INDEX leads_created_idx ON leads(created_at DESC,id);
CREATE INDEX invoices_created_idx ON invoices(created_at DESC,id);
CREATE INDEX referrals_created_idx ON referrals(created_at DESC,id);
CREATE INDEX support_requests_created_idx ON support_requests(created_at DESC,id);
CREATE INDEX user_notifications_page_idx ON user_notifications(user_id,created_at DESC,id);
CREATE INDEX audit_logs_action_idx ON audit_logs(action text_pattern_ops,id DESC);
