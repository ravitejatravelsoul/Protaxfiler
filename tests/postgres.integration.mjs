import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const url = process.env.DATABASE_TEST_URL;

test("restricted PostgreSQL role isolates customers and rejects privileged field changes", { skip: !url }, async () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const connection = await pool.connect();
  try {
    const userIds = [crypto.randomUUID(), crypto.randomUUID()];
    const appIds = [];
    for (let index = 0; index < 2; index += 1) {
      await connection.query("SELECT register_customer($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)", [
        userIds[index],
        `${userIds[index]}@synthetic.protaxfiler.test`,
        "scrypt$test",
        `Synthetic Customer ${index}`,
        null,
        crypto.randomBytes(32).toString("hex"),
        Math.floor(Date.now() / 1000) + 3600,
        "http://localhost/verify",
        JSON.stringify({ firstName: "Synthetic", lastName: `Customer ${index}`, email: `${userIds[index]}@synthetic.protaxfiler.test` }),
      ]);
      await connection.query("SELECT set_config('app.user_id',$1,false)", [userIds[index]]);
      const created = await connection.query(
        "SELECT app_create_customer_application($1,2025,'Original return','Federal') AS id",
        [crypto.randomUUID()],
      );
      appIds.push(created.rows[0].id);
    }

    await connection.query("RESET app.user_id");
    await connection.query("BEGIN");
    await connection.query("SELECT set_config('app.user_id',$1,true)", [userIds[0]]);
    const own = await connection.query("SELECT id,customer_id FROM applications");
    assert.deepEqual(own.rows.map((row) => row.id), [appIds[0]]);
    const hidden = await connection.query("SELECT id FROM users WHERE id=$1", [userIds[1]]);
    assert.equal(hidden.rowCount, 0);
    await connection.query("ROLLBACK");

    const forbiddenUpdates = [
      ["UPDATE users SET role='administrator' WHERE id=$1", [userIds[0]]],
      ["UPDATE users SET is_active=false WHERE id=$1", [userIds[0]]],
      ["UPDATE users SET email_verified_at=now() WHERE id=$1", [userIds[0]]],
      ["UPDATE applications SET status='Approved' WHERE id=$1", [appIds[0]]],
      ["UPDATE applications SET progress=100 WHERE id=$1", [appIds[0]]],
      ["UPDATE applications SET assigned_preparer_id=$2 WHERE id=$1", [appIds[0], userIds[1]]],
      ["DELETE FROM applications WHERE id=$1", [appIds[0]]],
      ["DELETE FROM users WHERE id=$1", [userIds[0]]],
      ["UPDATE audit_logs SET action='forged' WHERE actor_id=$1", [userIds[0]]],
      ["DELETE FROM audit_logs WHERE actor_id=$1", [userIds[0]]],
      ["INSERT INTO applications(id,customer_id,tax_year,filing_type,filing_scope,status) VALUES($1,$2,2026,'Original return','Federal','Approved')", [crypto.randomUUID(), userIds[0]]],
    ];
    for (const [statement, values] of forbiddenUpdates) {
      await assert.rejects(connection.query(statement, values), { code: "42501" }, statement);
    }

    await connection.query("SELECT set_config('app.user_id',$1,false)", [userIds[0]]);
    await assert.rejects(
      connection.query("SELECT app_write_audit('forged.admin.action',$1,'{}'::jsonb)", [userIds[0]]),
      { code: "42501" },
    );
    const deniedCrossCustomer = await connection.query(
      "SELECT app_save_customer_questionnaire($1,'{}'::jsonb,'{\"spouse\":null,\"dependents\":[]}'::jsonb) AS saved",
      [appIds[1]],
    );
    assert.equal(deniedCrossCustomer.rows[0].saved, false);
    await assert.rejects(
      connection.query("SELECT app_write_audit('profile.updated',$1,'{}'::jsonb)", [userIds[1]]),
      { code: "42501" },
    );
    // Sessions can no longer be inserted directly; only the MFA-enforcing function creates them.
    await assert.rejects(connection.query(
      "INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)",
      [crypto.randomBytes(32).toString("hex"), userIds[0], Math.floor(Date.now() / 1000) + 3600],
    ), { code: "42501" });
    const verification = crypto.randomBytes(32).toString("hex");
    const sessionUser = crypto.randomUUID();
    await connection.query("SELECT register_customer($1,$2,'scrypt$test','Synthetic',NULL,$3,$4,'http://localhost/verify','{}'::jsonb)",
      [sessionUser, `${sessionUser}@synthetic.protaxfiler.test`, verification, Math.floor(Date.now() / 1000) + 3600]);
    await connection.query("SELECT verify_email_token($1)", [verification]);
    const started = await connection.query("SELECT app_start_session($1,$2,$3,NULL,NULL) AS result",
      [sessionUser, crypto.randomBytes(32).toString("hex"), Math.floor(Date.now() / 1000) + 3600]);
    assert.equal(started.rows[0].result, "ok");
    await connection.query("SELECT set_config('app.user_id',$1,false)", [sessionUser]);
    await connection.query(
      "UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL",
      [sessionUser],
    );
    await assert.rejects(
      connection.query("UPDATE auth_sessions SET revoked_at=NULL WHERE user_id=$1", [sessionUser]),
      { code: "42501" },
    );
    await connection.query("RESET app.user_id");

    const role = await connection.query(
      "SELECT rolsuper,rolcreatedb,rolcreaterole,rolbypassrls FROM pg_roles WHERE rolname=current_user",
    );
    assert.deepEqual(role.rows[0], { rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolbypassrls: false });
    const definers = await connection.query(`SELECT p.proname,pg_get_userbyid(p.proowner) AS owner,p.prosecdef
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname IN
        ('register_customer','authenticate_user','verify_email_token','app_write_audit',
         'app_record_auth_failure','app_get_auth_failures','app_clear_auth_failure',
         'app_create_customer_application','app_save_customer_questionnaire')`);
    assert.equal(definers.rowCount, 9);
    for (const fn of definers.rows) {
      assert.equal(fn.owner, "postgres", `${fn.proname} owner`);
      assert.equal(fn.prosecdef, true, `${fn.proname} SECURITY DEFINER`);
    }
    const publicExec = await connection.query(`SELECT p.proname FROM pg_proc p
      JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname IN
        ('register_customer','authenticate_user','verify_email_token','app_write_audit')
        AND has_function_privilege('public',p.oid,'EXECUTE')`);
    assert.equal(publicExec.rowCount, 0);
    const sequenceAccess = await connection.query(
      "SELECT has_sequence_privilege(current_user,'audit_logs_id_seq','USAGE') AS can_allocate_audit_id",
    );
    assert.equal(sequenceAccess.rows[0].can_allocate_audit_id, false);
  } finally {
    await connection.query("RESET app.user_id").catch(() => undefined);
    connection.release();
    await pool.end();
  }
});

test("transaction-local actor context does not leak when a pooled connection is reused", { skip: !url }, async () => {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    const client = await pool.connect();
    await client.query("RESET app.user_id");
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.user_id',$1,true)", [crypto.randomUUID()]);
    await client.query("COMMIT");
    const context = await client.query("SELECT current_setting('app.user_id',true) AS actor");
    assert.ok(context.rows[0].actor === "" || context.rows[0].actor === null);
    client.release();
  } finally {
    await pool.end();
  }
});

test("PostgreSQL authentication throttling is atomic and resettable", { skip: !url }, async () => {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  const key = crypto.createHash("sha256").update(crypto.randomUUID()).digest("hex");
  try {
    for (let expected = 1; expected <= 5; expected += 1) {
      const result = await pool.query("SELECT * FROM app_record_auth_failure($1,$2)", [key, Math.floor(Date.now() / 1000)]);
      assert.equal(result.rows[0].failures, expected);
    }
    const current = await pool.query("SELECT * FROM app_get_auth_failures($1)", [key]);
    assert.equal(current.rows[0].failures, 5);
    await pool.query("SELECT app_clear_auth_failure($1)", [key]);
    const cleared = await pool.query("SELECT * FROM app_get_auth_failures($1)", [key]);
    assert.equal(cleared.rowCount, 0);
  } finally {
    await pool.end();
  }
});

test("PostgreSQL database is reachable with latest application migrations", { skip: !url }, async () => {
  const pool = new pg.Pool({ connectionString: url });
  try {
    const result = await pool.query("SELECT version,current_user FROM schema_migrations ORDER BY version DESC LIMIT 1");
    const latestMigrationVersion = Math.max(...fs.readdirSync(path.join(process.cwd(), "postgres", "migrations"))
      .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(name))
      .map((name) => Number(name.slice(0, 4))));
    assert.equal(result.rows[0]?.version, latestMigrationVersion);
    assert.equal(result.rows[0]?.current_user, "protaxfiler_app");
  } finally {
    await pool.end();
  }
});
