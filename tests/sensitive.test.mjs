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
