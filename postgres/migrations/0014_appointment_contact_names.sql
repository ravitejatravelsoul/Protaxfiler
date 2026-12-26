-- Staff see who an upcoming appointment is with. Leads stay readable by administrators only:
-- this returns the contact's name and nothing else, and no table privilege or policy changes.

-- Preparers and reviewers: only their own appointments that are still scheduled and not over.
-- Administrators already read every lead, so the same rows are returned to them.
CREATE FUNCTION app_appointment_contacts()
RETURNS TABLE(appointment_id uuid,contact_name text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT a.id,l.name
  FROM public.appointments a JOIN public.leads l ON l.id=a.lead_id
  WHERE a.status='scheduled' AND a.ends_at>now()
    AND (public.app_actor_role() IN ('administrator','super_administrator')
      OR (public.app_actor_role() IN ('tax_preparer','tax_reviewer') AND a.staff_id=public.app_actor_id()))
$$;

ALTER FUNCTION app_appointment_contacts() OWNER TO postgres;
REVOKE ALL ON FUNCTION app_appointment_contacts() FROM PUBLIC, protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_appointment_contacts() TO protaxfiler_app;
