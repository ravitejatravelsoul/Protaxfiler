-- Tax-year filing information that the customer confirms, with revision history.
--
-- Until now app_create_customer_application copied the whole profile into
-- applications.taxpayer_json, and assigned staff could read it. That copy was never
-- reviewed by the customer. It is kept untouched as a historical record, but it is no
-- longer written and the runtime role can no longer read it. Nothing is backfilled:
-- an existing filing has no filing information until its customer confirms it.

CREATE OR REPLACE FUNCTION app_create_customer_application(
  p_id uuid, p_tax_year integer, p_filing_type text, p_filing_scope text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
BEGIN
  IF actor IS NULL OR public.app_actor_role() <> 'customer' THEN
    RAISE EXCEPTION 'customer actor required' USING ERRCODE='42501';
  END IF;
  IF p_tax_year NOT BETWEEN 2000 AND 2100
    OR p_filing_type NOT IN ('Original return','Amended return','Prior-year return')
    OR p_filing_scope NOT IN ('Federal','State','Federal and state') THEN
    RAISE EXCEPTION 'invalid application details' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.applications(id,customer_id,tax_year,filing_type,filing_scope)
  VALUES(p_id,actor,p_tax_year,p_filing_type,p_filing_scope);
  INSERT INTO public.application_events(id,application_id,actor_id,event_type,to_status)
  VALUES(gen_random_uuid(),p_id,actor,'filing.created','Draft');
  PERFORM public.app_write_audit('filing.created',p_id::text,jsonb_build_object('taxYear',p_tax_year));
  RETURN p_id;
END
$$;

REVOKE SELECT ON applications FROM protaxfiler_app;
GRANT SELECT (id,customer_id,tax_year,filing_type,filing_scope,status,progress,questionnaire_json,submitted_at,
  assigned_preparer_id,assigned_reviewer_id,created_at,updated_at) ON applications TO protaxfiler_app;

CREATE TABLE filing_information (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL,
  tax_year integer NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  data jsonb NOT NULL CHECK (jsonb_typeof(data)='object'),
  changed_fields text[] NOT NULL,
  reason text NOT NULL DEFAULT '' CHECK (length(reason)<=1000),
  confirmed_by uuid NOT NULL REFERENCES users(id),
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (application_id,revision),
  FOREIGN KEY (application_id,tax_year) REFERENCES applications(id,tax_year) ON DELETE CASCADE
);
-- No policy and no grant: the runtime role reaches it only through the functions below.
ALTER TABLE filing_information ENABLE ROW LEVEL SECURITY;
ALTER TABLE filing_information FORCE ROW LEVEL SECURITY;
REVOKE ALL ON filing_information FROM PUBLIC, protaxfiler_app;

CREATE FUNCTION app_refuse_filing_information_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Filing information revisions cannot be changed.' USING ERRCODE='PT409';
END
$$;
CREATE TRIGGER filing_information_append_only BEFORE UPDATE ON filing_information
  FOR EACH ROW EXECUTE FUNCTION app_refuse_filing_information_change();

-- The only fields a filing snapshot may hold, with their maximum lengths.
CREATE FUNCTION app_filing_fields() RETURNS jsonb
LANGUAGE sql IMMUTABLE
AS $$ SELECT '{"firstName":80,"lastName":80,"email":254,"phone":40,"occupation":120,"address":180,"city":100,"state":80,"postalCode":20}'::jsonb $$;

-- Keeps only approved, non-empty text fields.
CREATE FUNCTION app_filing_subset(p_data jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE
AS $$
  SELECT COALESCE(jsonb_object_agg(e.key,btrim(e.value #>> '{}')),'{}'::jsonb)
  FROM jsonb_each(COALESCE(p_data,'{}'::jsonb)) e
  WHERE public.app_filing_fields() ? e.key AND jsonb_typeof(e.value)='string' AND btrim(e.value #>> '{}')<>''
$$;

-- What staff receive unless they ask for one value.
CREATE FUNCTION app_mask_filing_data(p_data jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE
AS $$
  SELECT COALESCE(jsonb_object_agg(e.key, CASE
      WHEN e.key='phone' THEN CASE WHEN length(regexp_replace(e.value,'[^0-9]','','g'))>4
        THEN '•••• '||right(regexp_replace(e.value,'[^0-9]','','g'),4) ELSE '••••' END
      WHEN e.key='address' THEN 'Hidden street address'
      ELSE e.value END),'{}'::jsonb)
  FROM jsonb_each_text(p_data) e
$$;

-- Confirms the information for one filing. A change after the return reached review
-- sends it back through the existing correction workflow.
CREATE FUNCTION app_confirm_filing_information(
  p_application_id uuid, p_data jsonb, p_reason text, p_expected_revision integer, p_session_hash text
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
DECLARE filing public.applications%ROWTYPE;
DECLARE latest public.filing_information%ROWTYPE;
DECLARE clean jsonb;
DECLARE changed text[];
DECLARE reason text := btrim(COALESCE(p_reason,''));
DECLARE next_revision integer;
DECLARE account_email text;
BEGIN
  IF actor IS NULL OR NOT public.app_has_session(actor,p_session_hash,false) THEN
    RAISE EXCEPTION 'active session required' USING ERRCODE='42501';
  END IF;
  SELECT * INTO filing FROM public.applications a WHERE a.id=p_application_id FOR UPDATE;
  IF filing.id IS NULL OR public.app_filing_relation(p_application_id) IS DISTINCT FROM 'customer' THEN
    RAISE EXCEPTION 'Filing not found.' USING ERRCODE='PT404';
  END IF;
  IF p_data IS NULL OR jsonb_typeof(p_data)<>'object' OR EXISTS (
    SELECT 1 FROM jsonb_each(p_data) e WHERE NOT public.app_filing_fields() ? e.key
      OR jsonb_typeof(e.value)<>'string'
      OR length(btrim(e.value #>> '{}'))>(public.app_filing_fields()->>e.key)::integer
  ) THEN
    RAISE EXCEPTION 'Check the values you entered.' USING ERRCODE='PT400';
  END IF;
  SELECT u.email INTO account_email FROM public.users u WHERE u.id=actor;
  -- The account address is authoritative; it is not taken from the request.
  clean := public.app_filing_subset(p_data) || jsonb_build_object('email',account_email);
  IF NOT clean ? 'firstName' OR NOT clean ? 'lastName' THEN
    RAISE EXCEPTION 'First and last name are required.' USING ERRCODE='PT400';
  END IF;
  SELECT * INTO latest FROM public.filing_information f WHERE f.application_id=p_application_id
    ORDER BY f.revision DESC LIMIT 1;
  IF COALESCE(latest.revision,0)<>COALESCE(p_expected_revision,-1) THEN
    RAISE EXCEPTION 'This information changed in another window. Reload and review it again.' USING ERRCODE='PT409';
  END IF;
  IF latest.id IS NOT NULL AND latest.data=clean THEN RETURN latest.revision; END IF;
  IF filing.status IN ('Customer Acknowledged Review','Completed','Cancelled','On Hold') THEN
    RAISE EXCEPTION 'This information cannot be changed while the filing is %. Send your tax professional a message.',
      lower(filing.status) USING ERRCODE='PT409';
  END IF;
  SELECT COALESCE(array_agg(k ORDER BY k),ARRAY[]::text[]) INTO changed
    FROM jsonb_object_keys(public.app_filing_fields()) k
    WHERE (clean->>k) IS DISTINCT FROM (latest.data->>k);
  IF length(reason)>1000 THEN
    RAISE EXCEPTION 'Keep the reason under 1,000 characters.' USING ERRCODE='PT400';
  END IF;
  IF latest.id IS NOT NULL AND filing.status IN ('Ready for Quality Review','In Quality Review','Ready for Customer Review')
    AND reason='' THEN
    RAISE EXCEPTION 'Your return is being reviewed. Describe what changed so it can be corrected.' USING ERRCODE='PT400';
  END IF;
  next_revision := COALESCE(latest.revision,0)+1;
  INSERT INTO public.filing_information(id,application_id,tax_year,revision,data,changed_fields,reason,confirmed_by)
  VALUES(gen_random_uuid(),p_application_id,filing.tax_year,next_revision,clean,changed,reason,actor);
  -- Field names are recorded; values never are.
  PERFORM public.app_record_filing_event(p_application_id,'filing_information.confirmed',NULL,NULL,
    jsonb_build_object('revision',next_revision,'fields',to_jsonb(changed)),p_application_id::text);
  IF next_revision>1 THEN
    PERFORM public.app_notify(filing.assigned_preparer_id,'application','Filing information updated',
      'A customer confirmed new information for an assigned '||filing.tax_year||' filing.','/queue',
      'filing-information:'||p_application_id||':'||next_revision);
  END IF;
  IF latest.id IS NOT NULL AND filing.status IN ('Ready for Quality Review','In Quality Review','Ready for Customer Review') THEN
    UPDATE public.documents SET status='rejected',review_note='Filing information changed after this version was prepared.'
      WHERE application_id=p_application_id AND category='Prepared return' AND status IN ('approved','pending_review');
    PERFORM public.app_set_filing_status(p_application_id,filing.status,'Needs Preparation Changes',reason);
  END IF;
  RETURN next_revision;
END
$$;

-- The snapshot for one filing: complete for its customer, masked for everyone else.
CREATE FUNCTION app_filing_information(p_application_id uuid, p_session_hash text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
DECLARE relation text;
DECLARE latest public.filing_information%ROWTYPE;
DECLARE history jsonb;
DECLARE result jsonb;
DECLARE prefill jsonb;
DECLARE source text;
BEGIN
  IF actor IS NULL OR NOT public.app_has_session(actor,p_session_hash,false) THEN RETURN NULL; END IF;
  relation := public.app_filing_relation(p_application_id);
  IF relation IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO latest FROM public.filing_information f WHERE f.application_id=p_application_id
    ORDER BY f.revision DESC LIMIT 1;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('revision',f.revision,'confirmedAt',f.confirmed_at,
      'changedFields',to_jsonb(f.changed_fields),'reason',f.reason) ORDER BY f.revision DESC),'[]'::jsonb)
    INTO history FROM public.filing_information f WHERE f.application_id=p_application_id;
  result := jsonb_build_object('relation',relation,'revision',COALESCE(latest.revision,0),'confirmedAt',latest.confirmed_at,
    'data',CASE WHEN latest.id IS NULL THEN NULL WHEN relation='customer' THEN latest.data
      ELSE public.app_mask_filing_data(latest.data) END,
    'history',history);
  IF relation='customer' THEN
    -- A starting point for the customer to check; nothing is stored until they confirm it.
    IF latest.id IS NOT NULL THEN
      prefill := latest.data; source := 'confirmed';
    ELSE
      SELECT public.app_filing_subset(a.taxpayer_json) INTO prefill FROM public.applications a WHERE a.id=p_application_id;
      source := 'recorded';
      IF NOT prefill ? 'firstName' THEN
        SELECT public.app_filing_subset(p.data_json) INTO prefill FROM public.profiles p WHERE p.user_id=actor;
        source := 'profile';
      END IF;
    END IF;
    result := result || jsonb_build_object('prefill',COALESCE(prefill,'{}'::jsonb),'prefillSource',source);
  END IF;
  RETURN result;
END
$$;

-- One hidden value, for the assigned preparer or reviewer, recorded without the value.
CREATE FUNCTION app_reveal_filing_field(p_application_id uuid, p_field text, p_revision integer, p_session_hash text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
DECLARE relation text;
DECLARE latest public.filing_information%ROWTYPE;
BEGIN
  IF actor IS NULL OR NOT public.app_has_session(actor,p_session_hash,false) THEN
    RAISE EXCEPTION 'active session required' USING ERRCODE='42501';
  END IF;
  relation := public.app_filing_relation(p_application_id);
  IF relation IS NULL THEN
    RAISE EXCEPTION 'Filing not found or not assigned to you.' USING ERRCODE='PT404';
  END IF;
  IF relation NOT IN ('preparer','reviewer') THEN
    RAISE EXCEPTION 'Only the assigned preparer or reviewer can show hidden values.' USING ERRCODE='PT403';
  END IF;
  IF p_field IS NULL OR p_field NOT IN ('phone','address') THEN
    RAISE EXCEPTION 'That value cannot be shown.' USING ERRCODE='PT400';
  END IF;
  SELECT * INTO latest FROM public.filing_information f WHERE f.application_id=p_application_id
    ORDER BY f.revision DESC LIMIT 1;
  IF latest.id IS NULL OR latest.revision IS DISTINCT FROM p_revision THEN
    RAISE EXCEPTION 'This information changed. Reload the case.' USING ERRCODE='PT409';
  END IF;
  -- One actor's requests are counted one at a time.
  PERFORM pg_advisory_xact_lock(hashtextextended('reveal:'||actor::text,0));
  IF (SELECT count(*) FROM public.audit_logs l WHERE l.actor_id=actor AND l.action='filing_information.field_revealed'
      AND l.created_at>clock_timestamp()-interval '10 minutes')>=30 THEN
    RAISE EXCEPTION 'Too many hidden values were shown recently. Wait a few minutes.' USING ERRCODE='PT429';
  END IF;
  INSERT INTO public.audit_logs(actor_id,action,target_id,details_json)
  VALUES(actor,'filing_information.field_revealed',p_application_id::text,
    jsonb_build_object('field',p_field,'revision',latest.revision));
  RETURN latest.data->>p_field;
END
$$;

-- A filing cannot move to staff work or to review without confirmed information.
CREATE FUNCTION app_require_filing_information() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF ((NEW.status='Submitted' AND OLD.status IN ('In Progress','Awaiting Customer Documents'))
      OR (NEW.status='Ready for Quality Review' AND OLD.status='In Preparation'))
    AND NOT EXISTS (SELECT 1 FROM public.filing_information f WHERE f.application_id=NEW.id) THEN
    RAISE EXCEPTION '%', CASE WHEN NEW.status='Submitted'
      THEN 'Confirm your filing information for this tax year before submitting.'
      ELSE 'The customer must confirm their filing information before quality review.' END USING ERRCODE='PT409';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER applications_require_filing_information BEFORE UPDATE OF status ON applications
  FOR EACH ROW EXECUTE FUNCTION app_require_filing_information();

DO $$
DECLARE fn regprocedure;
DECLARE helpers text[] := ARRAY['app_refuse_filing_information_change','app_filing_fields','app_filing_subset',
  'app_mask_filing_data','app_require_filing_information'];
DECLARE exposed text[] := ARRAY['app_confirm_filing_information','app_filing_information','app_reveal_filing_field'];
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
