import { NextRequest, NextResponse } from "next/server";
import { getActor, recordAudit } from "@/lib/auth";
import { readStoredDocument } from "@/lib/document-storage";
import { db } from "@/lib/db";
import { downloadPostgresDocument } from "@/lib/pg-documents";
import { isPostgresRuntime } from "@/lib/postgres";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await getActor();
  if (!actor) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  const { id } = await params;
  if (isPostgresRuntime) return downloadPostgresDocument(actor, id, request.nextUrl.searchParams.get("preview") === "1");
  const document = db.prepare(`SELECT d.id,d.customer_id,d.application_id,d.object_name,d.mime_type,d.safe_name,d.status,d.category,d.deleted_at,
      a.assigned_preparer_id,a.assigned_reviewer_id
    FROM documents d JOIN applications a ON a.id=d.application_id
    WHERE d.id=?`).get(id) as {
      id: string; customer_id: string; application_id: string; object_name: string; mime_type: string;
      safe_name: string; status: string; category: string; deleted_at: string | null; assigned_preparer_id: string | null;
      assigned_reviewer_id: string | null;
    } | undefined;
  if (!document || document.deleted_at) return NextResponse.json({ error: "Document not found." }, { status: 404 });

  const isCustomerOwner = actor.role === "customer" && document.customer_id === actor.id;
  const isAssignedStaff = actor.role === "tax_preparer" && document.assigned_preparer_id === actor.id ||
    actor.role === "tax_reviewer" && document.assigned_reviewer_id === actor.id;
  const isAdmin = actor.role === "administrator" || actor.role === "super_administrator";
  if (!isCustomerOwner && !isAssignedStaff && !isAdmin) {
    return NextResponse.json({ error: "You are not authorized to access this document." }, { status: 403 });
  }
  if (isCustomerOwner && document.category === "Prepared return" && document.status !== "approved") {
    return NextResponse.json({ error: "Prepared returns are available to customers only after staff approval." }, { status: 403 });
  }

  const bytes = await readStoredDocument(document.object_name);
  if (!bytes) return NextResponse.json({ error: "This stored file is missing, so it was not sent." }, { status: 409 });
  const preview = request.nextUrl.searchParams.get("preview") === "1" && document.mime_type !== "application/pdf";
  recordAudit(actor.id, preview ? "document.previewed" : "document.downloaded", document.id);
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
}
