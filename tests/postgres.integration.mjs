import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import pg from "pg";

const url = process.env.DATABASE_TEST_URL;
test("restricted PostgreSQL role applies customer RLS and transaction isolation", { skip: !url }, async () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const connection = await pool.connect();
  try {
    const userIds = [crypto.randomUUID(), crypto.randomUUID()];
    const appIds = [crypto.randomUUID(), crypto.randomUUID()];
    const code = () => crypto.randomBytes(32).toString("hex");
    for (let index = 0; index < 2; index += 1) {
      await connection.query("SELECT register_customer($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)", [
        userIds[index],
        `${userIds[index]}@synthetic.protaxfiler.test`,
        "scrypt$test",
        `Synthetic Customer ${index}`,
        null,
        code(),
        Math.floor(Date.now() / 1000) + 3600,
        "http://localhost/verify",
        JSON.stringify({ firstName: "Synthetic", lastName: `Customer ${index}`, email: `${userIds[index]}@synthetic.protaxfiler.test` }),
      ]);
      await connection.query("SELECT set_config('app.user_id',$1,false)", [userIds[index]]);
      await connection.query(
        "INSERT INTO applications(id,customer_id,tax_year,filing_type,filing_scope,status) VALUES($1,$2,2025,'Original return','Federal','Draft')",
        [appIds[index], userIds[index]],
      );
    }
    await connection.query("RESET app.user_id");
    await connection.query("BEGIN");
    await connection.query("SELECT set_config('app.user_id',$1,true)", [userIds[0]]);
    const own = await connection.query("SELECT id,customer_id FROM applications");
    assert.deepEqual(own.rows.map((row) => row.id), [appIds[0]]);
    const hidden = await connection.query("SELECT id FROM users WHERE id=$1", [userIds[1]]);
    assert.equal(hidden.rowCount, 0);
    await assert.rejects(
      connection.query(
        "INSERT INTO applications(id,customer_id,tax_year,filing_type,filing_scope,status) VALUES($1,$2,2026,'Original return','Federal','Draft')",
        [crypto.randomUUID(), userIds[1]],
      ),
      { code: "42501" },
    );
    await connection.query("ROLLBACK");
    await connection.query("RESET app.user_id");

    const role = await connection.query("SELECT rolsuper,rolcreatedb,rolcreaterole,rolbypassrls FROM pg_roles WHERE rolname=current_user");
    assert.deepEqual(role.rows[0], { rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolbypassrls: false });
  } finally {
    await connection.query("RESET app.user_id").catch(() => undefined);
    connection.release();
    await pool.end();
  }
});

test("PostgreSQL database is reachable with application migrations", { skip: !url }, async () => {
  const pool = new pg.Pool({ connectionString: url });
  try {
    const result = await pool.query("SELECT version, current_user FROM schema_migrations ORDER BY version DESC LIMIT 1");
    assert.equal(result.rows[0]?.version, 1);
    assert.equal(result.rows[0]?.current_user, "protaxfiler_app");
  } finally {
    await pool.end();
  }
});
