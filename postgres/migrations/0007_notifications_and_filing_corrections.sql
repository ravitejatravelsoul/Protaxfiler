-- Phase 5A.5: in-app notifications, document-request cancellation and reopening of
-- acknowledged returns. No email or SMS is sent by anything in this file.

-- Notifications ------------------------------------------------------------------

CREATE TABLE user_notifications (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('application','documents','messages','support','billing','referrals','appointments','security')),
  title text NOT NULL,
  message text NOT NULL,
  href text NOT NULL CHECK (href LIKE '/%'),
  source_key text NOT NULL UNIQUE,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX user_notifications_inbox_idx ON user_notifications(user_id,read_at,created_at DESC);

CREATE TABLE notification_preferences (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('application','documents','messages','support','billing','referrals','appointments')),
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id,category)
);

ALTER TABLE user_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_notifications FORCE ROW LEVEL SECURITY;
ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_preferences FORCE ROW LEVEL SECURITY;
REVOKE ALL ON user_notifications,notification_preferences FROM PUBLIC, protaxfiler_app;
CREATE POLICY user_notifications_owner ON user_notifications FOR SELECT
  USING (user_id=app_actor_id() AND app_actor_role()<>'none');
CREATE POLICY notification_preferences_owner ON notification_preferences FOR SELECT
  USING (user_id=app_actor_id() AND app_actor_role()<>'none');
GRANT SELECT ON user_notifications,notification_preferences TO protaxfiler_app;

-- One notification per (event, recipient). Security notices ignore preferences.
CREATE FUNCTION app_notify(p_user uuid,p_category text,p_title text,p_message text,p_href text,p_source text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_user IS NULL THEN RETURN; END IF;
  IF p_category<>'security' AND EXISTS (SELECT 1 FROM public.notification_preferences n
      WHERE n.user_id=p_user AND n.category=p_category AND NOT n.enabled) THEN
    RETURN;
  END IF;
  INSERT INTO public.user_notifications(id,user_id,category,title,message,href,source_key)
  VALUES(gen_random_uuid(),p_user,p_category,p_title,p_message,p_href,p_source||':'||p_user)
  ON CONFLICT(source_key) DO NOTHING;
END
$$;

CREATE FUNCTION app_notify_admins(p_category text,p_title text,p_message text,p_href text,p_source text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE admin_id uuid;
BEGIN
  FOR admin_id IN SELECT u.id FROM public.users u
    WHERE u.is_active AND u.role IN ('administrator','super_administrator')
      AND u.id IS DISTINCT FROM public.app_actor_id()
  LOOP
    PERFORM public.app_notify(admin_id,p_category,p_title,p_message,p_href,p_source);
  END LOOP;
END
$$;

CREATE FUNCTION app_mark_notification_read(p_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.user_notifications SET read_at=COALESCE(read_at,now())
    WHERE id=p_id AND user_id=public.app_actor_id() AND public.app_actor_role()<>'none';
  IF NOT FOUND THEN RAISE EXCEPTION 'Notification not found.' USING ERRCODE='PT404'; END IF;
END
$$;

CREATE FUNCTION app_mark_all_notifications_read()
RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  UPDATE public.user_notifications SET read_at=now()
  WHERE user_id=public.app_actor_id() AND read_at IS NULL AND public.app_actor_role()<>'none'
$$;

CREATE FUNCTION app_set_notification_preference(p_category text,p_enabled boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid := public.app_actor_id();
BEGIN
  IF public.app_actor_role()='none' THEN
    RAISE EXCEPTION 'You are not authorized to perform this action.' USING ERRCODE='PT403';
  END IF;
  INSERT INTO public.notification_preferences(user_id,category,enabled) VALUES(actor,p_category,p_enabled)
  ON CONFLICT(user_id,category) DO UPDATE SET enabled=EXCLUDED.enabled,updated_at=now();
  INSERT INTO public.audit_logs(actor_id,action,target_id,details_json)
  VALUES(actor,'notification.preference_updated',actor::text,jsonb_build_object('category',p_category,'enabled',p_enabled));
END
$$;

-- Filing events and messages notify in the same transaction as the change itself.
-- Messages deliberately carry no reasons, notes or other filing content.
CREATE FUNCTION app_notify_filing_event()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE filing public.applications%ROWTYPE;
DECLARE source text := 'event:'||NEW.id;
DECLARE label text;
BEGIN
  SELECT * INTO filing FROM public.applications a WHERE a.id=NEW.application_id;
  label := 'your '||filing.tax_year||' '||lower(filing.filing_type);
  IF NEW.event_type='filing.status_changed' THEN
    IF filing.customer_id IS DISTINCT FROM NEW.actor_id THEN
      PERFORM public.app_notify(filing.customer_id,'application','Filing status updated',
        'The status of '||label||' is now: '||NEW.to_status||'.',
        CASE WHEN NEW.to_status='Ready for Customer Review' THEN '/filing-review' ELSE '/filings' END,source);
    END IF;
    IF NEW.to_status='Ready for Quality Review' THEN
      PERFORM public.app_notify(filing.assigned_reviewer_id,'application','Return ready for review',
        'A '||filing.tax_year||' filing is ready for your independent review.','/queue',source);
    ELSIF NEW.to_status IN ('Submitted','Needs Preparation Changes','Customer Acknowledged Review','In Preparation')
      AND filing.assigned_preparer_id IS DISTINCT FROM NEW.actor_id THEN
      PERFORM public.app_notify(filing.assigned_preparer_id,'application','Assigned filing updated',
        'A '||filing.tax_year||' filing is now: '||NEW.to_status||'.','/queue',source);
    END IF;
    IF NEW.to_status='Submitted' AND filing.assigned_preparer_id IS NULL THEN
      PERFORM public.app_notify_admins('application','Filing awaiting assignment',
        'A '||filing.tax_year||' filing was submitted and has no preparer.','/admin',source);
    END IF;
  ELSIF NEW.event_type='document.requested' THEN
    PERFORM public.app_notify(filing.customer_id,'documents','Document requested',
      'Your tax professional requested a document for '||label||'.','/documents',source);
  ELSIF NEW.event_type='document.request_cancelled' THEN
    PERFORM public.app_notify(filing.customer_id,'documents','Document request cancelled',
      'A document request for '||label||' is no longer needed.','/documents',source);
  ELSIF NEW.event_type='document.uploaded' AND NEW.actor_id=filing.customer_id THEN
    PERFORM public.app_notify(filing.assigned_preparer_id,'documents','Customer document uploaded',
      'A new document was added to an assigned '||filing.tax_year||' filing.','/queue',source);
  ELSIF NEW.event_type='document.reviewed' THEN
    IF EXISTS (SELECT 1 FROM public.documents d
        WHERE d.id=(NEW.details_json->>'documentId')::uuid AND d.category<>'Prepared return') THEN
      PERFORM public.app_notify(filing.customer_id,'documents','Document reviewed',
        'A document for '||label||' was '||(NEW.details_json->>'decision')||'.','/documents',source);
    END IF;
  ELSIF NEW.event_type='filing.assigned' THEN
    PERFORM public.app_notify(filing.assigned_preparer_id,'application','Filing assigned',
      'A '||filing.tax_year||' filing was assigned to you for preparation.','/queue',source);
    PERFORM public.app_notify(filing.assigned_reviewer_id,'application','Filing assigned',
      'A '||filing.tax_year||' filing was assigned to you for review.','/queue',source);
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER application_events_notify AFTER INSERT ON application_events
  FOR EACH ROW EXECUTE FUNCTION app_notify_filing_event();

CREATE FUNCTION app_notify_message()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE filing public.applications%ROWTYPE;
DECLARE source text := 'message:'||NEW.id;
DECLARE recipient uuid;
BEGIN
  SELECT * INTO filing FROM public.applications a WHERE a.id=NEW.application_id;
  IF NEW.visibility='internal' THEN
    FOREACH recipient IN ARRAY ARRAY[filing.assigned_preparer_id,filing.assigned_reviewer_id] LOOP
      IF recipient IS DISTINCT FROM NEW.sender_id THEN
        PERFORM public.app_notify(recipient,'messages','Internal filing note',
          'A staff note was added to an assigned filing.','/queue',source);
      END IF;
    END LOOP;
  ELSIF NEW.sender_id=filing.customer_id THEN
    PERFORM public.app_notify(filing.assigned_preparer_id,'messages','New customer message',
      'A customer sent a secure message about an assigned filing.','/queue',source);
  ELSE
    PERFORM public.app_notify(filing.customer_id,'messages','New secure message',
      'Your tax professional sent you a secure message.','/messages',source);
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER application_messages_notify AFTER INSERT ON application_messages
  FOR EACH ROW EXECUTE FUNCTION app_notify_message();

-- Document-request cancellation ---------------------------------------------------

ALTER TABLE document_requests
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancelled_by uuid REFERENCES users(id),
  ADD COLUMN cancel_reason text CHECK (cancel_reason IS NULL OR length(cancel_reason) BETWEEN 1 AND 1000);

CREATE FUNCTION app_cancel_document_request(p_request_id uuid,p_reason text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE filing public.applications%ROWTYPE;
DECLARE request public.document_requests%ROWTYPE;
DECLARE relation text;
DECLARE reason text := btrim(COALESCE(p_reason,''));
BEGIN
  -- Locking the filing first serialises against uploads fulfilling this request.
  SELECT a.* INTO filing FROM public.applications a
    WHERE a.id=(SELECT r.application_id FROM public.document_requests r WHERE r.id=p_request_id) FOR UPDATE;
  relation := public.app_filing_relation(filing.id);
  IF filing.id IS NULL OR relation IS NULL OR relation='customer' THEN
    RAISE EXCEPTION 'Document request not found or not assigned to you.' USING ERRCODE='PT404';
  END IF;
  SELECT * INTO request FROM public.document_requests r WHERE r.id=p_request_id FOR UPDATE;
  IF relation='reviewer' AND request.requested_by<>public.app_actor_id() THEN
    RAISE EXCEPTION 'Only the preparer, an administrator or the person who asked can cancel this request.' USING ERRCODE='PT403';
  END IF;
  IF reason='' OR length(reason)>1000 THEN
    RAISE EXCEPTION 'Enter a reason (up to 1,000 characters) for cancelling this request.' USING ERRCODE='PT400';
  END IF;
  IF request.status<>'open' THEN
    RAISE EXCEPTION 'This request is already %.', request.status USING ERRCODE='PT409';
  END IF;
  UPDATE public.document_requests SET status='cancelled',cancelled_at=clock_timestamp(),
    cancelled_by=public.app_actor_id(),cancel_reason=reason WHERE id=request.id;
  PERFORM public.app_record_filing_event(filing.id,'document.request_cancelled',NULL,NULL,
    jsonb_build_object('requestId',request.id,'category',request.category,'reason',reason),request.id::text);
END
$$;

-- Reopening an acknowledged return ------------------------------------------------

-- A customer keeps access to every version they acknowledged, even after it has been
-- reopened and superseded. Acknowledgement rows themselves are never changed.
CREATE FUNCTION app_customer_acknowledged_version(p_document_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.return_reviews r JOIN public.applications a ON a.id=r.application_id
    WHERE r.document_id=p_document_id AND r.stage='customer' AND r.decision='acknowledged'
      AND a.customer_id=public.app_actor_id()
  )
$$;

DROP POLICY documents_select ON documents;
CREATE POLICY documents_select ON documents FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM applications a WHERE a.id=application_id AND (
      app_actor_role() IN ('tax_preparer','tax_reviewer','administrator','super_administrator')
      OR documents.category<>'Prepared return'
      OR (documents.status='approved' AND a.status IN ('Ready for Customer Review','Customer Acknowledged Review'))
      OR app_customer_acknowledged_version(documents.id)
    )
  ));

CREATE OR REPLACE FUNCTION app_authorize_document(p_document_id uuid)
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
      OR public.app_customer_acknowledged_version(d.id)
    ))
  )
$$;

CREATE FUNCTION app_reopen_return(p_application_id uuid,p_reason text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE filing public.applications%ROWTYPE;
DECLARE reason text := btrim(COALESCE(p_reason,''));
BEGIN
  SELECT * INTO filing FROM public.applications a WHERE a.id=p_application_id FOR UPDATE;
  IF filing.id IS NULL OR public.app_filing_relation(p_application_id) IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Only an administrator can reopen an acknowledged return.' USING ERRCODE='PT403';
  END IF;
  IF reason='' OR length(reason)>1000 THEN
    RAISE EXCEPTION 'Enter a reason (up to 1,000 characters) for reopening this return.' USING ERRCODE='PT400';
  END IF;
  IF filing.status<>'Customer Acknowledged Review' THEN
    RAISE EXCEPTION 'Only an acknowledged return can be reopened.' USING ERRCODE='PT409';
  END IF;
  IF filing.assigned_preparer_id IS NULL OR filing.assigned_reviewer_id IS NULL THEN
    RAISE EXCEPTION 'Assign a preparer and an independent reviewer before reopening.' USING ERRCODE='PT409';
  END IF;
  PERFORM public.app_record_filing_event(filing.id,'filing.reopened',NULL,NULL,
    jsonb_build_object('reason',reason,'filedReturnAmended',false),filing.id::text);
  UPDATE public.applications SET progress=75 WHERE id=filing.id;
  PERFORM public.app_set_filing_status(filing.id,filing.status,'In Preparation',reason);
END
$$;

-- Ownership and grants -----------------------------------------------------------

DO $$
DECLARE fn regprocedure;
DECLARE helpers text[] := ARRAY['app_notify','app_notify_admins','app_notify_filing_event','app_notify_message'];
DECLARE exposed text[] := ARRAY['app_mark_notification_read','app_mark_all_notifications_read','app_set_notification_preference',
  'app_cancel_document_request','app_reopen_return','app_customer_acknowledged_version','app_authorize_document'];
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
