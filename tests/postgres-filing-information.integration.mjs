// Filing information rules (migration 0015), exercised with the restricted runtime role.
// The administrator connection only arranges fixtures and reads results back.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import pg from "pg";
import { fixtureSession } from "./support/filing-information.mjs";

const url = process.env.DATABASE_TEST_URL;
const adminUrl = process.env.DATABASE_TEST_MIGRATION_URL;
const skip = !url || !adminUrl;
const refused = (code) => ({ code });
const uuid = () => crypto.randomUUID();
const details = { firstName: "Jordan", lastName: "Synthetic", phone: "+1 555 010 4477", address: "42 Fixture Street", city: "Testville", state: "CA", postalCode: "90000" };

async function scenario(run) {
  const app = new pg.Pool({ connectionString: url, max: 6 });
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
  const sessions = new Map();
  const user = async (role) => {
    const id = uuid();
    await admin.query("INSERT INTO users(id,email,password_hash,name,role,email_verified_at) VALUES($1,$2,'scrypt$00$00',$3,$4,now())",
      [id, `${id}@synthetic.protaxfiler.test`, `Synthetic ${role}`, role]);
    if (role !== "customer") await admin.query("INSERT INTO mfa_credentials(user_id,secret_ciphertext,enabled_at) VALUES($1,'synthetic',now())", [id]);
    sessions.set(id, await fixtureSession(admin, id));
    return id;
  };
  try {
    const p = {
      customer: await user("customer"), otherCustomer: await user("customer"),
      preparer: await user("tax_preparer"), otherPreparer: await user("tax_preparer"),
      reviewer: await user("tax_reviewer"), administrator: await user("administrator"),
    };
    const read = async (actor, filing, session = sessions.get(actor)) =>
      (await as(actor, "SELECT app_filing_information($1,$2) AS info", [filing, session])).rows[0].info;
    const confirm = async (actor, filing, data, revision, reason = "", session = sessions.get(actor)) =>
      (await as(actor, "SELECT app_confirm_filing_information($1,$2::jsonb,$3,$4,$5) AS revision", [filing, JSON.stringify(data), reason, revision, session])).rows[0].revision;
    const reveal = async (actor, filing, field, revision, session = sessions.get(actor)) =>
      (await as(actor, "SELECT app_reveal_filing_field($1,$2,$3,$4) AS value", [filing, field, revision, session])).rows[0].value;
    const filing = async (customer = p.customer, year = 2025) => {
      const id = uuid();
      await as(customer, "SELECT app_create_customer_application($1,$2,'Original return','Federal')", [id, year]);
      return id;
    };
    const assign = (id, preparer = p.preparer, reviewer = p.reviewer) => as(p.administrator, "SELECT app_assign_customer_filing($1,$2,$3)", [id, preparer, reviewer]);
    // Stands for a verified authenticator code: each time step is accepted once per account.
    const steps = new Map();
    const stepUp = async (actor, session = sessions.get(actor)) => {
      const current = Math.floor(Date.now() / 30_000);
      const step = Math.max(current - 1, (steps.get(actor) ?? 0) + 1);
      steps.set(actor, step);
      return (await as(actor, "SELECT app_grant_step_up($1,$2) AS until", [step, session])).rows[0].until;
    };
    await run({ admin, as, p, sessions, read, confirm, reveal, stepUp, filing, assign });
  } finally {
    await app.end();
    await admin.end();
  }
}

test("nothing is copied from the profile, and the old copy is unreadable by the runtime role", { skip }, () => scenario(async ({ admin, as, p, filing, assign, read }) => {
  await admin.query("INSERT INTO profiles(user_id,data_json) VALUES($1,$2::jsonb)", [p.customer, JSON.stringify({ ...details, ssn: "900-00-1234" })]);
  const id = await filing();
  await assign(id);
  assert.deepEqual((await admin.query("SELECT taxpayer_json FROM applications WHERE id=$1", [id])).rows[0].taxpayer_json, {});
  for (const actor of [p.preparer, p.reviewer, p.administrator, p.customer]) {
    await assert.rejects(as(actor, "SELECT taxpayer_json FROM applications WHERE id=$1", [id]), refused("42501"));
  }
  assert.equal((await as(p.preparer, "SELECT * FROM profiles WHERE user_id=$1", [p.customer])).rowCount, 0);
  const staffView = await read(p.preparer, id);
  assert.equal(staffView.revision, 0);
  assert.equal(staffView.data, null);
  assert.equal("prefill" in staffView, false, "staff never receive the customer's unconfirmed details");
  const own = await read(p.customer, id);
  assert.equal(own.prefillSource, "profile");
  assert.equal(own.prefill.phone, details.phone);
  assert.equal("ssn" in own.prefill, false, "only approved fields are offered");
}));

test("assigned staff receive a masked snapshot; everyone else receives nothing", { skip }, () => scenario(async ({ p, filing, assign, read, confirm, sessions }) => {
  const id = await filing();
  await assign(id);
  assert.equal(await confirm(p.customer, id, details, 0), 1);
  for (const actor of [p.preparer, p.reviewer, p.administrator]) {
    const view = await read(actor, id);
    assert.equal(view.data.phone, "•••• 4477");
    assert.equal(view.data.address, "Hidden street address");
    assert.equal(view.data.city, "Testville");
    assert.ok(!JSON.stringify(view).includes("Fixture Street"));
  }
  assert.equal(await read(p.otherPreparer, id), null);
  assert.equal(await read(p.otherCustomer, id), null);
  assert.equal(await read(null, id, "none"), null);
  assert.equal(await read(p.preparer, id, sessions.get(p.otherPreparer)), null, "another person's session does not count");
  for (const actor of [p.preparer, p.administrator, p.otherCustomer]) {
    await assert.rejects(confirm(actor, id, details, 1), refused("PT404"));
  }
}));

test("customers may only store approved fields, and the account email is authoritative", { skip }, () => scenario(async ({ admin, as, p, filing, confirm, read }) => {
  const id = await filing();
  await assert.rejects(confirm(p.customer, id, { ...details, ssn: "900-00-1234" }, 0), refused("PT400"));
  await assert.rejects(confirm(p.customer, id, { firstName: "Jordan" }, 0), refused("PT400"));
  await assert.rejects(confirm(p.customer, id, { ...details, phone: "1".repeat(41) }, 0), refused("PT400"));
  await confirm(p.customer, id, { ...details, email: "someone-else@synthetic.protaxfiler.test" }, 0);
  assert.equal((await read(p.customer, id)).data.email, `${p.customer}@synthetic.protaxfiler.test`);
  for (const statement of ["SELECT * FROM filing_information", "UPDATE filing_information SET data='{}'", "DELETE FROM filing_information",
    "INSERT INTO filing_information DEFAULT VALUES"]) {
    await assert.rejects(as(p.customer, statement), refused("42501"), statement);
  }
  await assert.rejects(admin.query("UPDATE filing_information SET data='{}'::jsonb WHERE application_id=$1", [id]), refused("PT409"));
}));

test("each tax year keeps its own history when the profile or a later year changes", { skip }, () => scenario(async ({ admin, p, filing, confirm, read, assign }) => {
  const first = await filing(p.customer, 2024);
  const second = await filing(p.customer, 2025);
  const other = await filing(p.otherCustomer, 2025);
  await assign(first);
  await confirm(p.customer, first, details, 0);
  await confirm(p.customer, second, { ...details, city: "Newtown" }, 0);
  await confirm(p.otherCustomer, other, { firstName: "Sam", lastName: "Other" }, 0);
  await admin.query("INSERT INTO profiles(user_id,data_json) VALUES($1,$2::jsonb) ON CONFLICT(user_id) DO UPDATE SET data_json=EXCLUDED.data_json",
    [p.customer, JSON.stringify({ ...details, city: "Elsewhere" })]);
  assert.equal((await read(p.preparer, first)).data.city, "Testville");
  assert.equal((await read(p.customer, second)).data.city, "Newtown");
  assert.equal(await confirm(p.customer, first, details, 1), 1, "an unchanged confirmation adds no revision");
  assert.equal(await confirm(p.customer, first, { ...details, occupation: "Analyst" }, 1), 2);
  await assert.rejects(confirm(p.customer, first, details, 1), refused("PT409"), "a stale form cannot overwrite a newer revision");
  const view = await read(p.preparer, first);
  assert.deepEqual(view.history.map((item) => item.revision), [2, 1]);
  assert.deepEqual(view.history[0].changedFields, ["occupation"]);
  assert.equal(await read(p.preparer, other), null);
  const logged = (await admin.query("SELECT details_json::text AS d FROM audit_logs WHERE target_id=$1 AND action='filing_information.confirmed'", [first])).rows;
  assert.equal(logged.length, 2);
  assert.ok(logged.every((row) => !row.d.includes("Testville") && !row.d.includes("4477")), "audit records field names, not values");
}));

test("reveal is limited to assigned staff, allowed fields and live sessions, and is audited without values", { skip }, () => scenario(async ({ admin, as, p, filing, assign, confirm, reveal, sessions, stepUp }) => {
  const id = await filing();
  await assign(id);
  await confirm(p.customer, id, details, 0);
  for (const who of [p.preparer, p.reviewer, p.otherPreparer]) assert.ok(await stepUp(who));
  assert.equal(await reveal(p.preparer, id, "phone", 1), details.phone);
  assert.equal(await reveal(p.reviewer, id, "address", 1), details.address);
  await assert.rejects(reveal(p.administrator, id, "phone", 1), refused("PT403"));
  await assert.rejects(reveal(p.customer, id, "phone", 1), refused("PT403"));
  await assert.rejects(reveal(p.otherPreparer, id, "phone", 1), refused("PT404"));
  await assert.rejects(reveal(p.preparer, id, "email", 1), refused("PT400"));
  await assert.rejects(reveal(p.preparer, id, "phone", 2), refused("PT409"));
  const audit = (await admin.query("SELECT actor_id,details_json::text AS d FROM audit_logs WHERE action='filing_information.field_revealed' AND target_id=$1", [id])).rows;
  assert.equal(audit.length, 2);
  assert.ok(audit.every((row) => !row.d.includes("4477") && !row.d.includes("Fixture")));
  // Revoked session, reassignment, then suspension each end access immediately.
  await admin.query("UPDATE auth_sessions SET revoked_at=now() WHERE token_hash=$1", [sessions.get(p.preparer)]);
  await assert.rejects(reveal(p.preparer, id, "phone", 1), refused("42501"));
  await assign(id, p.otherPreparer, p.reviewer);
  assert.equal(await reveal(p.otherPreparer, id, "phone", 1), details.phone);
  await assign(id, null, p.reviewer);
  await assert.rejects(reveal(p.otherPreparer, id, "phone", 1), refused("PT404"));
  await admin.query("UPDATE users SET is_active=false WHERE id=$1", [p.reviewer]);
  await assert.rejects(reveal(p.reviewer, id, "phone", 1), (error) => ["42501", "PT404"].includes(error.code));
  assert.equal((await as(p.reviewer, "SELECT app_filing_information($1,$2) AS info", [id, sessions.get(p.reviewer)])).rows[0].info, null);
}));

test("repeated reveals are throttled", { skip }, () => scenario(async ({ p, filing, assign, confirm, reveal, stepUp }) => {
  const id = await filing();
  await assign(id);
  await confirm(p.customer, id, details, 0);
  await stepUp(p.preparer);
  for (let count = 0; count < 30; count += 1) await reveal(p.preparer, id, "phone", 1);
  await assert.rejects(reveal(p.preparer, id, "phone", 1), refused("PT429"));
}));

test("filing staff cannot read authentication secrets or recovery credentials", { skip }, () => scenario(async ({ as, p }) => {
  for (const actor of [p.preparer, p.reviewer, p.administrator]) {
    for (const table of ["mfa_credentials", "mfa_recovery_codes", "password_resets", "email_verifications", "staff_invitations", "email_capture"]) {
      await assert.rejects(as(actor, `SELECT * FROM ${table}`), refused("42501"), table);
    }
    await assert.rejects(as(actor, "SELECT password_hash FROM users"), refused("42501"));
    assert.equal((await as(actor, "SELECT * FROM auth_sessions WHERE user_id=$1", [p.customer]).catch(() => ({ rowCount: 0 }))).rowCount, 0);
  }
}));

test("submission and quality review require confirmed information; a change in review returns it for correction", { skip }, () => scenario(async ({ admin, as, p, filing, assign, confirm }) => {
  const id = await filing();
  await assign(id);
  const status = async () => (await admin.query("SELECT status FROM applications WHERE id=$1", [id])).rows[0].status;
  await as(p.customer, "SELECT app_save_customer_questionnaire($1,$2::jsonb,$3::jsonb)",
    [id, JSON.stringify({ filingStatus: "Single", incomeSources: ["Education"] }), JSON.stringify({ spouse: null, dependents: [] })]);
  const upload = (actor, category) => {
    const document = uuid();
    return as(actor, "SELECT app_register_document($1,$2,$3,NULL,NULL,'application/pdf',100,$4,'fixture')",
      [document, id, category, crypto.randomBytes(32).toString("hex")]).then(() => document);
  };
  const support = await upload(p.customer, "Other supporting document");
  await assert.rejects(as(p.customer, "SELECT app_submit_filing($1)", [id]), refused("PT409"));
  await confirm(p.customer, id, details, 0);
  await as(p.customer, "SELECT app_submit_filing($1)", [id]);
  const move = (actor, to) => as(actor, "SELECT app_transition_filing($1,$2,'')", [id, to]);
  await move(p.preparer, "In Preparation");
  await as(p.preparer, "SELECT app_review_document($1,'approved','',false)", [support]);
  const prepared = await upload(p.preparer, "Prepared return");
  await move(p.preparer, "Ready for Quality Review");
  await move(p.reviewer, "In Quality Review");
  await assert.rejects(confirm(p.customer, id, { ...details, city: "Moved" }, 1), refused("PT400"), "a reason is required in review");
  await confirm(p.customer, id, { ...details, city: "Moved" }, 1, "I moved.");
  assert.equal(await status(), "Needs Preparation Changes");
  assert.equal((await admin.query("SELECT status FROM documents WHERE id=$1", [prepared])).rows[0].status, "rejected");
  await move(p.preparer, "In Preparation");
  const corrected = await upload(p.preparer, "Prepared return");
  await move(p.preparer, "Ready for Quality Review");
  await move(p.reviewer, "In Quality Review");
  await as(p.reviewer, "SELECT app_review_document($1,'approved','',true)", [corrected]);
  await as(p.customer, "SELECT app_customer_return_decision($1,$2,'acknowledged','')", [id, corrected]);
  await assert.rejects(confirm(p.customer, id, details, 2, "Again"), refused("PT409"), "an acknowledged return keeps its information");
}));

test("a reveal needs a fresh code, granted to one session, that expires and follows access", { skip }, () => scenario(async ({ admin, as, p, filing, assign, confirm, reveal, stepUp, sessions }) => {
  const id = await filing();
  await assign(id);
  await confirm(p.customer, id, details, 0);
  await assert.rejects(reveal(p.preparer, id, "phone", 1), refused("PT428"));
  // The runtime role can neither read a grant nor create one directly.
  await assert.rejects(as(p.preparer, "SELECT * FROM mfa_step_up_grants"), refused("42501"));
  await assert.rejects(as(p.preparer, "INSERT INTO mfa_step_up_grants(session_hash,user_id,expires_at) VALUES($1,$2,now())",
    [sessions.get(p.preparer), p.preparer]), refused("42501"));
  await assert.rejects(stepUp(p.administrator), refused("PT403"));
  await assert.rejects(stepUp(p.customer), refused("PT403"));

  const step = Math.floor(Date.now() / 30_000);
  const grant = async (value) => (await as(p.preparer, "SELECT app_grant_step_up($1,$2) AS until", [value, sessions.get(p.preparer)])).rows[0].until;
  const until = await grant(step);
  assert.ok(until.getTime() - Date.now() <= 5 * 60_000 + 1_000, "the grant is short-lived");
  assert.equal(await grant(step), null, "a code cannot be used twice");
  assert.equal(await grant(step - 1), null, "nor an earlier one");
  assert.equal(await grant(step + 10), null, "nor one far from now");
  assert.equal(await reveal(p.preparer, id, "phone", 1), details.phone);

  const second = await fixtureSession(admin, p.preparer);
  await assert.rejects(reveal(p.preparer, id, "phone", 1, second), refused("PT428"), "another session is not covered");
  await admin.query("UPDATE mfa_step_up_grants SET expires_at=clock_timestamp()-interval '1 second' WHERE user_id=$1", [p.preparer]);
  await assert.rejects(reveal(p.preparer, id, "phone", 1), refused("PT428"));

  await admin.query("UPDATE mfa_step_up_grants SET expires_at=clock_timestamp()+interval '5 minutes' WHERE user_id=$1", [p.preparer]);
  await assign(id, p.otherPreparer);
  await assert.rejects(reveal(p.preparer, id, "phone", 1), refused("PT404"), "a grant does not survive reassignment");
  await assign(id, p.preparer);
  await admin.query("UPDATE users SET is_active=false WHERE id=$1", [p.preparer]);
  await assert.rejects(reveal(p.preparer, id, "phone", 1), refused("42501"), "nor suspension");
  await admin.query("UPDATE users SET is_active=true WHERE id=$1", [p.preparer]);
  await admin.query("UPDATE auth_sessions SET revoked_at=now() WHERE token_hash=$1", [sessions.get(p.preparer)]);
  await assert.rejects(reveal(p.preparer, id, "phone", 1), refused("42501"), "nor revocation of the session");
}));
