-- Two narrow reads for the customer portal. Neither widens any table privilege or policy.

-- The name (only) of the preparer assigned to each of the signed-in customer's own filings.
CREATE FUNCTION app_filing_professionals()
RETURNS TABLE(application_id uuid,professional_name text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT a.id,u.name
  FROM public.applications a JOIN public.users u ON u.id=a.assigned_preparer_id AND u.is_active
  WHERE public.app_actor_role()='customer' AND a.customer_id=public.app_actor_id()
$$;

-- The conditions of the campaign a new referral would join, for signed-in customers.
-- Reward type and value are deliberately not returned.
CREATE FUNCTION app_referral_conditions()
RETURNS TABLE(campaign_name text,terms text,qualifying_event text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT c.name,c.terms,c.qualifying_event
  FROM public.referral_campaigns c
  WHERE c.enabled AND public.app_actor_role()='customer'
  ORDER BY c.created_at DESC LIMIT 1
$$;

ALTER FUNCTION app_filing_professionals() OWNER TO postgres;
ALTER FUNCTION app_referral_conditions() OWNER TO postgres;
REVOKE ALL ON FUNCTION app_filing_professionals() FROM PUBLIC, protaxfiler_app;
REVOKE ALL ON FUNCTION app_referral_conditions() FROM PUBLIC, protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_filing_professionals() TO protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_referral_conditions() TO protaxfiler_app;
