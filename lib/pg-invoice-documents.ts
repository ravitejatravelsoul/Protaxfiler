import { NextResponse } from "next/server";
import { z } from "zod";
import { getPostgresPrincipal } from "@/lib/pg-auth";
import { pgRefusal } from "@/lib/pg-errors";
import { withPgActor } from "@/lib/postgres";
import { createTextPdf } from "@/lib/text-pdf.mjs";

const uuid = z.string().uuid();
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const reply = (body: unknown, status: number) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
});

function documentResponse(bytes: Buffer, filename: string) {
  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(bytes.length),
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}

function unavailable(error: unknown, context: string) {
  const refusal = pgRefusal(error);
  if (refusal) return refusal;
  console.error(`${context} failed`, { errorName: error instanceof Error ? error.name : "UnknownError" });
  return reply({ error: "The document is temporarily unavailable." }, 503);
}

export async function invoicePdf(rawId: string): Promise<NextResponse> {
  const id = uuid.safeParse(rawId);
  if (!id.success) return reply({ error: "Invoice not found." }, 404);
  try {
    const principal = await getPostgresPrincipal();
    if (!principal || principal.enrollmentOnly) return reply({ error: "Sign in to continue." }, 401);
    if (!["customer", "administrator", "super_administrator"].includes(principal.actor.role)) {
      return reply({ error: "You are not authorized to access this invoice." }, 403);
    }
    const invoice = await withPgActor(principal.actor.id, async (client) => (await client.query<{
      invoice_number: string; issue_date: string; due_date: string | null; description: string; customer_name: string;
      status: string; amount_cents: string; paid_cents: string; credit_cents: string; balance_cents: string;
      legal_name: string; display_name: string; business_address: string; support_email: string; support_phone: string; website_url: string;
    }>(`SELECT i.invoice_number,i.issue_date::text,i.due_date::text,i.description,i.customer_name,
        CASE WHEN i.cancelled_at IS NOT NULL THEN 'void' WHEN totals.balance_cents=0 THEN 'paid'
          WHEN totals.paid_cents+totals.credit_cents>0 THEN 'partially_paid' ELSE 'outstanding' END AS status,
        totals.amount_cents::text,totals.paid_cents::text,totals.credit_cents::text,totals.balance_cents::text,
        c.legal_name,c.display_name,c.business_address,c.support_email,c.support_phone,c.website_url
      FROM invoices i CROSS JOIN company_settings c
      CROSS JOIN LATERAL (
        SELECT COALESCE(sum(e.amount_cents) FILTER (WHERE e.kind IN ('charge','adjustment','discount')),0) AS amount_cents,
          COALESCE(-sum(e.amount_cents) FILTER (WHERE e.kind IN ('payment','payment_reversal')),0) AS paid_cents,
          COALESCE(-sum(e.amount_cents) FILTER (WHERE e.kind IN ('credit_applied','credit_reversal')),0) AS credit_cents,
          COALESCE(sum(e.amount_cents),0) AS balance_cents
        FROM invoice_entries e WHERE e.invoice_id=i.id
      ) totals WHERE i.id=$1`, [id.data])).rows[0]);
    if (!invoice) return reply({ error: "Invoice not found." }, 404);
    const name = invoice.legal_name || invoice.display_name;
    const lines = [
      name, invoice.business_address, invoice.support_email, invoice.support_phone, invoice.website_url,
      "", `INVOICE ${invoice.invoice_number}`, `Issued: ${invoice.issue_date}`,
      ...(invoice.due_date ? [`Due: ${invoice.due_date}`] : []),
      `Customer: ${invoice.customer_name}`, "", `Description: ${invoice.description}`,
      `Charges: ${money(Number(invoice.amount_cents))}`, `Payments: ${money(Number(invoice.paid_cents))}`,
      `Credits: ${money(Number(invoice.credit_cents))}`, `Balance: ${money(Number(invoice.balance_cents))}`,
      `Status: ${invoice.status.replaceAll("_", " ")}`,
      "", "This invoice reflects the recorded account ledger. No online payment has been processed.",
    ].filter((line) => line !== undefined && line !== "");
    return documentResponse(createTextPdf(lines), `invoice-${invoice.invoice_number}.pdf`);
  } catch (error) {
    return unavailable(error, "Invoice PDF generation");
  }
}

export async function paymentReceipt(rawInvoiceId: string, rawReportId: string): Promise<NextResponse> {
  const invoiceId = uuid.safeParse(rawInvoiceId);
  const reportId = uuid.safeParse(rawReportId);
  if (!invoiceId.success || !reportId.success) return reply({ error: "Receipt not found." }, 404);
  try {
    const principal = await getPostgresPrincipal();
    if (!principal || principal.enrollmentOnly) return reply({ error: "Sign in to continue." }, 401);
    if (!["customer", "administrator", "super_administrator"].includes(principal.actor.role)) {
      return reply({ error: "You are not authorized to access this receipt." }, 403);
    }
    const receipt = await withPgActor(principal.actor.id, async (client) => (await client.query<{
      invoice_number: string; issue_date: string; customer_name: string; payment_method: string;
      amount_cents: string; received_on: string; transaction_reference: string; verified_at: string;
      legal_name: string; display_name: string; support_email: string;
    }>(`SELECT i.invoice_number,i.issue_date::text,i.customer_name,p.payment_method,p.amount_cents::text,
        p.received_on::text,p.transaction_reference,p.verified_at::text,
        c.legal_name,c.display_name,c.support_email
      FROM external_payment_reports p JOIN invoices i ON i.id=p.invoice_id CROSS JOIN company_settings c
      WHERE p.id=$1 AND p.invoice_id=$2 AND p.status='verified'`, [reportId.data, invoiceId.data])).rows[0]);
    if (!receipt) return reply({ error: "Receipt not found." }, 404);
    const lines = [
      receipt.legal_name || receipt.display_name, receipt.support_email, "",
      `PAYMENT RECEIPT - INVOICE ${receipt.invoice_number}`,
      `Customer: ${receipt.customer_name}`, `Verified: ${receipt.verified_at}`,
      `Reported payment date: ${receipt.received_on}`, `Method: ${receipt.payment_method.toUpperCase()}`,
      `Amount verified: ${money(Number(receipt.amount_cents))}`,
      `Non-sensitive reference: ${receipt.transaction_reference}`,
      "", "This receipt confirms staff verification of the external payment report shown above.",
    ];
    return documentResponse(createTextPdf(lines), `receipt-${receipt.invoice_number}.pdf`);
  } catch (error) {
    return unavailable(error, "Payment receipt generation");
  }
}
