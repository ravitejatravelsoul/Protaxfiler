// Upgrading an existing schema-10 database with rows must keep them unchanged.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import pg from "pg";

const base = process.env.DATABASE_TEST_MIGRATION_URL;

test("migrations upgrade a populated schema-10 database", { skip: base ? false : "DATABASE_TEST_MIGRATION_URL is not set" }, async () => {
  const name = `protaxfiler_import_test_${randomBytes(4).toString("hex")}`;
  const url = (database) => { const result = new URL(base); result.pathname = `/${database}`; return result.toString(); };
  const maintenance = new pg.Client({ connectionString: url("postgres") });
  await maintenance.connect();
  await maintenance.query(`CREATE DATABASE ${name}`);
  const client = new pg.Client({ connectionString: url(name) });
  try {
    await client.connect();
    await client.query("CREATE TABLE schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    for (const file of fs.readdirSync("postgres/migrations").sort().filter((item) => item.endsWith(".sql") && Number(item.slice(0, 4)) <= 10)) {
      await client.query(fs.readFileSync(`postgres/migrations/${file}`, "utf8"));
      await client.query("INSERT INTO schema_migrations(version) VALUES($1)", [Number(file.slice(0, 4))]);
    }
    const id = randomUUID();
    await client.query("INSERT INTO users(id,email,name,password_hash,role) VALUES($1,$2,'Existing Person','kept-hash','customer')",
      [id, "existing@synthetic.protaxfiler.test"]);
    await client.query(`INSERT INTO referral_campaigns(id,name,enabled,reward_type,reward_value,qualifying_event,terms,created_by)
      VALUES($1,'Existing campaign',true,'fixed',2500,'invoice_paid','Synthetic.',$2)`, [randomUUID(), id]);

    execFileSync(process.execPath, ["scripts/migrate-postgres.mjs", "--test"], { env: { ...process.env, DATABASE_TEST_MIGRATION_URL: url(name) } });

    const latestMigrationVersion = Math.max(...fs.readdirSync("postgres/migrations")
      .filter((file) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(file))
      .map((file) => Number(file.slice(0, 4))));
    assert.equal((await client.query("SELECT max(version) AS version FROM schema_migrations")).rows[0].version, latestMigrationVersion);
    const user = (await client.query("SELECT password_hash,activation_required FROM users WHERE id=$1", [id])).rows[0];
    assert.deepEqual(user, { password_hash: "kept-hash", activation_required: false });
    assert.equal((await client.query("SELECT count(*)::int AS count FROM referral_campaigns WHERE enabled")).rows[0].count, 1);
  } finally {
    await client.end();
    await maintenance.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await maintenance.end();
  }
});
