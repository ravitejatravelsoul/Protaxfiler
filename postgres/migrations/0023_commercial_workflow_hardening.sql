CREATE OR REPLACE FUNCTION app_set_campaign_enabled_commercial(p_id uuid,p_enabled boolean)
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

CREATE OR REPLACE FUNCTION register_referred_customer(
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
  SELECT c.id INTO campaign FROM public.referral_campaigns c
    WHERE c.enabled AND (c.starts_on IS NULL OR c.starts_on<=CURRENT_DATE)
      AND (c.ends_on IS NULL OR c.ends_on>=CURRENT_DATE)
    ORDER BY c.created_at DESC LIMIT 1;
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

CREATE OR REPLACE FUNCTION app_referral_milestone(p_referral uuid)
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
  FROM public.referrals r JOIN public.referral_campaigns c ON c.id=r.campaign_id
  WHERE r.id=p_referral AND (c.starts_on IS NULL OR r.created_at::date>=c.starts_on)
    AND (c.ends_on IS NULL OR r.created_at::date<=c.ends_on)
$$;

DO $$
BEGIN
  ALTER FUNCTION app_set_campaign_enabled_commercial(uuid,boolean) OWNER TO postgres;
  REVOKE ALL ON FUNCTION app_set_campaign_enabled_commercial(uuid,boolean) FROM PUBLIC, protaxfiler_app;
  GRANT EXECUTE ON FUNCTION app_set_campaign_enabled_commercial(uuid,boolean) TO protaxfiler_app;
  ALTER FUNCTION register_referred_customer(uuid,text,text,text,text,text,bigint,text,jsonb,text) OWNER TO postgres;
  REVOKE ALL ON FUNCTION register_referred_customer(uuid,text,text,text,text,text,bigint,text,jsonb,text) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION register_referred_customer(uuid,text,text,text,text,text,bigint,text,jsonb,text) TO protaxfiler_app;
  REVOKE ALL ON FUNCTION app_save_company_settings(text,text,text) FROM PUBLIC, protaxfiler_app;
  REVOKE ALL ON FUNCTION app_create_campaign(uuid,text,text,text,integer,text,integer,boolean) FROM PUBLIC, protaxfiler_app;
  REVOKE ALL ON FUNCTION app_set_campaign_enabled(uuid,boolean) FROM PUBLIC, protaxfiler_app;
END
$$;
