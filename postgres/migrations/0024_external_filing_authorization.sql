CREATE OR REPLACE FUNCTION app_record_external_filing_milestone(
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
  IF relation IS NULL OR relation NOT IN ('preparer','admin') THEN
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
  SELECT occurred_on,recorded_at,milestone INTO latest_decision,latest_decision_at,latest_decision_milestone
    FROM public.external_filing_milestones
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

ALTER FUNCTION app_record_external_filing_milestone(uuid,text,date,text,text,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_record_external_filing_milestone(uuid,text,date,text,text,text) FROM PUBLIC, protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_record_external_filing_milestone(uuid,text,date,text,text,text) TO protaxfiler_app;
