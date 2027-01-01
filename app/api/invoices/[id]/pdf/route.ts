import { NextResponse } from "next/server";
import { invoicePdf } from "@/lib/pg-invoice-documents";
import { isPostgresRuntime } from "@/lib/postgres";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isPostgresRuntime) return NextResponse.json({ error: "Not available in this mode." }, { status: 404 });
  return invoicePdf((await params).id);
}
