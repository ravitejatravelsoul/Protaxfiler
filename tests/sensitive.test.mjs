import test from "node:test";
import assert from "node:assert/strict";
import { describe, humanize, isSensitive, mask, parseRecord, redact } from "../lib/sensitive.ts";

test("identifiers and direct contact details are masked", () => {
  for (const key of ["ssn", "socialSecurityNumber", "bankAccount", "routingNumber", "dateOfBirth", "phone", "address"]) assert.ok(isSensitive(key), key);
  for (const key of ["firstName", "city", "state", "occupation", "business"]) assert.ok(!isSensitive(key), key);
  assert.equal(mask("ssn", "123-45-6789"), "•••• 6789");
  assert.equal(mask("phone", "555-0100"), "•••• 0100");
  assert.equal(mask("dob", "1990-01-31"), "Hidden");
  assert.equal(mask("address", "1 Test Street"), "Hidden street address");
});

test("free text hides identifier-like numbers and keeps ordinary ones", () => {
  assert.equal(redact("SSN 123-45-6789 for 2025"), "SSN [number hidden] for 2025");
  assert.equal(redact("account 123456789012"), "account [number hidden]");
  assert.equal(redact("Form 1099, 3 employers"), "Form 1099, 3 employers");
  const address = "customer-1798298244929-30c01f@synthetic.protaxfiler.test";
  assert.equal(redact(address), address);
  assert.equal(redact("number 123456789."), "number [number hidden].");
});

test("stored values are described in words, never as JSON", () => {
  assert.equal(describe({ hasBusiness: true, ssn: "123456789", list: ["a", "b"] }), "Has business: Yes; Ssn: •••• 6789; List: a, b");
  assert.equal(humanize("postalCode"), "Postal code");
  assert.deepEqual(parseRecord("not json"), {});
  assert.deepEqual(parseRecord("[1]"), {});
});

test("protect returns a copy with sensitive keys masked and numbers removed from text", async () => {
  const { protect, mask } = await import("../lib/sensitive.ts");
  const stored = { phone: "+1 555 010 4477", ssn: "900-00-1234", notes: "My number is 900-00-1234.", nested: [{ address: "42 Fixture Street" }] };
  const safe = JSON.stringify(protect(stored));
  for (const secret of ["900-00-1234", "555 010", "Fixture Street"]) assert.ok(!safe.includes(secret), secret);
  assert.equal(mask("phone", "•••• 4477"), "•••• 4477", "masking twice changes nothing");
});
