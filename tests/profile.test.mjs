import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeProfile } from "../lib/profile.ts";

const account = { name: "Casey Synthetic", email: "casey@synthetic.protaxfiler.test" };
const stored = { firstName: "Casey", lastName: "Synthetic", email: account.email, phone: "555-0100", occupation: "Synthetic designer", city: "Testville", legacyNote: "kept" };

test("editing one field preserves every other stored value", () => {
  assert.deepEqual(mergeProfile(stored, { city: "Sampleton" }, account).profile, { ...stored, city: "Sampleton" });
  assert.deepEqual(mergeProfile(stored, {}, account).profile, stored);
});

test("an empty string removes an optional field and nothing else", () => {
  const { phone, ...rest } = stored;
  assert.ok(phone);
  assert.deepEqual(mergeProfile(stored, { phone: "" }, account).profile, rest);
});

test("required fields, field limits and the account email are protected", () => {
  assert.equal(mergeProfile(stored, { firstName: " " }, account).status, 400);
  assert.equal(mergeProfile(stored, { city: "x".repeat(101) }, account).status, 400);
  assert.equal(mergeProfile(stored, { email: "other@synthetic.protaxfiler.test" }, account).status, 409);
});

test("a first save starts from the account's own name and address", () => {
  const result = mergeProfile({}, { city: "Testville" }, account);
  assert.deepEqual(result.profile, { firstName: "Casey", lastName: "Synthetic", email: account.email, city: "Testville" });
  assert.equal(result.name, "Casey Synthetic");
});
