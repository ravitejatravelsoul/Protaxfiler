// Direct database authorization checks using the restricted runtime role.
// The administrator connection is only used to arrange fixtures.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import pg from "pg";

const url = process.env.DATABASE_TEST_URL;
const adminUrl = process.env.DATABASE_TEST_MIGRATION_URL;
const skip = !url || !adminUrl;
const now = () => Math.floor(Date.now() / 1000);
const step = () => Math.floor(now() / 30);
const hash = () => crypto.randomBytes(32).toString("hex");
const denied = { code: "42501" };

async function withDatabase(run) {
  const app = new pg.Pool({ connectionString: url, max: 4 });
  const admin = new pg.Pool({ connectionString: adminUrl, max: 2 });
  const as = async (actorId, text, values = []) => {
    const client = await app.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.user_id',$1,true)", [actorId ?? ""]);
      const result = await client.query(text, values);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  };
  const user = async (role, { mfa = true } = {}) => {
    const id = crypto.randomUUID();
    await admin.query("INSERT INTO users(id,email,password_hash,name,role,email_verified_at) VALUES($1,$2,'scrypt$00$00',$3,$4,now())",
      [id, `${id}@synthetic.protaxfiler.test`, `Synthetic ${role}`, role]);
    if (mfa) await admin.query("INSERT INTO mfa_credentials(user_id,secret_ciphertext,enabled_at) VALUES($1,'synthetic',now())", [id]);
    return id;
  };
  const start = async (id, { totp = null, recovery = null } = {}) => {
    const token = hash();
    const result = await app.query("SELECT app_start_session($1,$2,$3,$4,$5) AS result", [id, token, now() + 3600, totp, recovery]);
    return { token, result: result.rows[0].result };
  };
  try {
    await run({ app, admin, as, user, start });
  } finally {
    await app.end();
    await admin.end();
  }
}

test("identity tables, helpers and session inserts are closed to the runtime role", { skip }, () => withDatabase(async ({ app, admin, as, user }) => {
  const superId = await user("super_administrator");
  for (const table of ["mfa_credentials", "mfa_recovery_codes", "password_resets", "staff_invitations", "email_capture"]) {
    await assert.rejects(as(superId, `SELECT * FROM ${table}`), denied, table);
  }
  await assert.rejects(as(superId, "INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)", [hash(), superId, now() + 60]), denied);
  await assert.rejects(as(superId, "UPDATE auth_sessions SET mfa_enrollment_only=false"), denied);
  await assert.rejects(app.query("SELECT app_claim_totp_step($1,$2)", [superId, step()]), denied);
  await assert.rejects(app.query("SELECT app_replace_recovery_codes($1,$2)", [superId, []]), denied);
  await assert.rejects(as(superId, "SELECT app_require_staff_manager($1)", [crypto.randomUUID()]), denied);

  const functions = await admin.query(`SELECT p.proname,pg_get_userbyid(p.proowner) AS owner,p.prosecdef,p.proconfig,
      has_function_privilege('public',p.oid,'EXECUTE') AS public_execute
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prosecdef`);
  assert.ok(functions.rowCount >= 30);
  for (const fn of functions.rows) {
    assert.equal(fn.owner, "postgres", fn.proname);
    assert.equal(fn.public_execute, false, `${fn.proname} PUBLIC execute`);
    assert.ok(fn.proconfig?.includes("search_path=pg_catalog, public"), `${fn.proname} search_path`);
  }
}));

test("privileged functions fail closed without an authorised actor", { skip }, () => withDatabase(async ({ app, as, user }) => {
  const customer = await user("customer", { mfa: false });
  const preparer = await user("tax_preparer");
  const unenrolledAdmin = await user("administrator", { mfa: false });
  const suspendedAdmin = await user("administrator");
  const superId = await user("super_administrator");
  await as(superId, "SELECT app_update_staff_access($1,'administrator',false)", [suspendedAdmin]);

  for (const actor of [null, crypto.randomUUID(), customer, preparer, unenrolledAdmin, suspendedAdmin]) {
    await assert.rejects(as(actor, "SELECT * FROM app_staff_directory()"), denied, `directory ${actor}`);
    await assert.rejects(as(actor, "SELECT app_update_staff_access($1,'tax_reviewer',true)", [preparer]), denied);
    await assert.rejects(as(actor, "SELECT app_revoke_staff_sessions($1)", [superId]), denied);
    await assert.rejects(as(actor, "SELECT app_assign_customer_filing($1,$2,NULL)", [crypto.randomUUID(), preparer]), denied);
    await assert.rejects(as(actor, "SELECT app_create_staff_invitation($1,$2,'tax_preparer',$3,$4,'x')",
      [crypto.randomUUID(), `${hash()}@synthetic.protaxfiler.test`, hash(), now() + 60]), denied);
    await assert.rejects(as(actor, "SELECT app_reset_staff_mfa($1,$2,$3,'x')", [superId, hash(), now() + 60]), denied);
  }
  const contacts = await app.query("SELECT * FROM app_filing_contacts()");
  assert.equal(contacts.rowCount, 0);
}));

test("administrators cannot escalate or manage their peers, and super-administrators cannot remove each other", { skip }, () => withDatabase(async ({ admin, as, user }) => {
  const administrator = await user("administrator");
  const peer = await user("administrator");
  const preparer = await user("tax_preparer");
  const first = await user("super_administrator");
  const second = await user("super_administrator");

  for (const [target, role] of [[preparer, "administrator"], [preparer, "super_administrator"], [peer, "tax_preparer"], [first, "tax_preparer"]]) {
    await assert.rejects(as(administrator, "SELECT app_update_staff_access($1,$2,true)", [target, role]), denied, role);
  }
  await assert.rejects(as(administrator, "SELECT app_update_staff_access($1,'administrator',false)", [peer]), denied);
  await assert.rejects(as(first, "SELECT app_update_staff_access($1,'administrator',true)", [first]), denied);

  const results = await Promise.allSettled([
    as(first, "SELECT app_update_staff_access($1,'administrator',true)", [second]),
    as(second, "SELECT app_update_staff_access($1,'administrator',true)", [first]),
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  const active = await admin.query("SELECT count(*)::int AS count FROM users WHERE id=ANY($1) AND role='super_administrator' AND is_active", [[first, second]]);
  assert.equal(active.rows[0].count, 1);
}));

test("MFA is mandatory for staff and second factors are single-use", { skip }, () => withDatabase(async ({ app, admin, as, user, start }) => {
  const unenrolled = await user("administrator", { mfa: false });
  const setup = await start(unenrolled);
  assert.equal(setup.result, "enrollment");
  assert.equal((await app.query("SELECT * FROM app_pending_staff_enrollment($1)", [setup.token])).rowCount, 1);
  await assert.rejects(as(unenrolled, "SELECT app_regenerate_mfa_codes($1,$2,$3)", [[], step(), setup.token]), denied);
  assert.equal((await as(unenrolled, "SELECT app_actor_role() AS role")).rows[0].role, "none");

  const staff = await user("tax_reviewer");
  assert.equal((await start(staff)).result, "denied");
  assert.equal((await start(staff, { totp: step() })).result, "ok");
  assert.equal((await start(staff, { totp: step() })).result, "denied");
  assert.equal((await start(staff, { totp: step() + 20 })).result, "denied");

  const recovery = hash();
  await admin.query("INSERT INTO mfa_recovery_codes(id,user_id,code_hash) VALUES(gen_random_uuid(),$1,$2)", [staff, recovery]);
  const other = await user("tax_reviewer");
  assert.equal((await start(other, { recovery })).result, "denied");
  const attempts = await Promise.all([start(staff, { recovery }), start(staff, { recovery })]);
  assert.deepEqual(attempts.map((attempt) => attempt.result).sort(), ["denied", "ok"]);

  await assert.rejects(as(staff, "SELECT app_disable_customer_mfa($1,$2)", [step() + 1, hash()]), denied);
}));

test("assignment controls which staff can read a filing", { skip }, () => withDatabase(async ({ as, user }) => {
  const customer = await user("customer", { mfa: false });
  const administrator = await user("administrator");
  const first = await user("tax_preparer");
  const second = await user("tax_preparer");
  const reviewer = await user("tax_reviewer");
  const filing = crypto.randomUUID();
  await as(customer, "SELECT app_create_customer_application($1,2025,'Original return','Federal')", [filing]);
  const visible = async (actor) => (await as(actor, "SELECT id FROM applications WHERE id=$1", [filing])).rowCount;

  assert.equal(await visible(first), 0);
  await assert.rejects(as(administrator, "SELECT app_assign_customer_filing($1,$2,NULL)", [filing, reviewer]), { code: "23514" });
  await as(administrator, "SELECT app_assign_customer_filing($1,$2,$3)", [filing, first, reviewer]);
  assert.deepEqual([await visible(first), await visible(second), await visible(reviewer)], [1, 0, 1]);
  await assert.rejects(as(first, "UPDATE applications SET assigned_preparer_id=$2 WHERE id=$1", [filing, second]), denied);

  await as(administrator, "SELECT app_assign_customer_filing($1,$2,$3)", [filing, second, reviewer]);
  assert.deepEqual([await visible(first), await visible(second)], [0, 1]);
  assert.equal((await as(first, "SELECT * FROM app_filing_contacts()")).rowCount, 0);

  await as(administrator, "SELECT app_update_staff_access($1,'tax_reviewer',false)", [reviewer]);
  assert.equal(await visible(reviewer), 0);
  await as(administrator, "SELECT app_update_staff_access($1,'tax_reviewer',true)", [second]);
  assert.equal(await visible(second), 0);
}));

test("recovery and invitation tokens expire, cannot be replayed and are rate limited", { skip }, () => withDatabase(async ({ app, admin, as, user, start }) => {
  const staff = await user("tax_preparer");
  const email = `${staff}@synthetic.protaxfiler.test`;
  const session = await start(staff, { totp: step() });
  const request = (token, expires) => app.query("SELECT app_request_password_reset($1,$2,$3,'synthetic')", [email, token, expires]);
  const complete = async (token) => (await app.query("SELECT app_complete_password_reset($1,'scrypt$11$11') AS ok", [token])).rows[0].ok;

  const expired = hash();
  await request(expired, now() - 1);
  assert.equal(await complete(expired), false);
  const token = hash();
  await request(token, now() + 600);
  assert.deepEqual((await Promise.all([complete(token), complete(token)])).sort(), [false, true]);
  const revoked = await admin.query("SELECT revoked_at FROM auth_sessions WHERE token_hash=$1", [session.token]);
  assert.ok(revoked.rows[0].revoked_at);

  const key = hash();
  const allowed = [];
  for (let attempt = 0; attempt < 4; attempt += 1) {
    allowed.push((await app.query("SELECT app_begin_password_recovery($1,$2) AS ok", [key, now()])).rows[0].ok);
  }
  assert.deepEqual(allowed, [true, true, true, false]);

  const superId = await user("super_administrator");
  const invite = async (expires) => {
    const invitation = { token: hash(), email: `${hash()}@synthetic.protaxfiler.test` };
    await as(superId, "SELECT app_create_staff_invitation($1,$2,'administrator',$3,$4,'synthetic')",
      [crypto.randomUUID(), invitation.email, invitation.token, expires]);
    return invitation;
  };
  const accept = async (invitation) => (await app.query("SELECT app_accept_staff_invitation($1,$2,'Synthetic','scrypt$11$11',$3,$4) AS ok",
    [invitation.token, crypto.randomUUID(), hash(), now() + 600])).rows[0].ok;
  assert.equal(await accept(await invite(now() - 1)), false);
  const live = await invite(now() + 600);
  assert.equal(await accept(live), true);
  assert.equal(await accept(live), false);
  const orphaned = await invite(now() + 600);
  await admin.query("UPDATE users SET is_active=false WHERE id=$1", [superId]);
  assert.equal(await accept(orphaned), false);
}));
