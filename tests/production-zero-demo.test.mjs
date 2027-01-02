import assert from "node:assert/strict";
import { test } from "node:test";
import { bootstrapAdminProblems, freshDataFindings, publicTableCounts, seededPublicContent } from "../lib/production/zero-demo-audit.mjs";

test("fresh-production audit allows only migration and operational metadata rows", () => {
  assert.deepEqual(freshDataFindings([
    { table: "schema_migrations", count: 27 },
    { table: "company_settings", count: 1 },
    { table: "storage_installation", count: 1 },
    { table: "deployment_policy", count: 1 },
    { table: "applications", count: 0 },
    { table: "users", count: 0 },
  ]), []);
  assert.deepEqual(freshDataFindings([
    { table: "support_requests", count: 1 },
    { table: "unrecognized_future_table", count: 2 },
  ]), [
    { table: "support_requests", count: 1 },
    { table: "unrecognized_future_table", count: 2 },
  ]);
  assert.deepEqual(freshDataFindings([
    { table: "users", count: 1 },
    { table: "documents", count: 1 },
    { table: "invoice_entries", count: 1 },
    { table: "referral_ledger", count: 1 },
    { table: "messages", count: 1 },
  ]), [
    { table: "users", count: 1 },
    { table: "documents", count: 1 },
    { table: "invoice_entries", count: 1 },
    { table: "referral_ledger", count: 1 },
    { table: "messages", count: 1 },
  ]);
  assert.equal(seededPublicContent.length, 9);
});

test("production bootstrap rejects demo identities and placeholder credentials", () => {
  assert.deepEqual(bootstrapAdminProblems({
    email: "authorized.person@practice.staging", name: "Authorized Person",
    password: "independent-secure-phrase-987654321",
  }), []);
  assert.ok(bootstrapAdminProblems({
    email: "demo.admin@practice.staging", name: "Authorized Person",
    password: "independent-secure-phrase-987654321",
  }).some((problem) => problem.includes("EMAIL")));
  assert.ok(bootstrapAdminProblems({
    email: "authorized.person@practice.staging", name: "Synthetic Administrator",
    password: "independent-secure-phrase-987654321",
  }).some((problem) => problem.includes("NAME")));
  assert.ok(bootstrapAdminProblems({
    email: "authorized.person@practice.staging", name: "Authorized Person",
    password: "demo-credential-with-more-than-20-chars",
  }).some((problem) => problem.includes("PASSWORD")));
  assert.ok(bootstrapAdminProblems({
    email: "authorized.person@practice.staging", name: "Authorized Person",
    password: "short-password",
  }).some((problem) => problem.includes("at least 20 characters")));
});

test("table-count evidence includes counts without selecting row contents", async () => {
  const queries = [];
  const client = {
    async query(sql) {
      queries.push(sql);
      if (sql.includes("information_schema.tables")) {
        return { rows: [{ table_name: "applications" }, { table_name: "users" }] };
      }
      return { rows: [{ count: sql.includes('"applications"') ? "4" : "2" }] };
    },
  };
  assert.deepEqual(await publicTableCounts(client), [
    { table: "applications", count: 4 },
    { table: "users", count: 2 },
  ]);
  assert.equal(queries.some((sql) => /SELECT\s+\*/i.test(sql)), false);
});
