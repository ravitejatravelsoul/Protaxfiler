DROP FUNCTION app_register_document(uuid,uuid,text,uuid,uuid,text,integer,text,text,text);

CREATE FUNCTION app_register_document(
  p_id uuid,p_application_id uuid,p_category text,p_replaces uuid,p_request uuid,
  p_mime text,p_size integer,p_sha256 text,p_scan_engine text,
  p_storage_backend text DEFAULT 'filesystem',p_storage_limit bigint DEFAULT NULL
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE filing public.applications%ROWTYPE;
DECLARE replaced uuid := p_replaces;
DECLARE linked uuid := p_request;
DECLARE next_version integer := 1;
DECLARE used_bytes bigint;
BEGIN
  -- The row lock serialises concurrent uploads and status changes for this filing.
  SELECT * INTO filing FROM public.applications a WHERE a.id=p_application_id FOR UPDATE;
  PERFORM public.app_check_document_upload(p_application_id,p_category,p_replaces,p_request);

  IF p_storage_limit IS NOT NULL THEN
    IF p_storage_limit<10485760 THEN
      RAISE EXCEPTION 'Document storage limit must allow at least one maximum-size upload.' USING ERRCODE='PT422';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('protaxfiler-document-storage-quota',0));
    SELECT COALESCE(sum(d.byte_size),0)::bigint INTO used_bytes FROM public.documents d;
    IF used_bytes+p_size>p_storage_limit THEN
      RAISE EXCEPTION 'Private document storage limit reached. Increase the configured limit or apply the approved retention policy.' USING ERRCODE='PT413';
    END IF;
  END IF;

  IF p_category='Prepared return' THEN
    SELECT d.id,d.version_number+1 INTO replaced,next_version FROM public.documents d
      WHERE d.application_id=p_application_id AND d.category='Prepared return'
      ORDER BY d.version_number DESC LIMIT 1;
    next_version := COALESCE(next_version,1);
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

ALTER FUNCTION app_register_document(uuid,uuid,text,uuid,uuid,text,integer,text,text,text,bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_register_document(uuid,uuid,text,uuid,uuid,text,integer,text,text,text,bigint) FROM PUBLIC, protaxfiler_app;
GRANT EXECUTE ON FUNCTION app_register_document(uuid,uuid,text,uuid,uuid,text,integer,text,text,text,bigint) TO protaxfiler_app;
