-- Phase 5A.5: support center, leads, appointments and public website content.
--
-- As elsewhere, the runtime role reads through forced RLS and writes only through
-- SECURITY DEFINER functions.

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Support -------------------------------------------------------------------------

CREATE TABLE support_requests (
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_name text NOT NULL,
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 160),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  category text NOT NULL CHECK (category IN ('general','account','documents','filing','billing')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved','closed')),
  assigned_staff_id uuid REFERENCES users(id),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX support_requests_assignee_idx ON support_requests(assigned_staff_id,status);
CREATE INDEX support_requests_customer_idx ON support_requests(customer_id,created_at DESC);

CREATE TABLE support_messages (
  id uuid PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES support_requests(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users(id),
  author_name text NOT NULL,
  visibility text NOT NULL CHECK (visibility IN ('customer','internal')),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX support_messages_case_idx ON support_messages(request_id,created_at);

-- Leads and appointments ----------------------------------------------------------

CREATE TABLE leads (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  email text NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
  phone text NOT NULL DEFAULT '' CHECK (length(phone)<=40),
  service text NOT NULL,
  note text NOT NULL CHECK (length(note) BETWEEN 1 AND 4000),
  source text NOT NULL DEFAULT 'website',
  status text NOT NULL DEFAULT 'New' CHECK (status IN ('New','Contacted','Qualified','Closed','Converted')),
  assigned_staff_id uuid REFERENCES users(id),
  converted_user_id uuid REFERENCES users(id),
  converted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Append-only lead history, including internal notes.
CREATE TABLE lead_events (
  id uuid PRIMARY KEY,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES users(id),
  event_type text NOT NULL,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX lead_events_idx ON lead_events(lead_id,created_at);

CREATE TABLE appointments (
  id uuid PRIMARY KEY,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  staff_id uuid NOT NULL REFERENCES users(id),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  timezone text NOT NULL,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','rescheduled','cancelled')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (ends_at>starts_at),
  -- The database itself rejects overlapping appointments, including concurrent ones.
  CONSTRAINT appointments_no_overlap EXCLUDE USING gist (staff_id WITH =, tstzrange(starts_at,ends_at) WITH &&)
    WHERE (status='scheduled')
);
CREATE UNIQUE INDEX appointments_one_active_per_lead ON appointments(lead_id) WHERE status='scheduled';

-- Public website content ----------------------------------------------------------

CREATE TABLE content_items (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('service','faq')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  position integer NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 1000),
  published boolean NOT NULL DEFAULT false,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE company_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  display_name text NOT NULL DEFAULT 'Protaxfiler',
  support_email text NOT NULL DEFAULT '',
  support_phone text NOT NULL DEFAULT '',
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO company_settings DEFAULT VALUES;

-- The same wording the public preview pages already showed; no new claims.
INSERT INTO content_items(id,kind,title,body,position,published) VALUES
  (gen_random_uuid(),'service','Individual and family returns','Organize federal and state filing information, income documents, and dependent details.',10,true),
  (gen_random_uuid(),'service','Self-employed and contractors','Collect business income and expense information for professional review.',20,true),
  (gen_random_uuid(),'service','Small business','Keep business tax preparation tasks and supporting documents organized.',30,true),
  (gen_random_uuid(),'service','Prior-year and amended returns','Keep each tax year and return type in its own filing workspace.',40,true),
  (gen_random_uuid(),'service','Tax consultation','Use secure portal messaging to coordinate questions with your tax professional.',50,true),
  (gen_random_uuid(),'faq','Can I save and return later?','Local demo profiles, filings, questionnaires, messages, support cases and inquiries are saved to the local database.',10,true),
  (gen_random_uuid(),'faq','Are tax documents uploaded in this demo?','Synthetic PDF, JPEG or PNG files can be uploaded locally and must pass antivirus scanning before release. Production uploads remain disabled.',20,true),
  (gen_random_uuid(),'faq','Does this calculate my refund?','No. This prototype does not calculate refunds, tax liability, or filing eligibility.',30,true),
  (gen_random_uuid(),'faq','Is this ready for real tax information?','No. Use fictional data only. Production security and legal reviews are still required.',40,true);

-- RLS and read grants -------------------------------------------------------------

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['support_requests','support_messages','leads','lead_events','appointments','content_items','company_settings']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',name);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, protaxfiler_app',name);
    EXECUTE format('GRANT SELECT ON %I TO protaxfiler_app',name);
  END LOOP;
END
$$;

CREATE POLICY support_requests_select ON support_requests FOR SELECT USING (
  app_actor_role() IN ('administrator','super_administrator')
  OR (app_actor_role()='customer' AND customer_id=app_actor_id())
  OR (app_actor_role() IN ('tax_preparer','tax_reviewer') AND assigned_staff_id=app_actor_id())
);
-- Internal notes are never visible to customers.
CREATE POLICY support_messages_select ON support_messages FOR SELECT USING (
  EXISTS (SELECT 1 FROM support_requests s WHERE s.id=request_id)
  AND (visibility='customer' OR app_actor_role() IN ('tax_preparer','tax_reviewer','administrator','super_administrator'))
);
CREATE POLICY leads_admin ON leads FOR SELECT USING (app_actor_role() IN ('administrator','super_administrator'));
CREATE POLICY lead_events_admin ON lead_events FOR SELECT USING (app_actor_role() IN ('administrator','super_administrator'));
CREATE POLICY appointments_select ON appointments FOR SELECT USING (
  app_actor_role() IN ('administrator','super_administrator')
  OR (app_actor_role() IN ('tax_preparer','tax_reviewer') AND staff_id=app_actor_id())
);
CREATE POLICY content_items_read ON content_items FOR SELECT
  USING (published OR app_actor_role() IN ('administrator','super_administrator'));
CREATE POLICY company_settings_read ON company_settings FOR SELECT USING (true);

-- Helpers --------------------------------------------------------------------------

CREATE FUNCTION app_require_admin()
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF public.app_actor_role() NOT IN ('administrator','super_administrator') THEN
    RAISE EXCEPTION 'You are not authorized to perform this action.' USING ERRCODE='PT403';
  END IF;
  RETURN public.app_actor_id();
END
$$;

CREATE FUNCTION app_active_staff(p_user uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users u JOIN public.mfa_credentials m ON m.user_id=u.id AND m.enabled_at IS NOT NULL
    WHERE u.id=p_user AND u.is_active AND u.role<>'customer'
  )
$$;

CREATE FUNCTION app_audit_event(p_action text,p_target text,p_details jsonb)
RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  INSERT INTO public.audit_logs(actor_id,action,target_id,details_json)
  VALUES(public.app_actor_id(),p_action,p_target,COALESCE(p_details,'{}'::jsonb))
$$;

-- Fixed-window counter shared by public and abuse-prone operations.
CREATE FUNCTION app_within_rate(p_key text,p_limit integer,p_window bigint)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE attempts integer;
DECLARE moment bigint := extract(epoch FROM now())::bigint;
BEGIN
  INSERT INTO public.auth_rate_limits AS l(key_hash,failures,window_started) VALUES(p_key,1,moment)
  ON CONFLICT(key_hash) DO UPDATE SET
    failures=CASE WHEN moment-l.window_started<p_window THEN LEAST(l.failures+1,100000) ELSE 1 END,
    window_started=CASE WHEN moment-l.window_started<p_window THEN l.window_started ELSE moment END
  RETURNING l.failures INTO attempts;
  RETURN attempts<=p_limit;
END
$$;

-- Support functions ----------------------------------------------------------------

CREATE FUNCTION app_create_support_request(p_id uuid,p_subject text,p_body text,p_category text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
DECLARE name text;
BEGIN
  IF public.app_actor_role()<>'customer' THEN
    RAISE EXCEPTION 'Only customers can open a support case.' USING ERRCODE='PT403';
  END IF;
  SELECT u.name INTO name FROM public.users u WHERE u.id=actor;
  INSERT INTO public.support_requests(id,customer_id,customer_name,subject,body,category)
  VALUES(p_id,actor,name,p_subject,p_body,p_category);
  PERFORM public.app_audit_event('support.created',p_id::text,jsonb_build_object('category',p_category));
  PERFORM public.app_notify_admins('support','New support case','A customer opened a support case.','/support','support:'||p_id);
END
$$;

CREATE FUNCTION app_update_support_request(p_id uuid,p_status text,p_priority text,p_assignee uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE item public.support_requests%ROWTYPE;
DECLARE actor uuid := public.app_actor_id();
DECLARE actor_role text := public.app_actor_role();
DECLARE admin boolean := public.app_actor_role() IN ('administrator','super_administrator');
DECLARE change uuid := gen_random_uuid();
BEGIN
  SELECT * INTO item FROM public.support_requests s WHERE s.id=p_id FOR UPDATE;
  IF item.id IS NULL OR NOT (admin OR (actor_role IN ('tax_preparer','tax_reviewer') AND item.assigned_staff_id IS NOT DISTINCT FROM actor)) THEN
    RAISE EXCEPTION 'Support case not found or not assigned to you.' USING ERRCODE='PT404';
  END IF;
  IF p_assignee IS NOT NULL AND p_assignee IS DISTINCT FROM item.assigned_staff_id THEN
    IF NOT admin THEN RAISE EXCEPTION 'Only an administrator can assign support cases.' USING ERRCODE='PT403'; END IF;
    IF NOT public.app_active_staff(p_assignee) THEN
      RAISE EXCEPTION 'Assign an active staff account that has completed MFA setup.' USING ERRCODE='PT400';
    END IF;
  END IF;
  UPDATE public.support_requests SET status=p_status,priority=p_priority,
    assigned_staff_id=COALESCE(p_assignee,assigned_staff_id),
    resolved_at=CASE WHEN p_status IN ('resolved','closed') THEN COALESCE(resolved_at,clock_timestamp()) END,
    updated_at=clock_timestamp()
    WHERE id=p_id;
  PERFORM public.app_audit_event('support.updated',p_id::text,jsonb_build_object(
    'fromStatus',item.status,'status',p_status,'priority',p_priority,'assignee',COALESCE(p_assignee,item.assigned_staff_id)));
  IF p_status<>item.status THEN
    PERFORM public.app_notify(item.customer_id,'support','Support case updated',
      'Your support case is now '||replace(p_status,'_',' ')||'.','/help','support-change:'||change);
  END IF;
  IF p_assignee IS NOT NULL AND p_assignee IS DISTINCT FROM item.assigned_staff_id AND p_assignee<>actor THEN
    PERFORM public.app_notify(p_assignee,'support','Support case assigned',
      'A support case was assigned to you.','/support-queue','support-change:'||change);
  END IF;
END
$$;

CREATE FUNCTION app_reply_support_request(p_id uuid,p_reply_id uuid,p_body text,p_internal boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE item public.support_requests%ROWTYPE;
DECLARE actor uuid := public.app_actor_id();
DECLARE actor_role text := public.app_actor_role();
DECLARE name text;
DECLARE source text := 'support-reply:'||p_reply_id;
BEGIN
  SELECT * INTO item FROM public.support_requests s WHERE s.id=p_id FOR UPDATE;
  IF item.id IS NULL OR NOT (
      actor_role IN ('administrator','super_administrator')
      OR (actor_role='customer' AND item.customer_id=actor)
      OR (actor_role IN ('tax_preparer','tax_reviewer') AND item.assigned_staff_id IS NOT DISTINCT FROM actor)) THEN
    RAISE EXCEPTION 'Support case not found or not assigned to you.' USING ERRCODE='PT404';
  END IF;
  IF actor_role='customer' AND p_internal IS NOT FALSE THEN
    RAISE EXCEPTION 'Customers cannot write internal notes.' USING ERRCODE='PT403';
  END IF;
  SELECT u.name INTO name FROM public.users u WHERE u.id=actor;
  INSERT INTO public.support_messages(id,request_id,author_id,author_name,visibility,body)
  VALUES(p_reply_id,p_id,actor,name,CASE WHEN p_internal THEN 'internal' ELSE 'customer' END,p_body);
  IF actor_role='customer' AND item.status IN ('resolved','closed') THEN
    UPDATE public.support_requests SET status='open',resolved_at=NULL WHERE id=p_id;
    PERFORM public.app_audit_event('support.reopened',p_id::text,'{}'::jsonb);
  END IF;
  UPDATE public.support_requests SET updated_at=clock_timestamp() WHERE id=p_id;
  PERFORM public.app_audit_event(CASE WHEN p_internal THEN 'support.internal_note' ELSE 'support.replied' END,p_id::text,'{}'::jsonb);
  IF actor_role='customer' THEN
    IF item.assigned_staff_id IS NULL THEN
      PERFORM public.app_notify_admins('support','Customer replied','A customer replied to an unassigned support case.','/support',source);
    ELSE
      PERFORM public.app_notify(item.assigned_staff_id,'support','Customer replied',
        'A customer replied to an assigned support case.','/support-queue',source);
    END IF;
  ELSIF p_internal THEN
    IF item.assigned_staff_id IS DISTINCT FROM actor THEN
      PERFORM public.app_notify(item.assigned_staff_id,'support','Internal support note',
        'A staff note was added to an assigned support case.','/support-queue',source);
    END IF;
  ELSE
    PERFORM public.app_notify(item.customer_id,'support','Support replied','There is a new reply on your support case.','/help',source);
  END IF;
END
$$;

-- CRM functions --------------------------------------------------------------------

-- Public and unauthenticated. The global ceiling holds even if caller keys are varied.
CREATE FUNCTION app_submit_lead(p_id uuid,p_name text,p_email text,p_phone text,p_note text,p_client_key text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT public.app_within_rate('lead:email:'||md5(lower(p_email)),3,3600)
    OR NOT public.app_within_rate('lead:client:'||p_client_key,10,3600)
    OR NOT public.app_within_rate('lead:global',120,3600) THEN
    -- A refused attempt rolls back its own increment, so the window simply stays full.
    RAISE EXCEPTION 'Too many inquiries. Please try again later.' USING ERRCODE='PT429';
  END IF;
  INSERT INTO public.leads(id,name,email,phone,service,note)
  VALUES(p_id,p_name,lower(p_email),COALESCE(p_phone,''),'General inquiry',p_note);
  INSERT INTO public.lead_events(id,lead_id,event_type) VALUES(gen_random_uuid(),p_id,'lead.created');
  INSERT INTO public.audit_logs(actor_id,action,target_id,details_json)
  VALUES(NULL,'lead.created',p_id::text,jsonb_build_object('source','website'));
  PERFORM public.app_notify_admins('application','New website inquiry','A visitor submitted the contact form.','/leads','lead:'||p_id);
END
$$;

CREATE FUNCTION app_update_lead(p_id uuid,p_status text,p_assignee uuid,p_note text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
DECLARE item public.leads%ROWTYPE;
DECLARE note text := btrim(COALESCE(p_note,''));
DECLARE change uuid := gen_random_uuid();
BEGIN
  SELECT * INTO item FROM public.leads l WHERE l.id=p_id FOR UPDATE;
  IF item.id IS NULL THEN RAISE EXCEPTION 'Lead not found.' USING ERRCODE='PT404'; END IF;
  IF p_status IS NULL OR p_status NOT IN ('New','Contacted','Qualified','Closed') OR length(note)>2000 THEN
    RAISE EXCEPTION 'Choose a lead and a valid status.' USING ERRCODE='PT400';
  END IF;
  IF item.status='Converted' THEN
    RAISE EXCEPTION 'A converted lead can no longer be changed.' USING ERRCODE='PT409';
  END IF;
  IF p_assignee IS NOT NULL AND NOT public.app_active_staff(p_assignee) THEN
    RAISE EXCEPTION 'Assign an active staff account that has completed MFA setup.' USING ERRCODE='PT400';
  END IF;
  IF p_assignee IS NOT NULL AND p_assignee IS DISTINCT FROM item.assigned_staff_id
    AND EXISTS (SELECT 1 FROM public.appointments a WHERE a.lead_id=p_id AND a.status='scheduled') THEN
    RAISE EXCEPTION 'Cancel the scheduled appointment before reassigning this lead.' USING ERRCODE='PT409';
  END IF;
  UPDATE public.leads SET status=p_status,assigned_staff_id=COALESCE(p_assignee,assigned_staff_id),
    updated_at=clock_timestamp() WHERE id=p_id;
  INSERT INTO public.lead_events(id,lead_id,actor_id,event_type,note)
  VALUES(change,p_id,actor,'lead.updated: '||p_status,note);
  PERFORM public.app_audit_event('lead.updated',p_id::text,jsonb_build_object('status',p_status,'assignee',p_assignee));
  IF p_assignee IS NOT NULL AND p_assignee IS DISTINCT FROM item.assigned_staff_id AND p_assignee<>actor THEN
    PERFORM public.app_notify(p_assignee,'appointments','Lead assigned','An inquiry was assigned to you.','/notifications','lead-change:'||change);
  END IF;
END
$$;

-- Schedules, or replaces the current appointment of, a lead. Times are wall-clock
-- in the given IANA zone; nonexistent daylight-saving times are refused.
CREATE FUNCTION app_schedule_appointment(p_id uuid,p_lead uuid,p_local timestamp,p_timezone text,p_minutes integer)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
DECLARE item public.leads%ROWTYPE;
DECLARE starts timestamptz;
DECLARE replaced integer;
BEGIN
  SELECT * INTO item FROM public.leads l WHERE l.id=p_lead FOR UPDATE;
  IF item.id IS NULL THEN RAISE EXCEPTION 'Lead not found.' USING ERRCODE='PT404'; END IF;
  IF item.status IN ('Closed','Converted') THEN
    RAISE EXCEPTION 'Appointments cannot be scheduled for closed or converted leads.' USING ERRCODE='PT409';
  END IF;
  IF item.assigned_staff_id IS NULL OR NOT public.app_active_staff(item.assigned_staff_id) THEN
    RAISE EXCEPTION 'Assign an active staff member before scheduling.' USING ERRCODE='PT409';
  END IF;
  IF p_local IS NULL OR p_minutes IS NULL OR p_minutes NOT BETWEEN 15 AND 180
    OR NOT EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z.name=p_timezone) THEN
    RAISE EXCEPTION 'Provide a valid local appointment time and IANA time zone.' USING ERRCODE='PT400';
  END IF;
  starts := p_local AT TIME ZONE p_timezone;
  IF (starts AT TIME ZONE p_timezone) IS DISTINCT FROM p_local THEN
    RAISE EXCEPTION 'That local time does not exist because of a daylight-saving change.' USING ERRCODE='PT400';
  END IF;
  IF starts<=now() THEN RAISE EXCEPTION 'Choose a future appointment time.' USING ERRCODE='PT400'; END IF;
  UPDATE public.appointments SET status='rescheduled' WHERE lead_id=p_lead AND status='scheduled';
  GET DIAGNOSTICS replaced = ROW_COUNT;
  BEGIN
    INSERT INTO public.appointments(id,lead_id,staff_id,starts_at,ends_at,timezone)
    VALUES(p_id,p_lead,item.assigned_staff_id,starts,starts+make_interval(mins=>p_minutes),p_timezone);
  EXCEPTION WHEN exclusion_violation THEN
    RAISE EXCEPTION 'That staff member already has an appointment overlapping the selected time.' USING ERRCODE='PT409';
  END;
  INSERT INTO public.lead_events(id,lead_id,actor_id,event_type,note)
  VALUES(gen_random_uuid(),p_lead,actor,CASE WHEN replaced>0 THEN 'appointment.rescheduled' ELSE 'appointment.scheduled' END,
    to_char(p_local,'YYYY-MM-DD HH24:MI')||' '||p_timezone);
  PERFORM public.app_audit_event('appointment.scheduled',p_id::text,jsonb_build_object('leadId',p_lead,'rescheduled',replaced>0));
  PERFORM public.app_notify(item.assigned_staff_id,'appointments',
    CASE WHEN replaced>0 THEN 'Appointment rescheduled' ELSE 'Appointment scheduled' END,
    'An appointment is set for '||to_char(p_local,'YYYY-MM-DD HH24:MI')||' '||p_timezone||'.','/notifications','appointment:'||p_id);
END
$$;

CREATE FUNCTION app_cancel_appointment(p_id uuid,p_reason text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
DECLARE item public.appointments%ROWTYPE;
DECLARE reason text := btrim(COALESCE(p_reason,''));
BEGIN
  SELECT * INTO item FROM public.appointments a WHERE a.id=p_id FOR UPDATE;
  IF item.id IS NULL THEN RAISE EXCEPTION 'Appointment not found.' USING ERRCODE='PT404'; END IF;
  IF reason='' OR length(reason)>500 THEN
    RAISE EXCEPTION 'Enter a reason for cancelling the appointment.' USING ERRCODE='PT400';
  END IF;
  IF item.status<>'scheduled' THEN RAISE EXCEPTION 'This appointment is no longer scheduled.' USING ERRCODE='PT409'; END IF;
  UPDATE public.appointments SET status='cancelled' WHERE id=p_id;
  INSERT INTO public.lead_events(id,lead_id,actor_id,event_type,note)
  VALUES(gen_random_uuid(),item.lead_id,actor,'appointment.cancelled',reason);
  PERFORM public.app_audit_event('appointment.cancelled',p_id::text,jsonb_build_object('leadId',item.lead_id));
  PERFORM public.app_notify(item.staff_id,'appointments','Appointment cancelled',
    'An appointment assigned to you was cancelled.','/notifications','appointment-cancel:'||p_id);
END
$$;

-- Links a lead to an account the person registered and verified themselves.
-- Conversion never creates an account.
CREATE FUNCTION app_convert_lead(p_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
DECLARE item public.leads%ROWTYPE;
DECLARE account uuid;
BEGIN
  SELECT * INTO item FROM public.leads l WHERE l.id=p_id FOR UPDATE;
  IF item.id IS NULL THEN RAISE EXCEPTION 'Lead not found.' USING ERRCODE='PT404'; END IF;
  IF item.status IN ('Closed','Converted') THEN
    RAISE EXCEPTION 'This lead cannot be converted.' USING ERRCODE='PT409';
  END IF;
  SELECT u.id INTO account FROM public.users u
    WHERE u.email=item.email AND u.role='customer' AND u.is_active AND u.email_verified_at IS NOT NULL;
  IF account IS NULL THEN
    RAISE EXCEPTION 'No verified customer account uses this email. Ask the person to register first.' USING ERRCODE='PT409';
  END IF;
  UPDATE public.leads SET status='Converted',converted_user_id=account,converted_at=now(),updated_at=clock_timestamp()
    WHERE id=p_id;
  INSERT INTO public.lead_events(id,lead_id,actor_id,event_type) VALUES(gen_random_uuid(),p_id,actor,'lead.converted');
  PERFORM public.app_audit_event('lead.converted',p_id::text,jsonb_build_object('customerId',account));
END
$$;

-- Content functions ----------------------------------------------------------------

CREATE FUNCTION app_save_content_item(p_id uuid,p_kind text,p_title text,p_body text,p_position integer,p_published boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
BEGIN
  INSERT INTO public.content_items(id,kind,title,body,position,published,updated_by)
  VALUES(p_id,p_kind,p_title,p_body,p_position,p_published,actor)
  ON CONFLICT(id) DO UPDATE SET title=EXCLUDED.title,body=EXCLUDED.body,position=EXCLUDED.position,
    published=EXCLUDED.published,updated_by=actor,updated_at=now();
  PERFORM public.app_audit_event('content.saved',p_id::text,jsonb_build_object('kind',p_kind,'published',p_published));
END
$$;

CREATE FUNCTION app_save_company_settings(p_name text,p_email text,p_phone text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_require_admin();
BEGIN
  IF length(btrim(COALESCE(p_name,''))) NOT BETWEEN 1 AND 120 OR length(p_email)>254 OR length(p_phone)>40 THEN
    RAISE EXCEPTION 'Check the company settings.' USING ERRCODE='PT400';
  END IF;
  UPDATE public.company_settings SET display_name=btrim(p_name),support_email=btrim(p_email),
    support_phone=btrim(p_phone),updated_by=actor,updated_at=now();
  PERFORM public.app_audit_event('content.company_settings_saved',NULL,'{}'::jsonb);
END
$$;

DO $$
DECLARE fn regprocedure;
DECLARE helpers text[] := ARRAY['app_require_admin','app_active_staff','app_audit_event','app_within_rate'];
DECLARE exposed text[] := ARRAY['app_create_support_request','app_update_support_request','app_reply_support_request',
  'app_submit_lead','app_update_lead','app_schedule_appointment','app_cancel_appointment','app_convert_lead',
  'app_save_content_item','app_save_company_settings'];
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
