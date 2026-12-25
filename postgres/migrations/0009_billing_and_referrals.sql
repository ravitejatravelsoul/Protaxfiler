-- Phase 5A.5: invoices, manual test payments, referral campaigns and credit ledger.
--
-- All money is integer minor units (cents). Ledgers are append-only: balances are
-- always the sum of entries, and corrections are new entries. No payment provider
-- is connected and nothing here moves money.

CREATE TABLE invoices (
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES users(id),
  customer_name text NOT NULL,
  application_id uuid REFERENCES applications(id),
  description text NOT NULL CHECK (length(description) BETWEEN 1 AND 240),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  cancelled_at timestamptz,
  cancel_reason text CHECK (cancel_reason IS NULL OR length(cancel_reason) BETWEEN 1 AND 500)
);
CREATE INDEX invoices_customer_idx ON invoices(customer_id,created_at DESC);

CREATE TABLE invoice_entries (
  id uuid PRIMARY KEY,
  invoice_id uuid NOT NULL REFERENCES invoices(id),
  kind text NOT NULL CHECK (kind IN ('charge','adjustment','discount','payment','credit_applied','payment_reversal','credit_reversal','cancellation')),
  amount_cents bigint NOT NULL CHECK (amount_cents<>0 AND abs(amount_cents)<=100000000),
  description text NOT NULL DEFAULT '' CHECK (length(description)<=240),
  idempotency_key text NOT NULL UNIQUE,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX invoice_entries_invoice_idx ON invoice_entries(invoice_id,created_at);

CREATE TABLE referral_campaigns (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  terms text NOT NULL CHECK (length(terms) BETWEEN 1 AND 2000),
  reward_type text NOT NULL CHECK (reward_type IN ('fixed','percentage')),
  -- Cents for fixed rewards, basis points for percentage rewards.
  reward_value integer NOT NULL CHECK (reward_value>0),
  qualifying_event text NOT NULL CHECK (qualifying_event IN ('account_verified','return_acknowledged','invoice_paid')),
  max_rewards integer CHECK (max_rewards IS NULL OR max_rewards>0),
  enabled boolean NOT NULL DEFAULT false,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (reward_type<>'percentage' OR reward_value<=10000),
  CHECK (reward_type<>'fixed' OR reward_value<=100000000)
);

CREATE TABLE referrals (
  id uuid PRIMARY KEY,
  campaign_id uuid NOT NULL REFERENCES referral_campaigns(id),
  referrer_id uuid NOT NULL REFERENCES users(id),
  referrer_name text NOT NULL,
  -- A person can be attributed to one referrer, once.
  referred_id uuid NOT NULL UNIQUE REFERENCES users(id),
  referred_name text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','qualified','approved','rejected','reversed')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  qualified_at timestamptz,
  decided_by uuid REFERENCES users(id),
  CHECK (referrer_id<>referred_id)
);

CREATE TABLE referral_ledger (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  referral_id uuid REFERENCES referrals(id),
  invoice_id uuid REFERENCES invoices(id),
  kind text NOT NULL CHECK (kind IN ('award','award_reversal','redemption','redemption_reversal')),
  amount_cents bigint NOT NULL CHECK (amount_cents<>0),
  note text NOT NULL DEFAULT '',
  idempotency_key text NOT NULL UNIQUE,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((kind IN ('award','redemption_reversal')) = (amount_cents>0))
);
CREATE INDEX referral_ledger_user_idx ON referral_ledger(user_id,created_at);

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['invoices','invoice_entries','referral_campaigns','referrals','referral_ledger']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',name);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, protaxfiler_app',name);
    EXECUTE format('GRANT SELECT ON %I TO protaxfiler_app',name);
  END LOOP;
END
$$;
GRANT SELECT (referral_code, created_at) ON users TO protaxfiler_app;

CREATE POLICY invoices_select ON invoices FOR SELECT USING (
  app_actor_role() IN ('administrator','super_administrator')
  OR (app_actor_role()='customer' AND customer_id=app_actor_id())
);
CREATE POLICY invoice_entries_select ON invoice_entries FOR SELECT
  USING (EXISTS (SELECT 1 FROM invoices i WHERE i.id=invoice_id));
CREATE POLICY referral_campaigns_admin ON referral_campaigns FOR SELECT
  USING (app_actor_role() IN ('administrator','super_administrator'));
CREATE POLICY referrals_select ON referrals FOR SELECT USING (
  app_actor_role() IN ('administrator','super_administrator')
  OR (app_actor_role()='customer' AND referrer_id=app_actor_id())
);
CREATE POLICY referral_ledger_select ON referral_ledger FOR SELECT USING (
  app_actor_role() IN ('administrator','super_administrator')
  OR (app_actor_role()='customer' AND user_id=app_actor_id())
);

-- Helpers --------------------------------------------------------------------------

CREATE FUNCTION app_invoice_balance(p_invoice uuid)
RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$ SELECT COALESCE(sum(amount_cents),0)::bigint FROM public.invoice_entries WHERE invoice_id=p_invoice $$;

-- Serialises every change to one customer's credit balance.
CREATE FUNCTION app_lock_credit(p_user uuid)
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('credit:'||p_user::text,0));
  RETURN (SELECT COALESCE(sum(l.amount_cents),0)::bigint FROM public.referral_ledger l WHERE l.user_id=p_user);
END
$$;

-- True when this request was already recorded, so a retry is a harmless no-op.
CREATE FUNCTION app_entry_replayed(p_key uuid,p_invoice uuid,p_kind text,p_amount bigint)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE existing public.invoice_entries%ROWTYPE;
BEGIN
  SELECT * INTO existing FROM public.invoice_entries e WHERE e.idempotency_key=p_key::text;
  IF existing.id IS NULL THEN RETURN false; END IF;
  IF existing.invoice_id<>p_invoice OR existing.kind<>p_kind OR existing.amount_cents<>p_amount THEN
    RAISE EXCEPTION 'This request identifier was already used for a different transaction.' USING ERRCODE='PT409';
  END IF;
  RETURN true;
END
$$;

CREATE FUNCTION app_open_invoice(p_invoice uuid)
RETURNS public.invoices
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE item public.invoices%ROWTYPE;
BEGIN
  SELECT * INTO item FROM public.invoices i WHERE i.id=p_invoice FOR UPDATE;
  IF item.id IS NULL OR NOT (public.app_actor_role() IN ('administrator','super_administrator')
      OR (public.app_actor_role()='customer' AND item.customer_id=public.app_actor_id())) THEN
    RAISE EXCEPTION 'Invoice not found.' USING ERRCODE='PT404';
  END IF;
  RETURN item;
END
$$;

-- Invoices --------------------------------------------------------------------------

CREATE FUNCTION app_create_invoice(p_id uuid,p_customer uuid,p_application uuid,p_description text,p_amount bigint)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
DECLARE name text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('invoice:'||p_id::text,0));
  IF EXISTS (SELECT 1 FROM public.invoices i WHERE i.id=p_id) THEN
    IF public.app_entry_replayed(p_id,p_id,'charge',p_amount)
      AND EXISTS (SELECT 1 FROM public.invoices i WHERE i.id=p_id AND i.customer_id=p_customer) THEN RETURN; END IF;
    RAISE EXCEPTION 'This request identifier was already used for a different transaction.' USING ERRCODE='PT409';
  END IF;
  SELECT u.name INTO name FROM public.users u WHERE u.id=p_customer AND u.role='customer';
  IF name IS NULL THEN RAISE EXCEPTION 'Choose a customer account.' USING ERRCODE='PT400'; END IF;
  IF p_application IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.applications a
      WHERE a.id=p_application AND a.customer_id=p_customer) THEN
    RAISE EXCEPTION 'That filing does not belong to this customer.' USING ERRCODE='PT400';
  END IF;
  IF p_amount IS NULL OR p_amount NOT BETWEEN 1 AND 100000000 THEN
    RAISE EXCEPTION 'Enter a service charge between $0.01 and $1,000,000.' USING ERRCODE='PT400';
  END IF;
  INSERT INTO public.invoices(id,customer_id,customer_name,application_id,description,created_by)
  VALUES(p_id,p_customer,name,p_application,p_description,actor);
  INSERT INTO public.invoice_entries(id,invoice_id,kind,amount_cents,description,idempotency_key,created_by)
  VALUES(gen_random_uuid(),p_id,'charge',p_amount,p_description,p_id::text,actor);
  PERFORM public.app_audit_event('invoice.created',p_id::text,jsonb_build_object('amountCents',p_amount));
  PERFORM public.app_notify(p_customer,'billing','New invoice','An invoice was added to your account.','/payments','invoice:'||p_id);
END
$$;

-- A service charge or signed adjustment, or a discount (entered as a positive amount).
CREATE FUNCTION app_adjust_invoice(p_key uuid,p_invoice uuid,p_kind text,p_amount bigint,p_description text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
DECLARE item public.invoices%ROWTYPE := public.app_open_invoice(p_invoice);
DECLARE signed bigint;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('charge','adjustment','discount') OR p_amount IS NULL OR p_amount=0
    OR (p_kind<>'adjustment' AND p_amount<0) OR btrim(COALESCE(p_description,''))='' THEN
    RAISE EXCEPTION 'Enter a valid amount and description.' USING ERRCODE='PT400';
  END IF;
  signed := CASE WHEN p_kind='discount' THEN -p_amount ELSE p_amount END;
  IF public.app_entry_replayed(p_key,p_invoice,p_kind,signed) THEN RETURN; END IF;
  IF item.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'This invoice is cancelled.' USING ERRCODE='PT409'; END IF;
  IF public.app_invoice_balance(p_invoice)+signed<0 THEN
    RAISE EXCEPTION 'A reduction cannot exceed the outstanding balance.' USING ERRCODE='PT409';
  END IF;
  INSERT INTO public.invoice_entries(id,invoice_id,kind,amount_cents,description,idempotency_key,created_by)
  VALUES(gen_random_uuid(),p_invoice,p_kind,signed,btrim(p_description),p_key::text,actor);
  PERFORM public.app_audit_event('invoice.'||p_kind,p_invoice::text,jsonb_build_object('amountCents',signed));
  PERFORM public.app_notify(item.customer_id,'billing','Invoice updated','An invoice on your account was updated.','/payments','invoice-entry:'||p_key);
END
$$;

CREATE FUNCTION app_record_test_payment(p_key uuid,p_invoice uuid,p_amount bigint)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
DECLARE item public.invoices%ROWTYPE := public.app_open_invoice(p_invoice);
BEGIN
  IF p_amount IS NULL OR p_amount<=0 THEN RAISE EXCEPTION 'Enter a payment amount.' USING ERRCODE='PT400'; END IF;
  IF public.app_entry_replayed(p_key,p_invoice,'payment',-p_amount) THEN RETURN; END IF;
  IF item.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'This invoice is cancelled.' USING ERRCODE='PT409'; END IF;
  IF p_amount>public.app_invoice_balance(p_invoice) THEN
    RAISE EXCEPTION 'The payment is larger than the outstanding balance.' USING ERRCODE='PT409';
  END IF;
  INSERT INTO public.invoice_entries(id,invoice_id,kind,amount_cents,description,idempotency_key,created_by)
  VALUES(gen_random_uuid(),p_invoice,'payment',-p_amount,'Manual test payment record',p_key::text,actor);
  PERFORM public.app_audit_event('invoice.test_payment_recorded',p_invoice::text,jsonb_build_object('amountCents',p_amount));
  PERFORM public.app_notify(item.customer_id,'billing','Test payment recorded','A test payment record was added to an invoice.','/payments','invoice-entry:'||p_key);
END
$$;

CREATE FUNCTION app_redeem_credit(p_key uuid,p_invoice uuid,p_amount bigint)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE item public.invoices%ROWTYPE := public.app_open_invoice(p_invoice);
DECLARE actor uuid := public.app_actor_id();
DECLARE available bigint;
BEGIN
  IF p_amount IS NULL OR p_amount<=0 THEN RAISE EXCEPTION 'Enter a credit amount.' USING ERRCODE='PT400'; END IF;
  IF public.app_entry_replayed(p_key,p_invoice,'credit_applied',-p_amount) THEN RETURN; END IF;
  IF item.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'This invoice is cancelled.' USING ERRCODE='PT409'; END IF;
  available := public.app_lock_credit(item.customer_id);
  IF p_amount>available THEN RAISE EXCEPTION 'Not enough referral credit is available.' USING ERRCODE='PT409'; END IF;
  IF p_amount>public.app_invoice_balance(p_invoice) THEN
    RAISE EXCEPTION 'The credit is larger than the outstanding balance.' USING ERRCODE='PT409';
  END IF;
  INSERT INTO public.invoice_entries(id,invoice_id,kind,amount_cents,description,idempotency_key,created_by)
  VALUES(gen_random_uuid(),p_invoice,'credit_applied',-p_amount,'Referral credit applied',p_key::text,actor);
  INSERT INTO public.referral_ledger(id,user_id,invoice_id,kind,amount_cents,note,idempotency_key,created_by)
  VALUES(gen_random_uuid(),item.customer_id,p_invoice,'redemption',-p_amount,'Applied to an invoice',p_key::text,actor);
  PERFORM public.app_audit_event('referral.credit_redeemed',p_invoice::text,jsonb_build_object('amountCents',p_amount));
  PERFORM public.app_notify(item.customer_id,'billing','Credit applied','Referral credit was applied to an invoice.','/payments','invoice-entry:'||p_key);
END
$$;

-- Returns applied credit, reverses test payment records and brings the balance to zero.
CREATE FUNCTION app_cancel_invoice(p_invoice uuid,p_reason text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
DECLARE item public.invoices%ROWTYPE := public.app_open_invoice(p_invoice);
DECLARE reason text := btrim(COALESCE(p_reason,''));
DECLARE credit bigint;
DECLARE paid bigint;
DECLARE remaining bigint;
BEGIN
  IF reason='' OR length(reason)>500 THEN RAISE EXCEPTION 'Enter a reason for cancelling the invoice.' USING ERRCODE='PT400'; END IF;
  IF item.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'This invoice is already cancelled.' USING ERRCODE='PT409'; END IF;
  SELECT COALESCE(-sum(e.amount_cents) FILTER (WHERE e.kind IN ('credit_applied','credit_reversal')),0),
      COALESCE(-sum(e.amount_cents) FILTER (WHERE e.kind IN ('payment','payment_reversal')),0)
    INTO credit,paid FROM public.invoice_entries e WHERE e.invoice_id=p_invoice;
  IF credit>0 THEN
    PERFORM public.app_lock_credit(item.customer_id);
    INSERT INTO public.invoice_entries(id,invoice_id,kind,amount_cents,description,idempotency_key,created_by)
    VALUES(gen_random_uuid(),p_invoice,'credit_reversal',credit,'Referral credit returned',p_invoice||':credit-reversal',actor);
    INSERT INTO public.referral_ledger(id,user_id,invoice_id,kind,amount_cents,note,idempotency_key,created_by)
    VALUES(gen_random_uuid(),item.customer_id,p_invoice,'redemption_reversal',credit,'Returned from a cancelled invoice',p_invoice||':credit-reversal',actor);
  END IF;
  IF paid>0 THEN
    INSERT INTO public.invoice_entries(id,invoice_id,kind,amount_cents,description,idempotency_key,created_by)
    VALUES(gen_random_uuid(),p_invoice,'payment_reversal',paid,'Test payment record reversed',p_invoice||':payment-reversal',actor);
  END IF;
  remaining := public.app_invoice_balance(p_invoice);
  IF remaining<>0 THEN
    INSERT INTO public.invoice_entries(id,invoice_id,kind,amount_cents,description,idempotency_key,created_by)
    VALUES(gen_random_uuid(),p_invoice,'cancellation',-remaining,'Invoice cancelled',p_invoice||':cancellation',actor);
  END IF;
  UPDATE public.invoices SET cancelled_at=now(),cancel_reason=reason WHERE id=p_invoice;
  PERFORM public.app_audit_event('invoice.cancelled',p_invoice::text,jsonb_build_object('creditReturnedCents',credit,'paymentReversedCents',paid));
  PERFORM public.app_notify(item.customer_id,'billing','Invoice cancelled','An invoice on your account was cancelled.','/payments','invoice-cancel:'||p_invoice);
END
$$;

-- Referrals -------------------------------------------------------------------------

CREATE FUNCTION app_email_identity(p_email text)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public
AS $$ SELECT lower(regexp_replace(p_email,'\+[^@]*@','@')) $$;

-- Registration with a referral code. Account creation and attribution are one
-- transaction; an unusable code creates neither.
CREATE FUNCTION register_referred_customer(
  p_id uuid,p_email text,p_password_hash text,p_name text,p_own_code text,
  p_token_hash text,p_expires bigint,p_verify_url text,p_profile jsonb,p_referral_code text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE referrer public.users%ROWTYPE;
DECLARE campaign uuid;
DECLARE referral uuid := gen_random_uuid();
BEGIN
  SELECT c.id INTO campaign FROM public.referral_campaigns c WHERE c.enabled ORDER BY c.created_at DESC LIMIT 1;
  SELECT * INTO referrer FROM public.users u
    WHERE u.referral_code=upper(p_referral_code) AND u.role='customer' AND u.is_active AND u.email_verified_at IS NOT NULL;
  IF campaign IS NULL OR referrer.id IS NULL
    OR public.app_email_identity(referrer.email)=public.app_email_identity(p_email) THEN
    RAISE EXCEPTION 'This referral code is invalid or the campaign is unavailable.' USING ERRCODE='PT400';
  END IF;
  PERFORM public.register_customer(p_id,p_email,p_password_hash,p_name,p_own_code,p_token_hash,p_expires,p_verify_url,p_profile);
  INSERT INTO public.referrals(id,campaign_id,referrer_id,referrer_name,referred_id,referred_name)
  VALUES(referral,campaign,referrer.id,referrer.name,p_id,p_name);
  INSERT INTO public.audit_logs(actor_id,action,target_id,details_json)
  VALUES(p_id,'referral.attributed',referral::text,jsonb_build_object('campaignId',campaign));
  PERFORM public.app_notify(referrer.id,'referrals','Referral sign-up','Someone registered with your referral code.','/referrals','referral:'||referral);
END
$$;

CREATE FUNCTION app_create_campaign(
  p_id uuid,p_name text,p_terms text,p_reward_type text,p_reward_value integer,p_event text,p_max integer,p_enabled boolean
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
BEGIN
  INSERT INTO public.referral_campaigns(id,name,terms,reward_type,reward_value,qualifying_event,max_rewards,enabled,created_by)
  VALUES(p_id,p_name,p_terms,p_reward_type,p_reward_value,p_event,p_max,p_enabled,actor);
  PERFORM public.app_audit_event('referral.campaign_created',p_id::text,
    jsonb_build_object('enabled',p_enabled,'rewardType',p_reward_type,'rewardValue',p_reward_value,'event',p_event));
END
$$;

CREATE FUNCTION app_set_campaign_enabled(p_id uuid,p_enabled boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public.app_require_admin();
  UPDATE public.referral_campaigns SET enabled=p_enabled WHERE id=p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Campaign not found.' USING ERRCODE='PT404'; END IF;
  PERFORM public.app_audit_event('referral.campaign_updated',p_id::text,jsonb_build_object('enabled',p_enabled));
END
$$;

-- Whether the campaign's qualifying event has really happened, from recorded data.
CREATE FUNCTION app_referral_milestone(p_referral uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT CASE c.qualifying_event
    WHEN 'account_verified' THEN EXISTS (SELECT 1 FROM public.users u WHERE u.id=r.referred_id AND u.email_verified_at IS NOT NULL)
    WHEN 'return_acknowledged' THEN EXISTS (SELECT 1 FROM public.return_reviews v JOIN public.applications a ON a.id=v.application_id
      WHERE a.customer_id=r.referred_id AND v.stage='customer' AND v.decision='acknowledged')
    WHEN 'invoice_paid' THEN EXISTS (SELECT 1 FROM public.invoices i WHERE i.customer_id=r.referred_id AND i.cancelled_at IS NULL
      AND public.app_invoice_balance(i.id)=0
      AND EXISTS (SELECT 1 FROM public.invoice_entries e WHERE e.invoice_id=i.id AND e.kind='payment'))
    ELSE false END
  FROM public.referrals r JOIN public.referral_campaigns c ON c.id=r.campaign_id WHERE r.id=p_referral
$$;

CREATE FUNCTION app_review_referral(p_id uuid,p_decision text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
DECLARE item public.referrals%ROWTYPE;
BEGIN
  SELECT * INTO item FROM public.referrals r WHERE r.id=p_id FOR UPDATE;
  IF item.id IS NULL THEN RAISE EXCEPTION 'Referral not found.' USING ERRCODE='PT404'; END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('qualified','rejected') THEN
    RAISE EXCEPTION 'Mark the referral qualified or rejected.' USING ERRCODE='PT400';
  END IF;
  IF item.status NOT IN ('pending','qualified') OR (item.status='qualified' AND p_decision='qualified') THEN
    RAISE EXCEPTION 'This referral is no longer awaiting that decision.' USING ERRCODE='PT409';
  END IF;
  IF p_decision='qualified' AND public.app_referral_milestone(p_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'The qualifying event has not happened for this referral yet.' USING ERRCODE='PT409';
  END IF;
  UPDATE public.referrals SET status=p_decision,decided_by=actor,
    qualified_at=CASE WHEN p_decision='qualified' THEN now() ELSE qualified_at END WHERE id=p_id;
  PERFORM public.app_audit_event('referral.reviewed',p_id::text,jsonb_build_object('status',p_decision));
END
$$;

CREATE FUNCTION app_approve_referral(p_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
DECLARE item public.referrals%ROWTYPE;
DECLARE campaign public.referral_campaigns%ROWTYPE;
DECLARE amount bigint;
BEGIN
  -- The campaign lock keeps the reward limit correct under concurrent approvals.
  SELECT c.* INTO campaign FROM public.referral_campaigns c
    WHERE c.id=(SELECT r.campaign_id FROM public.referrals r WHERE r.id=p_id) FOR UPDATE;
  SELECT * INTO item FROM public.referrals r WHERE r.id=p_id FOR UPDATE;
  IF item.id IS NULL THEN RAISE EXCEPTION 'Referral not found.' USING ERRCODE='PT404'; END IF;
  IF item.status<>'qualified' THEN RAISE EXCEPTION 'Only a qualified referral can be approved.' USING ERRCODE='PT409'; END IF;
  IF NOT campaign.enabled THEN RAISE EXCEPTION 'The referral campaign is disabled.' USING ERRCODE='PT409'; END IF;
  IF public.app_referral_milestone(p_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'The qualifying event is no longer true for this referral.' USING ERRCODE='PT409';
  END IF;
  IF campaign.max_rewards IS NOT NULL AND (SELECT count(*) FROM public.referrals r
      WHERE r.campaign_id=campaign.id AND r.status='approved')>=campaign.max_rewards THEN
    RAISE EXCEPTION 'The campaign reward limit has been reached.' USING ERRCODE='PT409';
  END IF;
  amount := campaign.reward_value;
  IF campaign.reward_type='percentage' THEN
    SELECT COALESCE(-sum(e.amount_cents),0)*campaign.reward_value/10000 INTO amount
      FROM public.invoice_entries e JOIN public.invoices i ON i.id=e.invoice_id
      WHERE i.customer_id=item.referred_id AND e.kind IN ('payment','payment_reversal');
    IF amount<=0 THEN RAISE EXCEPTION 'A test payment record is required for a percentage reward.' USING ERRCODE='PT409'; END IF;
  END IF;
  PERFORM public.app_lock_credit(item.referrer_id);
  INSERT INTO public.referral_ledger(id,user_id,referral_id,kind,amount_cents,note,idempotency_key,created_by)
  VALUES(gen_random_uuid(),item.referrer_id,p_id,'award',amount,'Local demo credit; not a cash payout.',p_id||':award',actor);
  UPDATE public.referrals SET status='approved',decided_by=actor WHERE id=p_id;
  PERFORM public.app_audit_event('referral.approved',p_id::text,jsonb_build_object('amountCents',amount));
  PERFORM public.app_notify(item.referrer_id,'referrals','Referral credit approved','Referral credit was added to your account.','/referrals','referral-award:'||p_id);
END
$$;

CREATE FUNCTION app_reverse_referral(p_id uuid,p_reason text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
DECLARE item public.referrals%ROWTYPE;
DECLARE reason text := btrim(COALESCE(p_reason,''));
DECLARE awarded bigint;
BEGIN
  SELECT * INTO item FROM public.referrals r WHERE r.id=p_id FOR UPDATE;
  IF item.id IS NULL THEN RAISE EXCEPTION 'Referral not found.' USING ERRCODE='PT404'; END IF;
  IF reason='' OR length(reason)>500 THEN RAISE EXCEPTION 'Enter a reason for reversing the reward.' USING ERRCODE='PT400'; END IF;
  IF item.status<>'approved' THEN RAISE EXCEPTION 'Only an approved reward can be reversed.' USING ERRCODE='PT409'; END IF;
  SELECT l.amount_cents INTO awarded FROM public.referral_ledger l WHERE l.idempotency_key=p_id||':award';
  IF public.app_lock_credit(item.referrer_id)<awarded THEN
    RAISE EXCEPTION 'Part of this credit is already used. Cancel the invoice it was applied to first.' USING ERRCODE='PT409';
  END IF;
  INSERT INTO public.referral_ledger(id,user_id,referral_id,kind,amount_cents,note,idempotency_key,created_by)
  VALUES(gen_random_uuid(),item.referrer_id,p_id,'award_reversal',-awarded,reason,p_id||':award-reversal',actor);
  UPDATE public.referrals SET status='reversed',decided_by=actor WHERE id=p_id;
  PERFORM public.app_audit_event('referral.reversed',p_id::text,jsonb_build_object('amountCents',awarded));
  PERFORM public.app_notify(item.referrer_id,'referrals','Referral credit reversed','A referral credit was reversed.','/referrals','referral-reversal:'||p_id);
END
$$;

DO $$
DECLARE fn regprocedure;
DECLARE helpers text[] := ARRAY['app_invoice_balance','app_lock_credit','app_entry_replayed','app_open_invoice',
  'app_email_identity','app_referral_milestone'];
DECLARE exposed text[] := ARRAY['app_create_invoice','app_adjust_invoice','app_record_test_payment','app_redeem_credit',
  'app_cancel_invoice','register_referred_customer','app_create_campaign','app_set_campaign_enabled','app_review_referral',
  'app_approve_referral','app_reverse_referral'];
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
