-- Phase 5B: records which storage adapter holds each document.

ALTER TABLE documents ADD COLUMN storage_backend text NOT NULL DEFAULT 'filesystem'
  CHECK (storage_backend IN ('filesystem','s3'));

-- Identifies this database on stored objects, so reconciliation never removes another database's files.
CREATE TABLE storage_installation (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  id uuid NOT NULL DEFAULT gen_random_uuid()
);
INSERT INTO storage_installation DEFAULT VALUES;
ALTER TABLE storage_installation ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_installation FORCE ROW LEVEL SECURITY;
CREATE POLICY storage_installation_read ON storage_installation FOR SELECT TO protaxfiler_app USING (true);
REVOKE ALL ON storage_installation FROM PUBLIC, protaxfiler_app;
GRANT SELECT ON storage_installation TO protaxfiler_app;

DROP FUNCTION app_register_document(uuid,uuid,text,uuid,uuid,text,integer,text,text);
CREATE FUNCTION app_register_document(
  p_id uuid,p_application_id uuid,p_category text,p_replaces uuid,p_request uuid,
  p_mime text,p_size integer,p_sha256 text,p_scan_engine text,p_storage_backend text DEFAULT 'filesystem'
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
    byte_size,sha256,version_number,replaces_document_id,request_id,uploaded_by,scan_engine,storage_backend)
  VALUES(p_id,p_application_id,filing.customer_id,filing.tax_year,p_category,p_category||' v'||next_version,
    p_id::text||'.blob',p_mime,p_size,p_sha256,next_version,replaced,linked,public.app_actor_id(),p_scan_engine,p_storage_backend);
  PERFORM public.app_record_filing_event(p_application_id,'document.uploaded',NULL,NULL,
    jsonb_build_object('documentId',p_id,'category',p_category,'version',next_version,'sha256',p_sha256),p_id::text);
  RETURN next_version;
END
$$;

-- Same authorisation rule as before; additionally says where the bytes are.
DROP FUNCTION app_authorize_document(uuid);
CREATE FUNCTION app_authorize_document(p_document_id uuid)
RETURNS TABLE(object_name text,mime_type text,safe_name text,sha256 text,byte_size integer,storage_backend text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT d.object_name,d.mime_type,d.safe_name,d.sha256,d.byte_size,d.storage_backend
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

-- Records a refused upload against a filing the caller can reach. No file name or content.
CREATE FUNCTION app_record_upload_rejection(p_application_id uuid,p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_reason NOT IN ('infected','scanner_unavailable') OR public.app_filing_relation(p_application_id) IS NULL THEN
    RAISE EXCEPTION 'Filing not found.' USING ERRCODE='PT404';
  END IF;
  INSERT INTO public.audit_logs(actor_id,action,target_id)
    VALUES(public.app_actor_id(),'document.upload_rejected_'||p_reason,p_application_id::text);
END
$$;

ALTER FUNCTION app_register_document(uuid,uuid,text,uuid,uuid,text,integer,text,text,text) OWNER TO postgres;
ALTER FUNCTION app_authorize_document(uuid) OWNER TO postgres;
ALTER FUNCTION app_record_upload_rejection(uuid,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_register_document(uuid,uuid,text,uuid,uuid,text,integer,text,text,text) FROM PUBLIC, protaxfiler_app;
REVOKE ALL ON FUNCTION app_authorize_document(uuid) FROM PUBLIC, protaxfiler_app;
REVOKE ALL ON FUNCTION app_record_upload_rejection(uuid,text) FROM PUBLIC, protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_register_document(uuid,uuid,text,uuid,uuid,text,integer,text,text,text) TO protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_authorize_document(uuid) TO protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_record_upload_rejection(uuid,text) TO protaxfiler_app;
