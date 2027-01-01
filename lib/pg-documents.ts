import { deploymentEnvironment } from "@/lib/deployment.mjs";
import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { Actor } from "@/lib/auth";
import {
  documentStore, InfectedDocumentError, maximumDocumentBytes, quarantineAndStore, readStoredDocument,
  removeStoredDocument, ScannerUnavailableError, validateDocument,
} from "@/lib/document-storage";
import { documentStorageLimitBytes } from "@/lib/document-storage-limit.mjs";
import { StorageUnavailableError } from "@/lib/object-store.mjs";
import { pgRefusal } from "@/lib/pg-errors";
import { pgQuery, withPgActor } from "@/lib/postgres";

const optionalId = z.union([z.literal(""), z.string().uuid()]);
const fields = z.object({
  applicationId: z.string().uuid(),
  category: z.string().min(1).max(40),
  replaceDocumentId: optionalId,
  requestId: optionalId,
});

function fail(status: number, error: string): NextResponse {
  return NextResponse.json({ error }, { status });
}

/** Authorise, validate, scan, then record. A file is kept only if its database row exists. */
export async function uploadPostgresDocument(actor: Actor, request: NextRequest, contentLength: number): Promise<NextResponse> {
  if (actor.role !== "customer" && actor.role !== "tax_preparer") return fail(403, "You are not authorized to perform this action.");
  let storageLimitBytes: number | null;
  try {
    storageLimitBytes = documentStorageLimitBytes();
  } catch (error) {
    console.error("Document storage limit configuration is invalid", { errorName: error instanceof Error ? error.name : "UnknownError" });
    return fail(503, "Document storage capacity is not configured correctly.");
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail(400, "Upload form could not be read.");
  }
  const parsed = fields.safeParse({
    applicationId: String(form.get("applicationId") ?? ""),
    category: String(form.get("category") ?? ""),
    replaceDocumentId: String(form.get("replaceDocumentId") ?? ""),
    requestId: String(form.get("requestId") ?? ""),
  });
  const upload = form.get("file");
  if (!parsed.success || !(upload instanceof File)) return fail(400, "Choose a filing, supported document category, and file.");
  if (upload.size <= 0 || upload.size > maximumDocumentBytes || contentLength > maximumDocumentBytes + 128_000) {
    return fail(413, "File must be between 1 byte and 10 MB.");
  }
  const { applicationId, category } = parsed.data;
  const replaces = parsed.data.replaceDocumentId || null;
  const requestId = parsed.data.requestId || null;
  try {
    await withPgActor(actor.id, (client) =>
      client.query("SELECT app_check_document_upload($1,$2,$3,$4)", [applicationId, category, replaces, requestId]));
    const bytes = Buffer.from(await upload.arrayBuffer());
    if (bytes.length !== upload.size || !validateDocument(bytes, upload.type)) {
      return fail(415, "File content must match a supported PDF, JPEG, or PNG type.");
    }
    // Staging holds no real documents: each file has to declare itself synthetic.
    if (deploymentEnvironment() === "staging" && !bytes.includes("PROTAXFILER-SYNTHETIC")) {
      return fail(422, "This environment accepts synthetic files only. The file must contain the text PROTAXFILER-SYNTHETIC.");
    }
    const installation = (await pgQuery<{ id: string }>("SELECT id FROM storage_installation")).rows[0].id;
    let stored;
    try {
      stored = await quarantineAndStore(bytes, { installation });
    } catch (error) {
      const reason = error instanceof InfectedDocumentError ? "infected" : error instanceof ScannerUnavailableError ? "scanner_unavailable" : null;
      if (reason) await withPgActor(actor.id, (client) => client.query("SELECT app_record_upload_rejection($1,$2)", [applicationId, reason]));
      throw error;
    }
    try {
      await withPgActor(actor.id, (client) =>
        client.query("SELECT app_register_document($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [
          stored.id, applicationId, category, replaces, requestId, upload.type, bytes.length, stored.sha256, stored.scanEngine,
          documentStore().kind, storageLimitBytes,
        ]));
    } catch (error) {
      if (isDefiniteRollback(error)) await discardUnrecorded(actor, stored.id);
      else console.error("Upload outcome unknown; stored object left for reconciliation", { documentId: stored.id });
      throw error;
    }
    return NextResponse.json({ ok: true, documentId: stored.id, status: "pending_review", message: "Document scanned and saved for staff review." }, { status: 201 });
  } catch (error) {
    if (error instanceof ScannerUnavailableError) return fail(503, "Upload stopped: a trusted local malware scanner is unavailable or could not verify a clean file. No document was saved.");
    if (error instanceof InfectedDocumentError) return fail(422, "The local malware scanner detected a threat. The file was not saved.");
    if (error instanceof StorageUnavailableError) return fail(503, "Private document storage is unavailable. No document was saved.");
    const refusal = pgRefusal(error);
    if (refusal) return refusal;
    console.error("PostgreSQL document upload failed", { errorName: error instanceof Error ? error.name : "UnknownError" });
    return fail(503, "The document could not be saved. No document was recorded.");
  }
}

/**
 * True when the server itself reported the failure, so the transaction did not commit.
 * A dropped connection or a shutdown can hide a commit, and is never treated as certain.
 */
function isDefiniteRollback(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "severity" in error && "code" in error ? String(error.code) : "";
  return code !== "" && !code.startsWith("08") && !code.startsWith("57") && code !== "40003";
}

/**
 * A lost commit acknowledgement can leave a committed row behind an error, so the file is
 * removed only when the database confirms there is no row. Otherwise it stays for
 * scripts/reconcile-documents.mjs, which is safer than deleting recorded evidence.
 */
async function discardUnrecorded(actor: Actor, documentId: string): Promise<void> {
  try {
    const recorded = await withPgActor(actor.id, (client) => client.query("SELECT 1 FROM documents WHERE id=$1", [documentId]));
    if (!recorded.rowCount) await removeStoredDocument(`${documentId}.blob`);
  } catch {
    console.error("Upload outcome unknown; stored object left for reconciliation", { documentId });
  }
}

export async function downloadPostgresDocument(actor: Actor, id: string, wantsPreview: boolean): Promise<NextResponse> {
  if (!z.string().uuid().safeParse(id).success) return fail(404, "Document not found.");
  try {
    const document = await withPgActor(actor.id, async (client) => {
      const result = await client.query<{ object_name: string; mime_type: string; safe_name: string; sha256: string; byte_size: number; storage_backend: string }>(
        "SELECT object_name,mime_type,safe_name,sha256,byte_size,storage_backend FROM app_authorize_document($1)", [id]);
      return result.rows[0];
    });
    if (!document) return fail(404, "Document not found.");
    const record = (action: string) => withPgActor(actor.id, (client) =>
      client.query("SELECT app_record_document_access($1,$2)", [id, action]));
    // A record held by the other adapter is never looked for elsewhere.
    if (document.storage_backend !== documentStore().kind) {
      return fail(409, "This file has not been transferred to the configured document storage, so it was not sent.");
    }
    const bytes = await readStoredDocument(document.object_name);
    if (!bytes || bytes.length !== document.byte_size || createHash("sha256").update(bytes).digest("hex") !== document.sha256) {
      await record("document.integrity_failed");
      return fail(409, "This stored file is missing or failed its integrity check, so it was not sent.");
    }
    const preview = wantsPreview && document.mime_type !== "application/pdf";
    await record(preview ? "document.previewed" : "document.downloaded");
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": document.mime_type,
        "Content-Length": String(bytes.length),
        "Content-Disposition": `${preview ? "inline" : "attachment"}; filename="${document.safe_name.replace(/[^a-zA-Z0-9 ._-]/g, "_")}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    if (error instanceof StorageUnavailableError) return fail(503, "Private document storage is unavailable.");
    console.error("PostgreSQL document access failed", { errorName: error instanceof Error ? error.name : "UnknownError" });
    return pgRefusal(error) ?? fail(503, "The document could not be retrieved.");
  }
}
