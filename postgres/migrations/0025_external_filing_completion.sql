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
    IF relation IN ('admin','preparer') AND current_status='Customer Acknowledged Review'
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

ALTER FUNCTION app_transition_targets(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_transition_targets(uuid) FROM PUBLIC, protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_transition_targets(uuid) TO protaxfiler_app;
