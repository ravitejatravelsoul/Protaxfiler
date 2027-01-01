-- Commercial invoice metadata. Sequence values are non-reusable; existing invoices
-- receive numbers without changing their ledger entries.
CREATE SEQUENCE invoice_number_seq;
ALTER TABLE invoices ADD COLUMN invoice_number text;
UPDATE invoices
SET invoice_number='PTF-'||to_char(created_at,'YYYY')||'-'||lpad(nextval('invoice_number_seq')::text,6,'0');
ALTER TABLE invoices ALTER COLUMN invoice_number SET DEFAULT
  ('PTF-'||to_char(CURRENT_DATE,'YYYY')||'-'||lpad(nextval('invoice_number_seq')::text,6,'0'));
ALTER TABLE invoices ALTER COLUMN invoice_number SET NOT NULL;
ALTER TABLE invoices ADD CONSTRAINT invoices_invoice_number_unique UNIQUE(invoice_number);
ALTER TABLE invoices ADD COLUMN issue_date date NOT NULL DEFAULT CURRENT_DATE;
ALTER TABLE invoices ADD COLUMN due_date date;
ALTER TABLE invoices ADD CONSTRAINT invoices_due_after_issue CHECK (due_date IS NULL OR due_date>=issue_date);

ALTER TABLE company_settings
  ADD COLUMN legal_name text NOT NULL DEFAULT '',
  ADD COLUMN business_address text NOT NULL DEFAULT '',
  ADD COLUMN website_url text NOT NULL DEFAULT '',
  ADD COLUMN payment_instructions text NOT NULL DEFAULT '';

ALTER TABLE referral_campaigns
  ADD COLUMN starts_on date,
  ADD COLUMN ends_on date,
  ADD CONSTRAINT referral_campaign_dates_valid CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on>=starts_on);

CREATE TABLE financial_step_up_grants (
  session_hash text PRIMARY KEY REFERENCES auth_sessions(token_hash) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL
);
ALTER TABLE financial_step_up_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE financial_step_up_grants FORCE ROW LEVEL SECURITY;
REVOKE ALL ON financial_step_up_grants FROM PUBLIC, protaxfiler_app;
CREATE POLICY migration_data_access ON financial_step_up_grants
  FOR ALL TO postgres USING (true) WITH CHECK (true);
CREATE POLICY backup_read_all ON financial_step_up_grants
  FOR SELECT TO protaxfiler_backup USING (true);

CREATE TABLE external_payment_reports (
  id uuid PRIMARY KEY,
  invoice_id uuid NOT NULL REFERENCES invoices(id),
  customer_id uuid NOT NULL REFERENCES users(id),
  payment_method text NOT NULL CHECK (payment_method IN ('zelle','ach')),
  amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 100000000),
  received_on date NOT NULL CHECK (received_on<=CURRENT_DATE),
  transaction_reference text NOT NULL CHECK (length(btrim(transaction_reference)) BETWEEN 1 AND 120),
  reference_key text GENERATED ALWAYS AS (lower(btrim(transaction_reference))) STORED,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','rejected','reversed')),
  request_key uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  verified_by uuid REFERENCES users(id),
  verified_at timestamptz,
  rejected_by uuid REFERENCES users(id),
  rejected_at timestamptz,
  resolution_note text CHECK (resolution_note IS NULL OR length(resolution_note)<=500),
  reversal_reason text CHECK (reversal_reason IS NULL OR length(reversal_reason) BETWEEN 1 AND 500),
  reversed_by uuid REFERENCES users(id),
  reversed_at timestamptz,
  UNIQUE(payment_method,reference_key),
  CHECK ((status='verified')=(verified_by IS NOT NULL AND verified_at IS NOT NULL)
    OR status='reversed' AND verified_by IS NOT NULL AND verified_at IS NOT NULL),
  CHECK ((status='rejected')=(rejected_by IS NOT NULL AND rejected_at IS NOT NULL)),
  CHECK ((status='reversed')=(reversed_by IS NOT NULL AND reversed_at IS NOT NULL AND reversal_reason IS NOT NULL))
);
CREATE INDEX external_payment_reports_invoice_idx ON external_payment_reports(invoice_id,created_at DESC);
CREATE INDEX external_payment_reports_status_idx ON external_payment_reports(status,created_at);
ALTER TABLE external_payment_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE external_payment_reports FORCE ROW LEVEL SECURITY;
REVOKE ALL ON external_payment_reports FROM PUBLIC, protaxfiler_app;
GRANT SELECT ON external_payment_reports TO protaxfiler_app;
CREATE POLICY external_payment_reports_select ON external_payment_reports FOR SELECT USING (
  app_actor_role() IN ('administrator','super_administrator')
  OR (app_actor_role()='customer' AND customer_id=app_actor_id())
);
CREATE POLICY backup_read_all ON external_payment_reports FOR SELECT TO protaxfiler_backup USING (true);

CREATE TABLE external_filing_milestones (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  milestone text NOT NULL CHECK (milestone IN ('authorization_recorded','submitted','accepted','rejected','completed')),
  occurred_on date NOT NULL CHECK (occurred_on<=CURRENT_DATE),
  authorization_source text NOT NULL DEFAULT '' CHECK (authorization_source IN ('','signed_form_received','external_software_record','other')),
  external_reference text NOT NULL DEFAULT '' CHECK (length(external_reference)<=120),
  internal_note text NOT NULL DEFAULT '' CHECK (length(internal_note)<=500),
  recorded_by uuid NOT NULL REFERENCES users(id),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((milestone='authorization_recorded')=(authorization_source<>''))
);
CREATE INDEX external_filing_milestones_application_idx
  ON external_filing_milestones(application_id,occurred_on DESC,recorded_at DESC);
ALTER TABLE external_filing_milestones ENABLE ROW LEVEL SECURITY;
ALTER TABLE external_filing_milestones FORCE ROW LEVEL SECURITY;
REVOKE ALL ON external_filing_milestones FROM PUBLIC, protaxfiler_app;
GRANT SELECT ON external_filing_milestones TO protaxfiler_app;
CREATE POLICY external_filing_milestones_select ON external_filing_milestones FOR SELECT USING (
  app_filing_relation(application_id) IN ('preparer','reviewer','admin')
);
CREATE POLICY backup_read_all ON external_filing_milestones FOR SELECT TO protaxfiler_backup USING (true);

CREATE FUNCTION app_require_financial_step_up(p_session_hash text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
BEGIN
  IF actor IS NULL OR public.app_actor_role() NOT IN ('administrator','super_administrator')
    OR NOT public.app_has_session(actor,p_session_hash,false) THEN
    RAISE EXCEPTION 'An active administrator session is required.' USING ERRCODE='PT403';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.financial_step_up_grants g
      WHERE g.session_hash=p_session_hash AND g.user_id=actor AND g.expires_at>clock_timestamp()) THEN
    RAISE EXCEPTION 'Verify your authenticator before this financial change.' USING ERRCODE='PT428';
  END IF;
END
$$;

CREATE FUNCTION app_grant_financial_step_up(p_totp_step bigint,p_session_hash text)
RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
DECLARE until_time timestamptz := clock_timestamp()+interval '5 minutes';
BEGIN
  IF actor IS NULL OR public.app_actor_role() NOT IN ('administrator','super_administrator')
    OR NOT public.app_has_session(actor,p_session_hash,false) THEN
    RAISE EXCEPTION 'An active administrator session is required.' USING ERRCODE='PT403';
  END IF;
  IF NOT public.app_claim_totp_step(actor,p_totp_step) THEN RETURN NULL; END IF;
  INSERT INTO public.financial_step_up_grants(session_hash,user_id,expires_at)
    VALUES(p_session_hash,actor,until_time)
    ON CONFLICT(session_hash) DO UPDATE SET granted_at=clock_timestamp(),expires_at=EXCLUDED.expires_at;
  INSERT INTO public.audit_logs(actor_id,action,target_id)
    VALUES(actor,'security.financial_step_up_granted',actor::text);
  RETURN until_time;
END
$$;

CREATE FUNCTION app_create_invoice_commercial(
  p_id uuid,p_customer uuid,p_application uuid,p_description text,p_amount bigint,p_issue_date date,p_due_date date,
  p_session_hash text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
DECLARE existing public.invoices%ROWTYPE;
BEGIN
  PERFORM public.app_require_financial_step_up(p_session_hash);
  IF p_issue_date IS NULL OR p_issue_date>CURRENT_DATE OR (p_due_date IS NOT NULL AND p_due_date<p_issue_date) THEN
    RAISE EXCEPTION 'Enter valid invoice issue and due dates.' USING ERRCODE='PT400';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('invoice:'||p_id::text,0));
  SELECT * INTO existing FROM public.invoices WHERE id=p_id FOR UPDATE;
  IF existing.id IS NOT NULL THEN
    IF existing.customer_id=p_customer AND public.app_entry_replayed(p_id,p_id,'charge',p_amount) THEN RETURN; END IF;
    RAISE EXCEPTION 'This request identifier was already used for a different invoice.' USING ERRCODE='PT409';
  END IF;
  PERFORM public.app_create_invoice(p_id,p_customer,p_application,p_description,p_amount);
  UPDATE public.invoices SET issue_date=p_issue_date,due_date=p_due_date WHERE id=p_id;
END
$$;

CREATE FUNCTION app_adjust_invoice_commercial(
  p_key uuid,p_invoice uuid,p_kind text,p_amount bigint,p_description text,p_session_hash text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public.app_require_financial_step_up(p_session_hash);
  PERFORM public.app_adjust_invoice(p_key,p_invoice,p_kind,p_amount,p_description);
END
$$;

CREATE FUNCTION app_cancel_invoice_commercial(p_invoice uuid,p_reason text,p_session_hash text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
BEGIN
  PERFORM public.app_require_financial_step_up(p_session_hash);
  PERFORM public.app_cancel_invoice(p_invoice,p_reason);
  UPDATE public.external_payment_reports SET status='rejected',rejected_by=actor,rejected_at=clock_timestamp(),
    resolution_note='Invoice cancelled before payment verification.'
    WHERE invoice_id=p_invoice AND status='pending';
  UPDATE public.external_payment_reports SET status='reversed',reversal_reason=btrim(p_reason),
    reversed_by=actor,reversed_at=clock_timestamp()
    WHERE invoice_id=p_invoice AND status='verified';
END
$$;

CREATE FUNCTION app_save_commercial_settings(
  p_display_name text,p_support_email text,p_support_phone text,p_legal_name text,
  p_business_address text,p_website_url text,p_payment_instructions text,p_session_hash text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
BEGIN
  PERFORM public.app_require_financial_step_up(p_session_hash);
  IF length(btrim(COALESCE(p_display_name,''))) NOT BETWEEN 1 AND 120
    OR length(p_support_email)>254 OR length(p_support_phone)>40 OR length(p_legal_name)>160
    OR length(p_business_address)>500 OR length(p_website_url)>254 OR length(p_payment_instructions)>2000
    OR (p_support_email<>'' AND p_support_email !~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')
    OR (p_website_url<>'' AND p_website_url !~* '^https://[^[:space:]]+$') THEN
    RAISE EXCEPTION 'Check the company settings.' USING ERRCODE='PT400';
  END IF;
  UPDATE public.company_settings SET
    display_name=btrim(p_display_name),support_email=btrim(p_support_email),support_phone=btrim(p_support_phone),
    legal_name=btrim(p_legal_name),business_address=btrim(p_business_address),website_url=btrim(p_website_url),
    payment_instructions=btrim(p_payment_instructions),updated_by=actor,updated_at=now();
  PERFORM public.app_audit_event('content.commercial_settings_saved',NULL,'{}'::jsonb);
END
$$;

CREATE FUNCTION app_report_external_payment(
  p_id uuid,p_request_key uuid,p_invoice uuid,p_method text,p_amount bigint,p_received_on date,
  p_reference text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
DECLARE invoice public.invoices%ROWTYPE;
DECLARE existing public.external_payment_reports%ROWTYPE;
BEGIN
  IF actor IS NULL OR public.app_actor_role()<>'customer' THEN
    RAISE EXCEPTION 'Sign in as the invoice customer to report a payment.' USING ERRCODE='PT403';
  END IF;
  IF p_method NOT IN ('zelle','ach') OR p_amount IS NULL OR p_amount<=0
    OR p_received_on IS NULL OR p_received_on>CURRENT_DATE
    OR length(btrim(COALESCE(p_reference,''))) NOT BETWEEN 1 AND 120
    OR btrim(p_reference) !~ '^[A-Za-z0-9][A-Za-z0-9 ._:/-]{0,119}$'
    OR btrim(p_reference) ~ '([0-9][ -]?){12,18}[0-9]|[0-9]{3}-?[0-9]{2}-?[0-9]{4}|[0-9]{2}-[0-9]{7}' THEN
    RAISE EXCEPTION 'Enter a valid payment method, date, amount and non-sensitive reference.' USING ERRCODE='PT400';
  END IF;
  SELECT * INTO existing FROM public.external_payment_reports WHERE request_key=p_request_key;
  IF existing.id IS NOT NULL THEN
    IF existing.invoice_id=p_invoice AND existing.customer_id=actor AND existing.payment_method=p_method
      AND existing.amount_cents=p_amount AND existing.received_on=p_received_on
      AND existing.reference_key=lower(btrim(p_reference)) THEN RETURN; END IF;
    RAISE EXCEPTION 'This request identifier was already used.' USING ERRCODE='PT409';
  END IF;
  invoice := public.app_open_invoice(p_invoice);
  IF invoice.customer_id<>actor OR invoice.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invoice not found or unavailable.' USING ERRCODE='PT404';
  END IF;
  IF p_amount>public.app_invoice_balance(p_invoice) THEN
    RAISE EXCEPTION 'The reported payment is larger than the current outstanding balance.' USING ERRCODE='PT409';
  END IF;
  BEGIN
    INSERT INTO public.external_payment_reports(id,invoice_id,customer_id,payment_method,amount_cents,received_on,
      transaction_reference,request_key)
    VALUES(p_id,p_invoice,actor,p_method,p_amount,p_received_on,btrim(p_reference),p_request_key);
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'This payment reference has already been reported.' USING ERRCODE='PT409';
  END;
  PERFORM public.app_audit_event('invoice.external_payment_reported',p_invoice::text,
    jsonb_build_object('amountCents',p_amount,'method',p_method));
  PERFORM public.app_notify(actor,'billing','Payment report received',
    'Your payment report is awaiting staff verification. This does not mark the invoice as paid.',
    '/payments','payment-report:'||p_id);
END
$$;

CREATE FUNCTION app_resolve_external_payment(p_report uuid,p_decision text,p_reason text,p_session_hash text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
DECLARE item public.external_payment_reports%ROWTYPE;
BEGIN
  PERFORM public.app_require_financial_step_up(p_session_hash);
  SELECT * INTO item FROM public.external_payment_reports WHERE id=p_report FOR UPDATE;
  IF item.id IS NULL THEN RAISE EXCEPTION 'Payment report not found.' USING ERRCODE='PT404'; END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('verify','reject') THEN
    RAISE EXCEPTION 'Choose verify or reject.' USING ERRCODE='PT400';
  END IF;
  IF item.status='verified' AND p_decision='verify' THEN RETURN; END IF;
  IF item.status='rejected' AND p_decision='reject' THEN RETURN; END IF;
  IF item.status<>'pending' OR p_decision NOT IN ('verify','reject') THEN
    RAISE EXCEPTION 'This payment report cannot be resolved in its current state.' USING ERRCODE='PT409';
  END IF;
  IF p_decision='verify' THEN
    PERFORM public.app_open_invoice(item.invoice_id);
    IF item.amount_cents>public.app_invoice_balance(item.invoice_id) THEN
      RAISE EXCEPTION 'The verified payment exceeds the remaining invoice balance.' USING ERRCODE='PT409';
    END IF;
    INSERT INTO public.invoice_entries(id,invoice_id,kind,amount_cents,description,idempotency_key,created_by)
      VALUES(gen_random_uuid(),item.invoice_id,'payment',-item.amount_cents,
        'Verified external payment ('||upper(item.payment_method)||')','external-payment:'||item.id,actor);
    UPDATE public.external_payment_reports SET status='verified',verified_by=actor,verified_at=clock_timestamp()
      WHERE id=p_report;
    PERFORM public.app_audit_event('invoice.external_payment_verified',item.invoice_id::text,
      jsonb_build_object('amountCents',item.amount_cents,'method',item.payment_method));
    PERFORM public.app_notify(item.customer_id,'billing','Payment verified',
      'A staff member verified your external payment. A receipt is available in your invoice history.',
      '/payments','payment-verified:'||item.id);
  ELSE
    IF length(btrim(COALESCE(p_reason,''))) NOT BETWEEN 1 AND 500 THEN
      RAISE EXCEPTION 'A reason is required to reject a payment report.' USING ERRCODE='PT400';
    END IF;
    UPDATE public.external_payment_reports SET status='rejected',rejected_by=actor,rejected_at=clock_timestamp(),
      resolution_note=btrim(p_reason)
      WHERE id=p_report;
    PERFORM public.app_audit_event('invoice.external_payment_rejected',item.invoice_id::text,'{}'::jsonb);
    PERFORM public.app_notify(item.customer_id,'billing','Payment report needs attention',
      'Your payment report was not verified. Contact support if you believe this is incorrect.',
      '/payments','payment-rejected:'||item.id);
  END IF;
END
$$;

CREATE FUNCTION app_reverse_external_payment(p_report uuid,p_reason text,p_session_hash text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
DECLARE item public.external_payment_reports%ROWTYPE;
BEGIN
  PERFORM public.app_require_financial_step_up(p_session_hash);
  IF length(btrim(COALESCE(p_reason,''))) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'A reason is required to reverse a verified payment.' USING ERRCODE='PT400';
  END IF;
  SELECT * INTO item FROM public.external_payment_reports WHERE id=p_report FOR UPDATE;
  IF item.id IS NULL THEN RAISE EXCEPTION 'Payment report not found.' USING ERRCODE='PT404'; END IF;
  IF item.status='reversed' THEN RETURN; END IF;
  IF item.status<>'verified' THEN RAISE EXCEPTION 'Only a verified payment can be reversed.' USING ERRCODE='PT409'; END IF;
  INSERT INTO public.invoice_entries(id,invoice_id,kind,amount_cents,description,idempotency_key,created_by)
    VALUES(gen_random_uuid(),item.invoice_id,'payment_reversal',item.amount_cents,
      'Reversal of verified external payment ('||upper(item.payment_method)||')','external-payment:'||item.id||':reversal',actor);
  UPDATE public.external_payment_reports SET status='reversed',reversal_reason=btrim(p_reason),
    reversed_by=actor,reversed_at=clock_timestamp() WHERE id=p_report;
  PERFORM public.app_audit_event('invoice.external_payment_reversed',item.invoice_id::text,
    jsonb_build_object('amountCents',item.amount_cents,'method',item.payment_method));
  PERFORM public.app_notify(item.customer_id,'billing','Payment corrected',
    'A previously verified external payment was reversed. Review your invoice balance or contact support.',
    '/payments','payment-reversed:'||item.id);
END
$$;

CREATE FUNCTION app_create_campaign_commercial(
  p_id uuid,p_name text,p_terms text,p_reward_type text,p_reward_value integer,p_event text,p_max integer,
  p_enabled boolean,p_starts_on date,p_ends_on date
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
BEGIN
  IF p_starts_on IS NOT NULL AND p_ends_on IS NOT NULL AND p_ends_on<p_starts_on THEN
    RAISE EXCEPTION 'Campaign end date must be on or after its start date.' USING ERRCODE='PT400';
  END IF;
  INSERT INTO public.referral_campaigns(id,name,terms,reward_type,reward_value,qualifying_event,max_rewards,enabled,
    created_by,starts_on,ends_on)
  VALUES(p_id,p_name,p_terms,p_reward_type,p_reward_value,p_event,p_max,p_enabled,actor,p_starts_on,p_ends_on);
  PERFORM public.app_audit_event('referral.campaign_created',p_id::text,
    jsonb_build_object('enabled',p_enabled,'rewardType',p_reward_type,'rewardValue',p_reward_value,'event',p_event));
END
$$;

CREATE FUNCTION app_record_external_filing_milestone(
  p_application uuid,p_milestone text,p_occurred_on date,p_authorization_source text,p_reference text,p_note text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
DECLARE relation text := public.app_filing_relation(p_application);
DECLARE filing_status text;
DECLARE latest_authorization date;
DECLARE latest_submission date;
DECLARE latest_decision date;
DECLARE latest_acceptance date;
DECLARE latest_submission_at timestamptz;
DECLARE latest_decision_at timestamptz;
DECLARE latest_decision_milestone text;
DECLARE latest_acceptance_at timestamptz;
BEGIN
  IF relation NOT IN ('preparer','admin') THEN
    RAISE EXCEPTION 'Only the assigned preparer or an administrator can record external filing milestones.' USING ERRCODE='PT403';
  END IF;
  SELECT status INTO filing_status FROM public.applications WHERE id=p_application FOR UPDATE;
  IF filing_status IS NULL THEN RAISE EXCEPTION 'Filing not found.' USING ERRCODE='PT404'; END IF;
  IF filing_status IN ('Cancelled','Completed') THEN
    RAISE EXCEPTION 'External filing milestones cannot be changed for a closed filing.' USING ERRCODE='PT409';
  END IF;
  IF p_milestone IS NULL OR p_milestone NOT IN ('authorization_recorded','submitted','accepted','rejected','completed')
    OR p_occurred_on IS NULL OR p_occurred_on>CURRENT_DATE
    OR length(COALESCE(p_reference,''))>120 OR length(COALESCE(p_note,''))>500
    OR (COALESCE(p_reference,'')<>'' AND btrim(p_reference) !~ '^[A-Za-z0-9][A-Za-z0-9 ._:/-]{0,119}$')
    OR COALESCE(p_reference,'') ~ '([0-9][ -]?){12,18}[0-9]|[0-9]{3}-?[0-9]{2}-?[0-9]{4}|[0-9]{2}-[0-9]{7}'
    OR COALESCE(p_note,'') ~ '[0-9]{3}-?[0-9]{2}-?[0-9]{4}|[0-9]{2}-[0-9]{7}|([0-9][ -]?){12,18}[0-9]' THEN
    RAISE EXCEPTION 'Enter a valid date, permitted reference and non-sensitive internal note.' USING ERRCODE='PT400';
  END IF;
  IF p_milestone='authorization_recorded' THEN
    IF filing_status<>'Customer Acknowledged Review'
      OR p_authorization_source IS NULL
      OR p_authorization_source NOT IN ('signed_form_received','external_software_record','other') THEN
      RAISE EXCEPTION 'Record external authorization only after customer review and identify the external evidence source.' USING ERRCODE='PT409';
    END IF;
  ELSIF COALESCE(p_authorization_source,'')<>'' THEN
    RAISE EXCEPTION 'Authorization evidence source is only valid for an authorization milestone.' USING ERRCODE='PT400';
  END IF;

  SELECT occurred_on INTO latest_authorization FROM public.external_filing_milestones
    WHERE application_id=p_application AND milestone='authorization_recorded'
    ORDER BY occurred_on DESC,recorded_at DESC LIMIT 1;
  SELECT occurred_on,recorded_at INTO latest_submission,latest_submission_at FROM public.external_filing_milestones
    WHERE application_id=p_application AND milestone='submitted'
    ORDER BY occurred_on DESC,recorded_at DESC LIMIT 1;
  SELECT occurred_on,recorded_at,milestone INTO latest_decision,latest_decision_at,latest_decision_milestone FROM public.external_filing_milestones
    WHERE application_id=p_application AND milestone IN ('accepted','rejected')
    ORDER BY occurred_on DESC,recorded_at DESC LIMIT 1;
  SELECT occurred_on,recorded_at INTO latest_acceptance,latest_acceptance_at FROM public.external_filing_milestones
    WHERE application_id=p_application AND milestone='accepted'
    ORDER BY occurred_on DESC,recorded_at DESC LIMIT 1;

  IF p_milestone='submitted' AND (
    latest_authorization IS NULL OR latest_authorization>p_occurred_on
    OR (latest_submission_at IS NOT NULL AND (latest_decision_at IS NULL OR latest_decision_at<=latest_submission_at))
    OR (latest_decision_at>latest_submission_at AND latest_decision>p_occurred_on)
  ) THEN
    RAISE EXCEPTION 'Record an external authorization before each distinct submission; a later rejection must be followed by a new submission.' USING ERRCODE='PT409';
  END IF;
  IF p_milestone IN ('accepted','rejected') AND (
    latest_submission IS NULL OR latest_submission>p_occurred_on
    OR (latest_decision_at IS NOT NULL AND latest_decision_at>=latest_submission_at)
  ) THEN
    RAISE EXCEPTION 'A verified acceptance or rejection requires a newer recorded external submission.' USING ERRCODE='PT409';
  END IF;
  IF p_milestone='completed' AND (
    filing_status<>'Customer Acknowledged Review' OR latest_acceptance IS NULL
    OR latest_acceptance>p_occurred_on OR latest_decision_milestone<>'accepted'
    OR latest_acceptance_at IS DISTINCT FROM latest_decision_at
  ) THEN
    RAISE EXCEPTION 'Mark the filing complete only after a currently accepted external filing.' USING ERRCODE='PT409';
  END IF;

  INSERT INTO public.external_filing_milestones(id,application_id,milestone,occurred_on,authorization_source,
    external_reference,internal_note,recorded_by)
  VALUES(gen_random_uuid(),p_application,p_milestone,p_occurred_on,COALESCE(p_authorization_source,''),
    btrim(COALESCE(p_reference,'')),btrim(COALESCE(p_note,'')),actor);
  PERFORM public.app_record_filing_event(p_application,'external_filing.milestone',NULL,NULL,
    jsonb_build_object('milestone',p_milestone,'occurredOn',p_occurred_on),p_application::text);
  IF p_milestone='completed' THEN
    PERFORM public.app_transition_filing(p_application,'Completed','External acceptance was verified by authorized staff.');
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION app_transition_targets(p_application_id uuid)
RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE relation text := public.app_filing_relation(p_application_id);
DECLARE current_status text;
DECLARE held_from text;
DECLARE targets text[] := ARRAY[]::text[];
BEGIN
  SELECT a.status INTO current_status FROM public.applications a WHERE a.id=p_application_id;
  IF relation='reviewer' THEN
    IF current_status='Ready for Quality Review' THEN targets := ARRAY['In Quality Review']; END IF;
  ELSIF relation IN ('preparer','admin') THEN
    IF current_status='On Hold' THEN
      SELECT e.from_status INTO held_from FROM public.application_events e
        WHERE e.application_id=p_application_id AND e.event_type='filing.status_changed' AND e.to_status='On Hold'
        ORDER BY e.created_at DESC LIMIT 1;
      IF held_from IS NOT NULL THEN targets := ARRAY[held_from]; END IF;
    ELSE
      targets := CASE current_status
        WHEN 'Submitted' THEN ARRAY['In Preparation','On Hold']
        WHEN 'In Preparation' THEN ARRAY['Awaiting Customer Documents','On Hold']
        WHEN 'Awaiting Customer Documents' THEN ARRAY['In Preparation','On Hold']
        WHEN 'Needs Preparation Changes' THEN ARRAY['In Preparation','On Hold']
        WHEN 'Ready for Customer Review' THEN ARRAY['In Preparation']
        ELSE ARRAY[]::text[] END;
      IF relation='preparer' AND current_status='In Preparation' THEN
        targets := targets || 'Ready for Quality Review'::text;
      END IF;
    END IF;
    IF relation='admin' AND current_status NOT IN ('Cancelled','Completed','Customer Acknowledged Review') THEN
      targets := targets || 'Cancelled'::text;
    END IF;
    IF relation='admin' AND current_status='Customer Acknowledged Review'
      AND EXISTS (SELECT 1 FROM public.external_filing_milestones m
        WHERE m.application_id=p_application_id AND m.milestone='completed'
          AND EXISTS (SELECT 1 FROM public.external_filing_milestones accepted
            WHERE accepted.application_id=p_application_id AND accepted.milestone='accepted'
              AND accepted.recorded_at=(SELECT max(decision.recorded_at)
                FROM public.external_filing_milestones decision
                WHERE decision.application_id=p_application_id AND decision.milestone IN ('accepted','rejected'))))
    THEN targets := ARRAY['Completed']; END IF;
  END IF;
  RETURN targets;
END
$$;

DO $$
DECLARE fn regprocedure;
DECLARE helpers text[] := ARRAY['app_require_financial_step_up'];
DECLARE exposed text[] := ARRAY[
  'app_grant_financial_step_up','app_create_invoice_commercial','app_save_commercial_settings',
  'app_adjust_invoice_commercial','app_cancel_invoice_commercial',
  'app_report_external_payment','app_resolve_external_payment','app_reverse_external_payment',
  'app_create_campaign_commercial','app_set_campaign_enabled_commercial','app_record_external_filing_milestone'
];
BEGIN
  FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND (p.proname=ANY(helpers) OR p.proname=ANY(exposed) OR p.proname='app_transition_targets')
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres',fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, protaxfiler_app',fn);
  END LOOP;
  REVOKE ALL ON FUNCTION app_create_invoice(uuid,uuid,uuid,text,bigint) FROM PUBLIC, protaxfiler_app;
  REVOKE ALL ON FUNCTION app_adjust_invoice(uuid,uuid,text,bigint,text) FROM PUBLIC, protaxfiler_app;
  REVOKE ALL ON FUNCTION app_cancel_invoice(uuid,text) FROM PUBLIC, protaxfiler_app;
  FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname=ANY(exposed)
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO protaxfiler_app',fn);
  END LOOP;
  GRANT EXECUTE ON FUNCTION app_transition_targets(uuid) TO protaxfiler_app;
END
$$;
