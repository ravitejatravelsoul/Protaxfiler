import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { AuthorizationError, getActor, recordAudit, requireRole } from "@/lib/auth";
import { InfectedDocumentError, maximumDocumentBytes, quarantineAndStore, removeStoredDocument, ScannerUnavailableError, validateDocument } from "@/lib/document-storage";
import { db } from "@/lib/db";
import { uploadPostgresDocument } from "@/lib/pg-documents";
import { isPostgresRuntime } from "@/lib/postgres";

const categories = new Set(["W-2", "1099", "1098", "Mortgage interest", "Charitable contributions", "Prepared return", "Other supporting document"]);

function localMutationAllowed(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host === request.nextUrl.host;
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest) {
  if (!localMutationAllowed(request)) return NextResponse.json({ error: "Request origin could not be verified." }, { status: 403 });
  if (process.env.NODE_ENV === "production" || process.env.ENABLE_LOCAL_WORKFLOWS === "false") {
    return NextResponse.json({ error: "Document upload is disabled outside the isolated local demo." }, { status: 503 });
  }
  const contentLength = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(contentLength) || contentLength <= 0 || contentLength > maximumDocumentBytes + 128_000) {
    return NextResponse.json({ error: "Upload size is invalid or exceeds the 10 MB local limit." }, { status: 413 });
  }
  const actor = await getActor();
  if (!actor) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  if (isPostgresRuntime) return uploadPostgresDocument(actor, request, contentLength);
  try {
    requireRole(actor, ["customer", "tax_preparer"]);
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json({ error: "Upload form could not be read." }, { status: 400 });
    }
    const applicationId = String(form.get("applicationId") ?? "");
    const category = String(form.get("category") ?? "");
    const replacementId = String(form.get("replaceDocumentId") ?? "");
    const requestId = String(form.get("requestId") ?? "");
    const upload = form.get("file");
    if (!applicationId || !categories.has(category) || !(upload instanceof File)) {
      return NextResponse.json({ error: "Choose a filing, supported document category, and file." }, { status: 400 });
    }
    if (upload.size <= 0 || upload.size > maximumDocumentBytes || contentLength > maximumDocumentBytes + 128_000) {
      return NextResponse.json({ error: "File must be between 1 byte and 10 MB." }, { status: 413 });
    }
    const filing = db.prepare("SELECT id,customer_id,tax_year,status,assigned_preparer_id FROM applications WHERE id=?")
      .get(applicationId) as { id: string; customer_id: string; tax_year: number; status: string; assigned_preparer_id: string | null } | undefined;
    if (!filing) return NextResponse.json({ error: "Filing not found." }, { status: 404 });
    const customerUpload = actor.role === "customer" && filing.customer_id === actor.id;
    const preparedReturnUpload = actor.role === "tax_preparer" && filing.assigned_preparer_id === actor.id && category === "Prepared return";
    if (!customerUpload && !preparedReturnUpload) return NextResponse.json({ error: "You are not authorized to upload to this filing." }, { status: 403 });
    const allowedStatuses = customerUpload
      ? ["Draft", "In Progress", "Submitted", "In Preparation", "Awaiting Customer Documents"]
      : ["In Preparation", "Needs Preparation Changes"];
    if (!allowedStatuses.includes(filing.status)) {
      return NextResponse.json({ error: "Documents cannot be added to this filing status." }, { status: 409 });
    }
    if (preparedReturnUpload && requestId) return NextResponse.json({ error: "Prepared returns cannot fulfill customer document requests." }, { status: 400 });

    let requestRecord: { id: string; category: string } | undefined;
    if (requestId) {
      requestRecord = db.prepare("SELECT id,category FROM document_requests WHERE id=? AND application_id=? AND status='open'")
        .get(requestId, filing.id) as { id: string; category: string } | undefined;
      if (!requestRecord || requestRecord.category !== category) {
        return NextResponse.json({ error: "This document request is closed or does not match the selected category." }, { status: 409 });
      }
    }

    let prior: { id: string; version_number: number; category: string; tax_year: number } | undefined;
    if (replacementId) {
      prior = db.prepare("SELECT id,version_number,category,tax_year FROM documents WHERE id=? AND application_id=? AND customer_id=? AND deleted_at IS NULL")
        .get(replacementId, filing.id, filing.customer_id) as typeof prior;
      if (!prior || prior.category !== category || prior.tax_year !== filing.tax_year) {
        return NextResponse.json({ error: "Replacement must be the same document category and tax year." }, { status: 404 });
      }
    }

    const bytes = Buffer.from(await upload.arrayBuffer());
    if (bytes.length !== upload.size || !validateDocument(bytes, upload.type)) {
      return NextResponse.json({ error: "File content must match a supported PDF, JPEG, or PNG type." }, { status: 415 });
    }
    const stored = await quarantineAndStore(bytes);
    const safeName = `${category} v${(prior?.version_number ?? 0) + 1}`;
    try {
      db.transaction(() => {
        db.prepare(`INSERT INTO documents
          (id,application_id,customer_id,category,tax_year,safe_name,object_name,mime_type,byte_size,sha256,status,version_number,replaces_document_id,request_id,uploaded_by,scan_engine,scanned_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,'pending_review',?,?,?,?,?,CURRENT_TIMESTAMP)`)
          .run(stored.id, filing.id, filing.customer_id, category, filing.tax_year, safeName, `${stored.id}.blob`, upload.type, bytes.length, stored.sha256,
            (prior?.version_number ?? 0) + 1, prior?.id ?? null, requestRecord?.id ?? null, actor.id, stored.scanEngine);
        db.prepare("INSERT INTO application_events (id,application_id,actor_id,event_type,details_json) VALUES (?,?,?,'document.uploaded',?)")
          .run(randomUUID(), filing.id, actor.id, JSON.stringify({ documentId: stored.id, category, sha256: stored.sha256 }));
        recordAudit(actor.id, "document.uploaded", stored.id, { applicationId: filing.id, category, sha256: stored.sha256 });
      })();
    } catch (error) {
      await removeStoredDocument(`${stored.id}.blob`);
      throw error;
    }
    return NextResponse.json({ ok: true, documentId: stored.id, status: "pending_review", message: "Document scanned and saved for staff review." }, { status: 201 });
  } catch (error) {
    if (error instanceof AuthorizationError) return NextResponse.json({ error: error.message }, { status: 403 });
    if (error instanceof ScannerUnavailableError) return NextResponse.json({ error: "Upload stopped: a trusted local malware scanner is unavailable or could not verify a clean file. No document was saved." }, { status: 503 });
    if (error instanceof InfectedDocumentError) return NextResponse.json({ error: "The local malware scanner detected a threat. The file was not saved." }, { status: 422 });
    throw error;
  }
}
