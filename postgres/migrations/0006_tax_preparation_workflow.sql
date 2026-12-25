-- Phase 5A.4: documents, filing lifecycle, preparation, independent review and messaging.
--
-- The runtime role may only read these tables (filtered by forced RLS). Every change
-- goes through a SECURITY DEFINER function that re-checks the actor, assignment and
-- filing status. The application server remains trusted infrastructure: it verifies
-- and scans file bytes, and the database records what the server reports about them.
--
-- Business errors use SQLSTATE PT400/PT403/PT404/PT409 with a user-safe message.

ALTER TABLE applications ADD CONSTRAINT applications_independent_reviewer
  CHECK (assigned_preparer_id IS NULL OR assigned_reviewer_id IS NULL OR assigned_preparer_id<>assigned_reviewer_id);

CREATE TABLE document_requests (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  requested_by uuid NOT NULL REFERENCES users(id),
  category text NOT NULL CHECK (category IN ('W-2','1099','1098','Mortgage interest','Charitable contributions','Other supporting document')),
  instructions text NOT NULL CHECK (length(instructions) BETWEEN 1 AND 1000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','fulfilled','cancelled')),
  fulfilled_by_document_id uuid,
  fulfilled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX document_requests_application_idx ON document_requests(application_id,status);

CREATE TABLE documents (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL,
  customer_id uuid NOT NULL REFERENCES users(id),
  tax_year integer NOT NULL,
  category text NOT NULL CHECK (category IN ('W-2','1099','1098','Mortgage interest','Charitable contributions','Prepared return','Other supporting document')),
  safe_name text NOT NULL,
  object_name text NOT NULL UNIQUE,
  mime_type text NOT NULL CHECK (mime_type IN ('application/pdf','image/jpeg','image/png')),
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 10485760),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review','approved','rejected','superseded')),
  review_note text,
  version_number integer NOT NULL CHECK (version_number>0),
  replaces_document_id uuid REFERENCES documents(id),
  request_id uuid REFERENCES document_requests(id),
  uploaded_by uuid NOT NULL REFERENCES users(id),
  scan_engine text NOT NULL CHECK (length(scan_engine)>0),
  scanned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reviewed_by uuid REFERENCES users(id),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (application_id,tax_year) REFERENCES applications(id,tax_year) ON DELETE CASCADE,
  CONSTRAINT documents_return_not_self_reviewed
    CHECK (category<>'Prepared return' OR reviewed_by IS NULL OR reviewed_by<>uploaded_by)
);
CREATE INDEX documents_application_idx ON documents(application_id,category,created_at);
-- At most one live replacement per version, even under concurrent uploads.
CREATE UNIQUE INDEX documents_single_replacement_idx ON documents(replaces_document_id)
  WHERE replaces_document_id IS NOT NULL AND status<>'rejected';

CREATE TABLE preparation_tasks (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  assigned_to uuid REFERENCES users(id),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  details text NOT NULL DEFAULT '' CHECK (length(details)<=1000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','completed','blocked')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX preparation_tasks_application_idx ON preparation_tasks(application_id);

-- Append-only decisions, each bound to the exact return version that was reviewed.
CREATE TABLE return_reviews (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_number integer NOT NULL,
  sha256 text NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id),
  stage text NOT NULL CHECK (stage IN ('quality','customer')),
  decision text NOT NULL CHECK (decision IN ('approved','changes_requested','acknowledged')),
  note text NOT NULL DEFAULT '',
  checklist_verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX return_reviews_application_idx ON return_reviews(application_id,created_at);

CREATE TABLE application_messages (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  sender_id uuid NOT NULL REFERENCES users(id),
  sender_name text NOT NULL,
  sender_role text NOT NULL,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  visibility text NOT NULL CHECK (visibility IN ('customer','internal')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX application_messages_idx ON application_messages(application_id,created_at);

CREATE TABLE message_reads (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_at timestamptz NOT NULL,
  PRIMARY KEY (application_id,user_id)
);

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['document_requests','documents','preparation_tasks','return_reviews','application_messages','message_reads']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',name);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, protaxfiler_app',name);
  END LOOP;
END
$$;

-- Each policy also inherits the applications policy through the EXISTS subquery.
CREATE POLICY document_requests_select ON document_requests FOR SELECT
  USING (EXISTS (SELECT 1 FROM applications a WHERE a.id=application_id));

CREATE POLICY documents_select ON documents FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM applications a WHERE a.id=application_id AND (
      app_actor_role() IN ('tax_preparer','tax_reviewer','administrator','super_administrator')
      OR documents.category<>'Prepared return'
      OR (documents.status='approved' AND a.status IN ('Ready for Customer Review','Customer Acknowledged Review'))
    )
  ));

CREATE POLICY preparation_tasks_select ON preparation_tasks FOR SELECT
  USING (
    app_actor_role() IN ('tax_preparer','tax_reviewer','administrator','super_administrator')
    AND EXISTS (SELECT 1 FROM applications a WHERE a.id=application_id)
  );

CREATE POLICY return_reviews_select ON return_reviews FOR SELECT
  USING (
    EXISTS (SELECT 1 FROM applications a WHERE a.id=application_id)
    AND (stage='customer' OR app_actor_role() IN ('tax_preparer','tax_reviewer','administrator','super_administrator'))
  );

CREATE POLICY application_messages_select ON application_messages FOR SELECT
  USING (
    EXISTS (SELECT 1 FROM applications a WHERE a.id=application_id)
    AND (visibility='customer' OR app_actor_role() IN ('tax_preparer','tax_reviewer','administrator','super_administrator'))
  );

CREATE POLICY message_reads_select ON message_reads FOR SELECT USING (user_id=app_actor_id());

-- object_name is deliberately not readable; only app_authorize_document returns it.
GRANT SELECT (id,application_id,customer_id,tax_year,category,safe_name,mime_type,byte_size,sha256,status,
  review_note,version_number,replaces_document_id,request_id,uploaded_by,scan_engine,scanned_at,reviewed_at,created_at)
  ON documents TO protaxfiler_app;
GRANT SELECT ON document_requests,preparation_tasks,return_reviews,application_messages,message_reads TO protaxfiler_app;

-- Internal helpers ---------------------------------------------------------------

-- The actor's current relationship to a filing: customer, preparer, reviewer, admin or NULL.
CREATE FUNCTION app_filing_relation(p_application_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN public.app_actor_role() IN ('administrator','super_administrator') THEN 'admin'
    WHEN public.app_actor_role()='tax_preparer' AND a.assigned_preparer_id=public.app_actor_id() THEN 'preparer'
    WHEN public.app_actor_role()='tax_reviewer' AND a.assigned_reviewer_id=public.app_actor_id() THEN 'reviewer'
    WHEN public.app_actor_role()='customer' AND a.customer_id=public.app_actor_id() THEN 'customer'
  END
  FROM public.applications a WHERE a.id=p_application_id
$$;

CREATE FUNCTION app_record_filing_event(
  p_application_id uuid,p_event text,p_from text,p_to text,p_details jsonb,p_target text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public.application_events(id,application_id,actor_id,event_type,from_status,to_status,details_json)
  VALUES(gen_random_uuid(),p_application_id,public.app_actor_id(),p_event,p_from,p_to,COALESCE(p_details,'{}'::jsonb));
  INSERT INTO public.audit_logs(actor_id,action,target_id,details_json)
  VALUES(public.app_actor_id(),p_event,p_target,
    COALESCE(p_details,'{}'::jsonb)-'reason'||jsonb_build_object('applicationId',p_application_id));
END
$$;

CREATE FUNCTION app_set_filing_status(p_application_id uuid,p_from text,p_to text,p_reason text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.applications SET status=p_to,updated_at=now(),
    submitted_at=CASE WHEN p_to='Submitted' THEN now() ELSE submitted_at END,
    progress=CASE p_to WHEN 'Submitted' THEN GREATEST(progress,60) WHEN 'Ready for Customer Review' THEN GREATEST(progress,90)
      WHEN 'Customer Acknowledged Review' THEN 100 ELSE progress END
    WHERE id=p_application_id;
  PERFORM public.app_record_filing_event(p_application_id,'filing.status_changed',p_from,p_to,
    CASE WHEN p_reason='' THEN '{}'::jsonb ELSE jsonb_build_object('reason',p_reason) END,p_application_id::text);
END
$$;

-- The single definition of who may move a filing from which status to which.
CREATE FUNCTION app_transition_targets(p_application_id uuid)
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
      -- Only the assigned preparer submits their own work for independent review.
      IF relation='preparer' AND current_status='In Preparation' THEN
        targets := targets || 'Ready for Quality Review'::text;
      END IF;
    END IF;
    IF relation='admin' AND current_status NOT IN ('Cancelled','Completed','Customer Acknowledged Review') THEN
      targets := targets || 'Cancelled'::text;
    END IF;
  END IF;
  RETURN targets;
END
$$;

-- Filing lifecycle ---------------------------------------------------------------

CREATE FUNCTION app_submit_filing(p_application_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE filing public.applications%ROWTYPE;
DECLARE sources jsonb;
BEGIN
  SELECT * INTO filing FROM public.applications a WHERE a.id=p_application_id FOR UPDATE;
  IF NOT FOUND OR public.app_filing_relation(p_application_id) IS DISTINCT FROM 'customer' THEN
    RAISE EXCEPTION 'Filing not found.' USING ERRCODE='PT404';
  END IF;
  IF filing.status NOT IN ('In Progress','Awaiting Customer Documents') THEN
    RAISE EXCEPTION 'This filing cannot be submitted in its current status.' USING ERRCODE='PT409';
  END IF;
  sources := filing.questionnaire_json->'incomeSources';
  IF jsonb_typeof(filing.questionnaire_json->'filingStatus') IS DISTINCT FROM 'string'
    OR COALESCE(filing.questionnaire_json->>'filingStatus','')=''
    OR jsonb_typeof(sources) IS DISTINCT FROM 'array' OR jsonb_array_length(sources)=0 THEN
    RAISE EXCEPTION 'Complete the filing status and income sources in the questionnaire before submitting.' USING ERRCODE='PT409';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.documents d WHERE d.application_id=p_application_id
      AND d.category<>'Prepared return' AND d.status IN ('pending_review','approved')) THEN
    RAISE EXCEPTION 'Upload at least one supporting document before submitting.' USING ERRCODE='PT409';
  END IF;
  IF sources ? 'W-2 wages' AND NOT EXISTS (SELECT 1 FROM public.documents d WHERE d.application_id=p_application_id
      AND d.category='W-2' AND d.status IN ('pending_review','approved')) THEN
    RAISE EXCEPTION 'Upload a W-2 for the wage income listed in your questionnaire.' USING ERRCODE='PT409';
  END IF;
  IF sources ?| ARRAY['Interest/dividends','Retirement'] AND NOT EXISTS (SELECT 1 FROM public.documents d
      WHERE d.application_id=p_application_id AND d.category='1099' AND d.status IN ('pending_review','approved')) THEN
    RAISE EXCEPTION 'Upload a 1099 for the income listed in your questionnaire.' USING ERRCODE='PT409';
  END IF;
  IF EXISTS (SELECT 1 FROM public.document_requests r WHERE r.application_id=p_application_id AND r.status='open'
      AND NOT EXISTS (SELECT 1 FROM public.documents d WHERE d.request_id=r.id AND d.status IN ('pending_review','approved'))) THEN
    RAISE EXCEPTION 'Upload the documents your tax professional requested before submitting.' USING ERRCODE='PT409';
  END IF;
  PERFORM public.app_set_filing_status(p_application_id,filing.status,'Submitted','');
END
$$;

CREATE FUNCTION app_transition_filing(p_application_id uuid,p_to text,p_reason text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE filing public.applications%ROWTYPE;
DECLARE reason text := btrim(COALESCE(p_reason,''));
BEGIN
  SELECT * INTO filing FROM public.applications a WHERE a.id=p_application_id FOR UPDATE;
  IF NOT FOUND OR public.app_filing_relation(p_application_id) IS NULL THEN
    RAISE EXCEPTION 'Filing not found or not assigned to you.' USING ERRCODE='PT404';
  END IF;
  IF public.app_filing_relation(p_application_id)='customer' THEN
    RAISE EXCEPTION 'Customers cannot change filing statuses.' USING ERRCODE='PT403';
  END IF;
  IF p_to IS NULL OR NOT (p_to = ANY(public.app_transition_targets(p_application_id))) THEN
    RAISE EXCEPTION 'That status change is not permitted from "%" for your role.', filing.status USING ERRCODE='PT403';
  END IF;
  IF length(reason)>1000 OR (reason='' AND (p_to IN ('Awaiting Customer Documents','On Hold','Cancelled')
      OR (filing.status='Ready for Customer Review' AND p_to='In Preparation'))) THEN
    RAISE EXCEPTION 'Enter a reason (up to 1,000 characters) for this status change.' USING ERRCODE='PT400';
  END IF;
  IF p_to='Ready for Quality Review' AND filing.status='In Preparation' THEN
    IF filing.assigned_reviewer_id IS NULL THEN
      RAISE EXCEPTION 'An independent reviewer must be assigned first.' USING ERRCODE='PT409';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.documents d WHERE d.application_id=p_application_id
        AND d.category='Prepared return' AND d.status='pending_review') THEN
      RAISE EXCEPTION 'Upload a new prepared return before requesting quality review.' USING ERRCODE='PT409';
    END IF;
    IF EXISTS (SELECT 1 FROM public.documents d WHERE d.application_id=p_application_id
        AND d.category<>'Prepared return' AND d.status='pending_review') THEN
      RAISE EXCEPTION 'Review every customer document before requesting quality review.' USING ERRCODE='PT409';
    END IF;
    IF EXISTS (SELECT 1 FROM public.document_requests r WHERE r.application_id=p_application_id AND r.status='open') THEN
      RAISE EXCEPTION 'A document request is still open.' USING ERRCODE='PT409';
    END IF;
    IF EXISTS (SELECT 1 FROM public.preparation_tasks t WHERE t.application_id=p_application_id AND t.status<>'completed') THEN
      RAISE EXCEPTION 'Complete every preparation task before requesting quality review.' USING ERRCODE='PT409';
    END IF;
  END IF;
  PERFORM public.app_set_filing_status(p_application_id,filing.status,p_to,reason);
END
$$;

-- Documents ----------------------------------------------------------------------

-- Authorises an upload before the file is scanned, and again when it is recorded.
CREATE FUNCTION app_check_document_upload(
  p_application_id uuid,p_category text,p_replaces uuid,p_request uuid
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE filing public.applications%ROWTYPE;
DECLARE relation text := public.app_filing_relation(p_application_id);
DECLARE prior public.documents%ROWTYPE;
BEGIN
  SELECT * INTO filing FROM public.applications a WHERE a.id=p_application_id;
  IF NOT FOUND OR relation IS NULL THEN
    RAISE EXCEPTION 'Filing not found.' USING ERRCODE='PT404';
  END IF;
  IF p_category IS NULL OR p_category NOT IN ('W-2','1099','1098','Mortgage interest','Charitable contributions','Prepared return','Other supporting document') THEN
    RAISE EXCEPTION 'Choose a supported document category.' USING ERRCODE='PT400';
  END IF;
  IF p_category='Prepared return' THEN
    IF relation<>'preparer' THEN
      RAISE EXCEPTION 'Only the assigned preparer can upload a prepared return.' USING ERRCODE='PT403';
    END IF;
    IF filing.status NOT IN ('In Preparation','Needs Preparation Changes') THEN
      RAISE EXCEPTION 'A prepared return can only be uploaded while the filing is in preparation.' USING ERRCODE='PT409';
    END IF;
    IF p_request IS NOT NULL THEN
      RAISE EXCEPTION 'Prepared returns cannot fulfil customer document requests.' USING ERRCODE='PT400';
    END IF;
    RETURN;
  END IF;
  IF relation<>'customer' THEN
    RAISE EXCEPTION 'You are not authorized to upload to this filing.' USING ERRCODE='PT403';
  END IF;
  IF filing.status NOT IN ('Draft','In Progress','Submitted','In Preparation','Awaiting Customer Documents') THEN
    RAISE EXCEPTION 'Documents cannot be added to this filing status.' USING ERRCODE='PT409';
  END IF;
  IF p_request IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.document_requests r
      WHERE r.id=p_request AND r.application_id=p_application_id AND r.status='open' AND r.category=p_category) THEN
    RAISE EXCEPTION 'This document request is closed or does not match the selected category.' USING ERRCODE='PT409';
  END IF;
  IF p_replaces IS NOT NULL THEN
    SELECT * INTO prior FROM public.documents d WHERE d.id=p_replaces AND d.application_id=p_application_id;
    IF NOT FOUND OR prior.category<>p_category THEN
      RAISE EXCEPTION 'Replacement must be the same document category and tax year.' USING ERRCODE='PT404';
    END IF;
    IF prior.status='superseded' OR EXISTS (SELECT 1 FROM public.documents d
        WHERE d.replaces_document_id=p_replaces AND d.status<>'rejected') THEN
      RAISE EXCEPTION 'This version has already been replaced. Reload the document history.' USING ERRCODE='PT409';
    END IF;
  END IF;
END
$$;

CREATE FUNCTION app_register_document(
  p_id uuid,p_application_id uuid,p_category text,p_replaces uuid,p_request uuid,
  p_mime text,p_size integer,p_sha256 text,p_scan_engine text
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE filing public.applications%ROWTYPE;
DECLARE replaced uuid := p_replaces;
DECLARE linked uuid := p_request;
DECLARE next_version integer := 1;
BEGIN
  -- The row lock serialises concurrent uploads and status changes for this filing.
  SELECT * INTO filing FROM public.applications a WHERE a.id=p_application_id FOR UPDATE;
  PERFORM public.app_check_document_upload(p_application_id,p_category,p_replaces,p_request);
  IF p_category='Prepared return' THEN
    SELECT d.id,d.version_number+1 INTO replaced,next_version FROM public.documents d
      WHERE d.application_id=p_application_id AND d.category='Prepared return'
      ORDER BY d.version_number DESC LIMIT 1;
    next_version := COALESCE(next_version,1);
    -- A new version invalidates every earlier approval of this return.
    UPDATE public.documents SET status='superseded'
      WHERE application_id=p_application_id AND category='Prepared return' AND status IN ('approved','pending_review');
  ELSE
    IF replaced IS NOT NULL THEN
      SELECT d.version_number+1 INTO next_version FROM public.documents d WHERE d.id=replaced;
    END IF;
    IF linked IS NULL THEN
      SELECT r.id INTO linked FROM public.document_requests r
        WHERE r.application_id=p_application_id AND r.status='open' AND r.category=p_category
        ORDER BY r.created_at LIMIT 1;
    END IF;
  END IF;
  INSERT INTO public.documents(id,application_id,customer_id,tax_year,category,safe_name,object_name,mime_type,
    byte_size,sha256,version_number,replaces_document_id,request_id,uploaded_by,scan_engine)
  VALUES(p_id,p_application_id,filing.customer_id,filing.tax_year,p_category,p_category||' v'||next_version,
    p_id::text||'.blob',p_mime,p_size,p_sha256,next_version,replaced,linked,public.app_actor_id(),p_scan_engine);
  PERFORM public.app_record_filing_event(p_application_id,'document.uploaded',NULL,NULL,
    jsonb_build_object('documentId',p_id,'category',p_category,'version',next_version,'sha256',p_sha256),p_id::text);
  RETURN next_version;
END
$$;

-- Returns storage details only to someone currently allowed to read this version.
CREATE FUNCTION app_authorize_document(p_document_id uuid)
RETURNS TABLE(object_name text,mime_type text,safe_name text,sha256 text,byte_size integer)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT d.object_name,d.mime_type,d.safe_name,d.sha256,d.byte_size
  FROM public.documents d JOIN public.applications a ON a.id=d.application_id
  WHERE d.id=p_document_id AND (
    public.app_filing_relation(d.application_id) IN ('admin','preparer','reviewer')
    OR (public.app_filing_relation(d.application_id)='customer' AND (
      d.category<>'Prepared return'
      OR (d.status='approved' AND a.status IN ('Ready for Customer Review','Customer Acknowledged Review'))
    ))
  )
$$;

CREATE FUNCTION app_record_document_access(p_document_id uuid,p_action text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('document.previewed','document.downloaded','document.integrity_failed')
    OR NOT EXISTS (SELECT 1 FROM public.app_authorize_document(p_document_id)) THEN
    RAISE EXCEPTION 'Document not found.' USING ERRCODE='PT404';
  END IF;
  INSERT INTO public.audit_logs(actor_id,action,target_id) VALUES(public.app_actor_id(),p_action,p_document_id::text);
END
$$;

CREATE FUNCTION app_request_document(p_id uuid,p_application_id uuid,p_category text,p_instructions text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE filing public.applications%ROWTYPE;
DECLARE relation text;
BEGIN
  SELECT * INTO filing FROM public.applications a WHERE a.id=p_application_id FOR UPDATE;
  relation := public.app_filing_relation(p_application_id);
  IF filing.id IS NULL OR relation IS NULL OR relation='customer' THEN
    RAISE EXCEPTION 'Filing not found or not assigned to you.' USING ERRCODE='PT404';
  END IF;
  IF filing.status IN ('Cancelled','Completed','Customer Acknowledged Review') THEN
    RAISE EXCEPTION 'Documents cannot be requested for this filing status.' USING ERRCODE='PT409';
  END IF;
  INSERT INTO public.document_requests(id,application_id,requested_by,category,instructions)
  VALUES(p_id,p_application_id,public.app_actor_id(),p_category,p_instructions);
  PERFORM public.app_record_filing_event(p_application_id,'document.requested',NULL,NULL,
    jsonb_build_object('requestId',p_id,'category',p_category),p_id::text);
END
$$;

-- Accepts or rejects a scanned document. Deciding a prepared return is the quality review.
CREATE FUNCTION app_review_document(
  p_document_id uuid,p_decision text,p_note text,p_checklist_verified boolean
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE filing public.applications%ROWTYPE;
DECLARE document public.documents%ROWTYPE;
DECLARE relation text;
DECLARE actor uuid := public.app_actor_id();
DECLARE note text := btrim(COALESCE(p_note,''));
BEGIN
  SELECT a.* INTO filing FROM public.applications a
    WHERE a.id=(SELECT d.application_id FROM public.documents d WHERE d.id=p_document_id) FOR UPDATE;
  relation := public.app_filing_relation(filing.id);
  IF filing.id IS NULL OR relation IS NULL OR relation='customer' THEN
    RAISE EXCEPTION 'Document not found or not assigned to you.' USING ERRCODE='PT404';
  END IF;
  SELECT * INTO document FROM public.documents d WHERE d.id=p_document_id FOR UPDATE;
  IF p_decision IS NULL OR p_decision NOT IN ('approved','rejected') OR length(note)>1000 THEN
    RAISE EXCEPTION 'Choose a valid review decision.' USING ERRCODE='PT400';
  END IF;
  IF p_decision='rejected' AND note='' THEN
    RAISE EXCEPTION 'Enter a note explaining what must be corrected.' USING ERRCODE='PT400';
  END IF;
  IF document.status<>'pending_review' THEN
    RAISE EXCEPTION 'This version is no longer awaiting review. Reload the documents.' USING ERRCODE='PT409';
  END IF;
  IF filing.status IN ('Cancelled','On Hold') THEN
    RAISE EXCEPTION 'Documents cannot be reviewed while the filing is on hold or cancelled.' USING ERRCODE='PT409';
  END IF;
  IF document.category='Prepared return' THEN
    IF relation<>'reviewer' OR EXISTS (SELECT 1 FROM public.documents d
        WHERE d.application_id=filing.id AND d.category='Prepared return' AND d.uploaded_by=actor) THEN
      RAISE EXCEPTION 'Prepared returns require the independently assigned reviewer.' USING ERRCODE='PT403';
    END IF;
    IF filing.status<>'In Quality Review' THEN
      RAISE EXCEPTION 'Start the quality review before deciding on the prepared return.' USING ERRCODE='PT409';
    END IF;
    IF p_decision='approved' THEN
      IF p_checklist_verified IS NOT TRUE THEN
        RAISE EXCEPTION 'Confirm that the documents and preparation checklist were verified.' USING ERRCODE='PT400';
      END IF;
      IF EXISTS (SELECT 1 FROM public.preparation_tasks t WHERE t.application_id=filing.id AND t.status<>'completed')
        OR EXISTS (SELECT 1 FROM public.documents d WHERE d.application_id=filing.id
          AND d.category<>'Prepared return' AND d.status='pending_review')
        OR EXISTS (SELECT 1 FROM public.document_requests r WHERE r.application_id=filing.id AND r.status='open') THEN
        RAISE EXCEPTION 'Open tasks, requests or unreviewed documents remain.' USING ERRCODE='PT409';
      END IF;
    END IF;
  END IF;
  UPDATE public.documents SET status=p_decision,review_note=NULLIF(note,''),reviewed_by=actor,reviewed_at=now()
    WHERE id=document.id;
  IF p_decision='approved' AND document.category<>'Prepared return' THEN
    UPDATE public.documents SET status='superseded' WHERE id=document.replaces_document_id;
    UPDATE public.document_requests SET status='fulfilled',fulfilled_by_document_id=document.id,fulfilled_at=now()
      WHERE id=document.request_id AND status='open';
  END IF;
  PERFORM public.app_record_filing_event(filing.id,'document.reviewed',NULL,NULL,
    jsonb_build_object('documentId',document.id,'decision',p_decision),document.id::text);
  IF document.category='Prepared return' THEN
    INSERT INTO public.return_reviews(id,application_id,document_id,version_number,sha256,actor_id,stage,decision,note,checklist_verified)
    VALUES(gen_random_uuid(),filing.id,document.id,document.version_number,document.sha256,actor,'quality',
      CASE WHEN p_decision='approved' THEN 'approved' ELSE 'changes_requested' END,note,COALESCE(p_checklist_verified,false));
    PERFORM public.app_set_filing_status(filing.id,filing.status,
      CASE WHEN p_decision='approved' THEN 'Ready for Customer Review' ELSE 'Needs Preparation Changes' END,note);
  END IF;
END
$$;

-- Customer acknowledgement or correction request for one exact approved version.
CREATE FUNCTION app_customer_return_decision(
  p_application_id uuid,p_document_id uuid,p_decision text,p_note text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE filing public.applications%ROWTYPE;
DECLARE document public.documents%ROWTYPE;
DECLARE note text := btrim(COALESCE(p_note,''));
BEGIN
  SELECT * INTO filing FROM public.applications a WHERE a.id=p_application_id FOR UPDATE;
  IF filing.id IS NULL OR public.app_filing_relation(p_application_id) IS DISTINCT FROM 'customer' THEN
    RAISE EXCEPTION 'Filing not found.' USING ERRCODE='PT404';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('acknowledged','changes_requested') OR length(note)>1000 THEN
    RAISE EXCEPTION 'Choose a valid review response.' USING ERRCODE='PT400';
  END IF;
  IF p_decision='changes_requested' AND note='' THEN
    RAISE EXCEPTION 'Describe the correction you need.' USING ERRCODE='PT400';
  END IF;
  IF filing.status<>'Ready for Customer Review' THEN
    RAISE EXCEPTION 'Only a return marked ready for review can be answered.' USING ERRCODE='PT409';
  END IF;
  SELECT * INTO document FROM public.documents d
    WHERE d.id=p_document_id AND d.application_id=p_application_id AND d.category='Prepared return' AND d.status='approved'
      AND EXISTS (SELECT 1 FROM public.return_reviews r
        WHERE r.document_id=d.id AND r.stage='quality' AND r.decision='approved' AND r.sha256=d.sha256);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That return version is no longer current. Reload the page.' USING ERRCODE='PT409';
  END IF;
  INSERT INTO public.return_reviews(id,application_id,document_id,version_number,sha256,actor_id,stage,decision,note)
  VALUES(gen_random_uuid(),p_application_id,document.id,document.version_number,document.sha256,
    public.app_actor_id(),'customer',p_decision,note);
  PERFORM public.app_record_filing_event(p_application_id,
    CASE WHEN p_decision='acknowledged' THEN 'customer.review_acknowledged' ELSE 'customer.correction_requested' END,
    NULL,NULL,jsonb_build_object('documentId',document.id,'version',document.version_number,'legalAuthorization',false),
    document.id::text);
  IF p_decision='changes_requested' THEN
    UPDATE public.documents SET status='rejected',review_note=note WHERE id=document.id;
    PERFORM public.app_set_filing_status(p_application_id,filing.status,'Needs Preparation Changes',note);
  ELSE
    PERFORM public.app_set_filing_status(p_application_id,filing.status,'Customer Acknowledged Review','');
  END IF;
END
$$;

-- Preparation tasks --------------------------------------------------------------

CREATE FUNCTION app_create_task(p_id uuid,p_application_id uuid,p_title text,p_details text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE filing public.applications%ROWTYPE;
DECLARE relation text;
BEGIN
  SELECT * INTO filing FROM public.applications a WHERE a.id=p_application_id FOR UPDATE;
  relation := public.app_filing_relation(p_application_id);
  IF filing.id IS NULL OR relation IS NULL OR relation NOT IN ('preparer','admin') THEN
    RAISE EXCEPTION 'Filing not found or not assigned to you.' USING ERRCODE='PT404';
  END IF;
  IF filing.status NOT IN ('Submitted','In Preparation','Awaiting Customer Documents','Needs Preparation Changes') THEN
    RAISE EXCEPTION 'Tasks can only be added while the filing is being prepared.' USING ERRCODE='PT409';
  END IF;
  INSERT INTO public.preparation_tasks(id,application_id,assigned_to,title,details,created_by)
  VALUES(p_id,p_application_id,filing.assigned_preparer_id,p_title,COALESCE(p_details,''),public.app_actor_id());
  PERFORM public.app_record_filing_event(p_application_id,'task.created',NULL,NULL,
    jsonb_build_object('taskId',p_id),p_id::text);
END
$$;

CREATE FUNCTION app_update_task(p_task_id uuid,p_status text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE filing public.applications%ROWTYPE;
DECLARE relation text;
BEGIN
  SELECT a.* INTO filing FROM public.applications a
    WHERE a.id=(SELECT t.application_id FROM public.preparation_tasks t WHERE t.id=p_task_id) FOR UPDATE;
  relation := public.app_filing_relation(filing.id);
  IF filing.id IS NULL OR relation IS NULL OR relation NOT IN ('preparer','admin') THEN
    RAISE EXCEPTION 'Task not found or not assigned to you.' USING ERRCODE='PT404';
  END IF;
  IF p_status IS NULL OR p_status NOT IN ('open','in_progress','completed','blocked') THEN
    RAISE EXCEPTION 'Choose a valid task status.' USING ERRCODE='PT400';
  END IF;
  IF filing.status NOT IN ('Submitted','In Preparation','Awaiting Customer Documents','Needs Preparation Changes') THEN
    RAISE EXCEPTION 'Tasks are locked while the return is in review.' USING ERRCODE='PT409';
  END IF;
  UPDATE public.preparation_tasks SET status=p_status,updated_at=clock_timestamp() WHERE id=p_task_id;
  PERFORM public.app_record_filing_event(filing.id,'task.updated',NULL,NULL,
    jsonb_build_object('taskId',p_task_id,'status',p_status),p_task_id::text);
END
$$;

-- Messaging ----------------------------------------------------------------------

CREATE FUNCTION app_post_message(p_id uuid,p_application_id uuid,p_body text,p_internal boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE filing public.applications%ROWTYPE;
DECLARE relation text := public.app_filing_relation(p_application_id);
DECLARE sender public.users%ROWTYPE;
BEGIN
  SELECT * INTO filing FROM public.applications a WHERE a.id=p_application_id;
  IF filing.id IS NULL OR relation IS NULL THEN
    RAISE EXCEPTION 'No accessible filing is available for this message.' USING ERRCODE='PT404';
  END IF;
  IF relation='customer' AND p_internal IS NOT FALSE THEN
    RAISE EXCEPTION 'Customers cannot write internal notes.' USING ERRCODE='PT403';
  END IF;
  IF relation='customer' AND filing.assigned_preparer_id IS NULL THEN
    RAISE EXCEPTION 'A staff member must be assigned before secure messaging is available.' USING ERRCODE='PT409';
  END IF;
  SELECT * INTO sender FROM public.users u WHERE u.id=public.app_actor_id();
  INSERT INTO public.application_messages(id,application_id,sender_id,sender_name,sender_role,body,visibility)
  VALUES(p_id,p_application_id,sender.id,sender.name,sender.role,p_body,
    CASE WHEN p_internal THEN 'internal' ELSE 'customer' END);
  INSERT INTO public.audit_logs(actor_id,action,target_id,details_json)
  VALUES(sender.id,CASE WHEN p_internal THEN 'message.internal_note' ELSE 'message.created' END,p_id::text,
    jsonb_build_object('applicationId',p_application_id));
END
$$;

CREATE FUNCTION app_mark_messages_read(p_application_id uuid,p_message_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE relation text := public.app_filing_relation(p_application_id);
DECLARE seen timestamptz;
BEGIN
  SELECT m.created_at INTO seen FROM public.application_messages m
    WHERE m.id=p_message_id AND m.application_id=p_application_id
      AND (m.visibility='customer' OR relation<>'customer');
  IF relation IS NULL OR seen IS NULL THEN
    RAISE EXCEPTION 'Message not found.' USING ERRCODE='PT404';
  END IF;
  INSERT INTO public.message_reads AS r(application_id,user_id,last_read_at)
  VALUES(p_application_id,public.app_actor_id(),seen)
  ON CONFLICT(application_id,user_id) DO UPDATE SET last_read_at=GREATEST(r.last_read_at,EXCLUDED.last_read_at);
END
$$;

-- Ownership and grants -----------------------------------------------------------

DO $$
DECLARE fn regprocedure;
DECLARE helpers text[] := ARRAY['app_filing_relation','app_record_filing_event','app_set_filing_status'];
DECLARE exposed text[] := ARRAY[
  'app_transition_targets','app_submit_filing','app_transition_filing','app_check_document_upload','app_register_document',
  'app_authorize_document','app_record_document_access','app_request_document','app_review_document',
  'app_customer_return_decision','app_create_task','app_update_task','app_post_message','app_mark_messages_read'];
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
