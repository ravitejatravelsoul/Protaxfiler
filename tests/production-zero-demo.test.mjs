import assert from "node:assert/strict";
import { test } from "node:test";
import { freshDataFindings, publicTableCounts, seededPublicContent } from "../lib/production/zero-demo-audit.mjs";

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
  assert.equal(seededPublicContent.length, 9);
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
