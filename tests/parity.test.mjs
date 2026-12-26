import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

/** Guards the route/action parity matrix: nothing SQLite mode offers may be left unrouted in PostgreSQL mode. */
const route = readFileSync("app/api/workflows/route.ts", "utf8");
const postgres = readdirSync("lib").filter((name) => name.startsWith("pg-")).map((name) => readFileSync(`lib/${name}`, "utf8")).join("\n");
const handled = (name) => postgres.includes(`"${name}"`) || postgres.includes(`"${name}":`) || new RegExp(`^\\s+${name}:`, "m").test(postgres);

test("every workflow action has a PostgreSQL handler", () => {
  const actions = [...route.match(/action: z\.enum\(\[([^\]]+)\]/)[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  assert.ok(actions.length >= 48);
  // Public lead capture is dispatched from the route itself, before authentication.
  assert.match(route, /action === "lead\.create"\) return createPostgresLead/);
  assert.deepEqual(actions.filter((action) => action !== "lead.create" && !handled(action)), []);
});

test("every SQLite read resource has a PostgreSQL handler", () => {
  const resources = [...new Set([...route.matchAll(/resource === "([a-z-]+)"/g)].map((match) => match[1]))];
  assert.ok(resources.length >= 17);
  assert.deepEqual(resources.filter((resource) => !handled(resource)), []);
});

test("PostgreSQL modules never open the SQLite database", () => {
  assert.doesNotMatch(postgres, /@\/lib\/db"|better-sqlite3|getDatabase\(/);
});
