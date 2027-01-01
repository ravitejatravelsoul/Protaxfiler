import assert from "node:assert/strict";
import test from "node:test";
import { createTextPdf } from "../lib/text-pdf.mjs";

test("text PDF has valid cross references and escapes user supplied content", () => {
  const pdf = createTextPdf(["Invoice (safe) \\\\ café", "Second line"]);
  const text = pdf.toString("ascii");
  assert.ok(text.startsWith("%PDF-1.4\n"));
  assert.ok(text.includes(String.raw`Invoice \(safe\) \\\\ cafe`));
  const xrefOffset = Number(text.match(/startxref\n(\d+)/)?.[1]);
  assert.equal(text.slice(xrefOffset, xrefOffset + 4), "xref");
  const rows = text.slice(xrefOffset).match(/xref\n0 \d+\n([\s\S]*?)trailer/)?.[1].trim().split("\n") ?? [];
  assert.ok(rows.length > 3);
  for (const row of rows.slice(1)) {
    const offset = Number(row.slice(0, 10));
    assert.match(text.slice(offset, offset + 7), /^\d+ 0 obj/);
  }
});

test("text PDF paginates long invoice histories", () => {
  const pdf = createTextPdf(Array.from({ length: 100 }, (_, index) => `Ledger entry ${index + 1}`));
  const text = pdf.toString("ascii");
  assert.equal((text.match(/\/Type \/Page \/Parent/g) ?? []).length, 3);
  assert.match(text, /Ledger entry 100/);
});
