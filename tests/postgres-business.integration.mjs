// Phase 5A.5 database rules, exercised with the restricted runtime role.
// The administrator connection only arranges fixtures and reads results back.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import pg from "pg";
import { confirmFixtureInformation } from "./support/filing-information.mjs";

const url = process.env.DATABASE_TEST_URL;
const adminUrl = process.env.DATABASE_TEST_MIGRATION_URL;
const skip = !url || !adminUrl;
const refused = (code) => ({ code });
const uuid = () => crypto.randomUUID();
const sha = () => crypto.randomBytes(32).toString("hex");

async function scenario(run) {
  const app = new pg.Pool({ connectionString: url, max: 8 });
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
  const one = async (text, values = []) => (await admin.query(text, values)).rows[0];
  const sessionFor = async (userId) => {
    const tokenHash = sha();
    await admin.query("INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)",
      [tokenHash, userId, Math.floor(Date.now() / 1000) + 3600]);
    return tokenHash;
  };
  const financialSessionFor = async (userId) => {
    const tokenHash = await sessionFor(userId);
    await admin.query("INSERT INTO financial_step_up_grants(session_hash,user_id,expires_at) VALUES($1,$2,now()+interval '5 minutes')",
      [tokenHash, userId]);
    return tokenHash;
  };
  const user = async (role, email) => {
    const id = uuid();
    await admin.query("INSERT INTO users(id,email,password_hash,name,role,email_verified_at,referral_code) VALUES($1,$2,'scrypt$00$00',$3,$4,now(),$5)",
      [id, email ?? `${id}@synthetic.protaxfiler.test`, `Synthetic ${role}`, role, sha().slice(0, 14).toUpperCase()]);
    if (role !== "customer") await admin.query("INSERT INTO mfa_credentials(user_id,secret_ciphertext,enabled_at) VALUES($1,'synthetic',now())", [id]);
    return id;
  };
  try {
    await admin.query("DELETE FROM auth_rate_limits WHERE key_hash LIKE 'lead:%'");
    const p = {
      customer: await user("customer"), otherCustomer: await user("customer"),
      preparer: await user("tax_preparer"), otherPreparer: await user("tax_preparer"),
      reviewer: await user("tax_reviewer"),
      administrator: await user("administrator"), owner: await user("super_administrator"),
    };
    const notes = async (userId, category) => (await one(
      "SELECT count(*)::int AS n FROM user_notifications WHERE user_id=$1 AND ($2::text IS NULL OR category=$2)", [userId, category ?? null])).n;
    await run({ admin, as, one, user, p, notes, sessionFor, financialSessionFor });
  } finally {
    await app.end();
    await admin.end();
  }
}

async function filingWithAssignment({ admin, as, p }, customer = p.customer) {
  const id = uuid();
  await as(customer, "SELECT app_create_customer_application($1,2025,'Original return','Federal')", [id]);
  await as(customer, "SELECT app_save_customer_questionnaire($1,$2::jsonb,$3::jsonb)",
    [id, JSON.stringify({ filingStatus: "Single", incomeSources: ["W-2 wages"] }), JSON.stringify({ spouse: null, dependents: [] })]);
  await confirmFixtureInformation(admin, as, customer, id);
  await as(p.administrator, "SELECT app_assign_customer_filing($1,$2,$3)", [id, p.preparer, p.reviewer]);
  return id;
}
const upload = async ({ as }, actor, filingId, category, requestId = null) => {
  const id = uuid();
  await as(actor, "SELECT app_register_document($1,$2,$3,NULL,$4,'application/pdf',100,$5,'fixture')", [id, filingId, category, requestId, sha()]);
  return id;
};
const move = ({ as }, actor, filingId, status, reason = "") => as(actor, "SELECT app_transition_filing($1,$2,$3)", [filingId, status, reason]);

async function reviewAndAcknowledge(ctx, id) {
  const { as, p } = ctx;
  const returned = await upload(ctx, p.preparer, id, "Prepared return");
  await move(ctx, p.preparer, id, "Ready for Quality Review");
  await move(ctx, p.reviewer, id, "In Quality Review");
  await as(p.reviewer, "SELECT app_review_document($1,'approved','',true)", [returned]);
  await as(p.customer, "SELECT app_customer_return_decision($1,$2,'acknowledged','')", [id, returned]);
  return returned;
}

test("mistaken document requests are cancelled with a reason, once, even concurrently", { skip }, () => scenario(async (ctx) => {
  const { as, one, p, notes } = ctx;
  const id = await filingWithAssignment(ctx);
  const request = uuid();
  await as(p.preparer, "SELECT app_request_document($1,$2,'1099','Sent by mistake')", [request, id]);
  const cancel = (actor, reason = "Requested in error") => as(actor, "SELECT app_cancel_document_request($1,$2)", [request, reason]);
  await assert.rejects(cancel(p.customer), refused("PT404"));
  await assert.rejects(cancel(p.otherPreparer), refused("PT404"));
  await assert.rejects(cancel(p.reviewer), refused("PT403"));
  await assert.rejects(cancel(p.preparer, "  "), refused("PT400"));

  const outcomes = await Promise.allSettled([cancel(p.preparer), cancel(p.administrator), upload(ctx, p.customer, id, "1099", request)]);
  const cancellations = outcomes.slice(0, 2).filter((item) => item.status === "fulfilled").length;
  assert.equal(cancellations, 1, "exactly one cancellation wins");
  // An upload either arrived before the cancellation or was refused; it can never reopen the request.
  const row = await one("SELECT status,cancel_reason FROM document_requests WHERE id=$1", [request]);
  assert.deepEqual(row, { status: "cancelled", cancel_reason: "Requested in error" });
  if (outcomes[2].status === "rejected") assert.equal(outcomes[2].reason.code, "PT409");
  await assert.rejects(upload(ctx, p.customer, id, "1099", request), refused("PT409"));
  assert.equal((await one("SELECT count(*)::int AS n FROM application_events WHERE application_id=$1 AND event_type='document.request_cancelled'", [id])).n, 1);
  assert.equal(await notes(p.customer, "documents"), 2, "one request and one cancellation notice");
}));

test("reopening an acknowledged return preserves history and requires re-review", { skip }, () => scenario(async (ctx) => {
  const { admin, as, one, p } = ctx;
  const id = await filingWithAssignment(ctx);
  const w2 = await upload(ctx, p.customer, id, "W-2");
  await as(p.customer, "SELECT app_submit_filing($1)", [id]);
  await move(ctx, p.preparer, id, "In Preparation");
  await as(p.preparer, "SELECT app_review_document($1,'approved','',false)", [w2]);
  const first = await reviewAndAcknowledge(ctx, id);
  const history = async () => (await admin.query("SELECT * FROM return_reviews WHERE application_id=$1 AND document_id=$2 ORDER BY created_at", [id, first])).rows;
  const before = await history();
  assert.equal(before.length, 2);

  const reopen = (actor, reason = "Synthetic correction needed") => as(actor, "SELECT app_reopen_return($1,$2)", [id, reason]);
  for (const actor of [p.customer, p.preparer, p.reviewer]) await assert.rejects(reopen(actor), refused("PT403"));
  await assert.rejects(reopen(p.administrator, ""), refused("PT400"));
  const race = await Promise.allSettled([reopen(p.administrator), reopen(p.owner)]);
  assert.equal(race.filter((item) => item.status === "fulfilled").length, 1);
  assert.equal((await one("SELECT status FROM applications WHERE id=$1", [id])).status, "In Preparation");
  await assert.rejects(as(p.customer, "SELECT app_customer_return_decision($1,$2,'acknowledged','')", [id, first]), refused("PT409"));
  // Reopening without a corrected version cannot go back to review.
  await assert.rejects(move(ctx, p.preparer, id, "Ready for Quality Review"), refused("PT409"));

  const second = await reviewAndAcknowledge(ctx, id);
  assert.deepEqual(await history(), before, "earlier approvals and receipts are untouched");
  const visible = async (actor, document) => (await as(actor, "SELECT * FROM app_authorize_document($1)", [document])).rowCount;
  assert.equal(await visible(p.customer, first), 1, "the acknowledged version stays available");
  assert.equal(await visible(p.customer, second), 1);
  assert.equal(await visible(p.otherCustomer, first), 0);
  const versions = await admin.query("SELECT version_number,status FROM documents WHERE application_id=$1 AND category='Prepared return' ORDER BY version_number", [id]);
  assert.deepEqual(versions.rows, [{ version_number: 1, status: "superseded" }, { version_number: 2, status: "approved" }]);
  assert.equal((await one("SELECT count(*)::int AS n FROM return_reviews WHERE application_id=$1 AND stage='customer'", [id])).n, 2);
}));

test("notifications are private, idempotent, transactional and preference-aware", { skip }, () => scenario(async (ctx) => {
  const { as, one, p, notes } = ctx;
  const id = await filingWithAssignment(ctx);
  assert.equal(await notes(p.preparer, "application"), 1);
  const post = (actor, internal = false) => as(actor, "SELECT app_post_message($1,$2,'synthetic',$3)", [uuid(), id, internal]);
  await post(p.preparer);
  assert.equal(await notes(p.customer, "messages"), 1);
  await post(p.preparer, true);
  assert.equal(await notes(p.customer, "messages"), 1, "internal notes never notify the customer");
  await as(p.customer, "SELECT app_set_notification_preference('messages',false)");
  await post(p.preparer);
  assert.equal(await notes(p.customer, "messages"), 1);

  // A rolled-back business event leaves no notification behind.
  const before = await notes(p.customer);
  await assert.rejects(as(p.preparer, "SELECT app_request_document($1,$2,'W-2','x'),1/0", [uuid(), id]), refused("22012"));
  assert.equal(await notes(p.customer), before);

  const mine = (await as(p.customer, "SELECT id FROM user_notifications")).rows;
  assert.equal(mine.length, before);
  assert.equal((await as(p.otherCustomer, "SELECT id FROM user_notifications")).rowCount, 0);
  assert.equal((await as(p.administrator, "SELECT id FROM user_notifications WHERE user_id=$1", [p.customer])).rowCount, 0);
  await assert.rejects(as(p.otherCustomer, "SELECT app_mark_notification_read($1)", [mine[0].id]), refused("PT404"));
  await as(p.customer, "SELECT app_mark_all_notifications_read()");
  assert.equal((await one("SELECT count(*)::int AS n FROM user_notifications WHERE user_id=$1 AND read_at IS NULL", [p.customer])).n, 0);
  await assert.rejects(as(p.customer, "SELECT app_notify($1,'support','x','x','/help','x')", [p.otherCustomer]), refused("42501"));
  await assert.rejects(as(p.customer, "INSERT INTO user_notifications DEFAULT VALUES"), refused("42501"));
}));

test("support cases respect assignment, reassignment and internal-note privacy", { skip }, () => scenario(async (ctx) => {
  const { as, one, p } = ctx;
  const id = uuid();
  await as(p.customer, "SELECT app_create_support_request($1,'Synthetic','Synthetic case','general')", [id]);
  const see = async (actor) => (await as(actor, "SELECT id FROM support_requests WHERE id=$1", [id])).rowCount;
  const replies = async (actor) => (await as(actor, "SELECT visibility FROM support_messages WHERE request_id=$1", [id])).rows.map((row) => row.visibility);
  const update = (actor, status, assignee = null) => as(actor, "SELECT app_update_support_request($1,$2,'high',$3)", [id, status, assignee]);
  const reply = (actor, internal) => as(actor, "SELECT app_reply_support_request($1,$2,'synthetic',$3)", [id, uuid(), internal]);
  assert.deepEqual([await see(p.customer), await see(p.otherCustomer), await see(p.preparer), await see(p.administrator)], [1, 0, 0, 1]);
  await assert.rejects(update(p.preparer, "open"), refused("PT404"));
  await assert.rejects(update(p.customer, "resolved"), refused("PT404"));
  await assert.rejects(update(p.administrator, "open", p.otherCustomer), refused("PT400"));
  await update(p.administrator, "in_progress", p.preparer);
  await assert.rejects(update(p.preparer, "in_progress", p.otherPreparer), refused("PT403"));
  await reply(p.preparer, true);
  await reply(p.preparer, false);
  await assert.rejects(reply(p.customer, true), refused("PT403"));
  assert.deepEqual(await replies(p.customer), ["customer"]);
  assert.equal((await replies(p.preparer)).length, 2);

  await update(p.administrator, "in_progress", p.otherPreparer);
  assert.equal(await see(p.preparer), 0);
  assert.deepEqual(await replies(p.preparer), []);
  await assert.rejects(reply(p.preparer, false), refused("PT404"));
  await update(p.otherPreparer, "resolved");
  assert.notEqual((await one("SELECT resolved_at FROM support_requests WHERE id=$1", [id])).resolved_at, null);
  await reply(p.customer, false);
  assert.deepEqual(await one("SELECT status,resolved_at FROM support_requests WHERE id=$1", [id]), { status: "open", resolved_at: null });
}));

test("leads are rate limited, appointments cannot collide and conversion needs a verified account", { skip }, () => scenario(async (ctx) => {
  const { as, one, user, p } = ctx;
  const email = `${uuid()}@synthetic.protaxfiler.test`;
  const submit = (address, key = sha()) => {
    const id = uuid();
    return as(null, "SELECT app_submit_lead($1,'Visitor',$2,'','Synthetic inquiry',$3)", [id, address, key]).then(() => id);
  };
  const first = await submit(email);
  await submit(email);
  await submit(email);
  await assert.rejects(submit(email), refused("PT429"));
  const second = await submit(`${uuid()}@synthetic.protaxfiler.test`);
  assert.equal((await as(p.customer, "SELECT id FROM leads")).rowCount, 0);
  assert.equal((await as(p.preparer, "SELECT id FROM leads")).rowCount, 0);

  const update = (actor, lead, status, assignee = null) => as(actor, "SELECT app_update_lead($1,$2,$3,'note')", [lead, status, assignee]);
  await assert.rejects(update(p.preparer, first, "Contacted"), refused("PT403"));
  const schedule = (lead, local, zone = "America/New_York") => as(p.administrator, "SELECT app_schedule_appointment($1,$2,$3::timestamp,$4,30)", [uuid(), lead, local, zone]);
  await assert.rejects(schedule(first, "2030-06-03T10:00"), refused("PT409"), "needs an assignee");
  await update(p.administrator, first, "Contacted", p.preparer);
  await update(p.administrator, second, "Contacted", p.preparer);
  await assert.rejects(schedule(first, "2030-03-10T02:30"), refused("PT400"), "skipped daylight-saving time");
  await assert.rejects(schedule(first, "2030-06-03T10:00", "Mars/Olympus"), refused("PT400"));
  await assert.rejects(schedule(first, "2020-06-03T10:00"), refused("PT400"));
  const race = await Promise.allSettled([schedule(first, "2030-06-03T10:00"), schedule(second, "2030-06-03T10:15")]);
  assert.equal(race.filter((item) => item.status === "fulfilled").length, 1, "overlapping appointments cannot both be booked");
  assert.equal(race.find((item) => item.status === "rejected").reason.code, "PT409");
  const booked = race[0].status === "fulfilled" ? first : second;
  // 14:00 UTC and 10:00 New York are the same instant.
  await assert.rejects(schedule(booked === first ? second : first, "2030-06-03T14:00", "UTC"), refused("PT409"));
  await schedule(booked, "2030-06-04T11:00");
  const states = await one("SELECT count(*) FILTER (WHERE status='scheduled')::int AS live,count(*) FILTER (WHERE status='rescheduled')::int AS old FROM appointments WHERE lead_id=$1", [booked]);
  assert.deepEqual(states, { live: 1, old: 1 });
  const appointment = (await one("SELECT id FROM appointments WHERE lead_id=$1 AND status='scheduled'", [booked])).id;
  await as(p.administrator, "SELECT app_cancel_appointment($1,'Synthetic')", [appointment]);
  await assert.rejects(as(p.administrator, "SELECT app_cancel_appointment($1,'Synthetic')", [appointment]), refused("PT409"));

  await assert.rejects(as(p.administrator, "SELECT app_convert_lead($1)", [first]), refused("PT409"));
  await user("customer", email);
  await assert.rejects(as(p.preparer, "SELECT app_convert_lead($1)", [first]), refused("PT403"));
  await as(p.administrator, "SELECT app_convert_lead($1)", [first]);
  await assert.rejects(update(p.administrator, first, "Closed"), refused("PT409"));
}));

test("staff see only the contact name of their own upcoming appointments", { skip }, () => scenario(async ({ admin, as, p }) => {
  // A wide, random slot keeps reruns and the other tests from colliding with the overlap constraint.
  const year = 2040 + crypto.randomInt(0, 50);
  const lead = async (name, assignee) => {
    const id = uuid();
    await as(null, "SELECT app_submit_lead($1,$2,$3,'555-0100','Private synthetic inquiry',$4)", [id, name, `${id}@synthetic.protaxfiler.test`, sha()]);
    await as(p.administrator, "SELECT app_update_lead($1,'Contacted',$2,'Internal note')", [id, assignee]);
    return id;
  };
  const schedule = async (leadId, day) => {
    const id = uuid();
    await as(p.administrator, "SELECT app_schedule_appointment($1,$2,$3::timestamp,'America/New_York',30)", [id, leadId, `${year}-03-${day}T10:00`]);
    return id;
  };
  const mine = await schedule(await lead("Own Visitor", p.preparer), "03");
  const theirs = await schedule(await lead("Other Visitor", p.otherPreparer), "04");
  const reviewing = await schedule(await lead("Reviewer Visitor", p.reviewer), "05");
  const cancelled = await schedule(await lead("Cancelled Visitor", p.preparer), "06");
  await as(p.administrator, "SELECT app_cancel_appointment($1,'Synthetic')", [cancelled]);

  const names = async (actor) => Object.fromEntries((await as(actor, "SELECT * FROM app_appointment_contacts()")).rows
    .filter((row) => [mine, theirs, reviewing, cancelled].includes(row.appointment_id)).map((row) => [row.appointment_id, row.contact_name]));
  assert.deepEqual(await names(p.preparer), { [mine]: "Own Visitor" });
  assert.deepEqual(await names(p.otherPreparer), { [theirs]: "Other Visitor" });
  assert.deepEqual(await names(p.reviewer), { [reviewing]: "Reviewer Visitor" });
  assert.deepEqual(await names(p.administrator), { [mine]: "Own Visitor", [theirs]: "Other Visitor", [reviewing]: "Reviewer Visitor" });
  assert.deepEqual(await names(p.customer), {});
  assert.deepEqual(await names(null), {});
  assert.deepEqual(await names(uuid()), {});

  // The display name is the only new access: lead rows, notes and history stay closed.
  const columns = (await as(p.preparer, "SELECT * FROM app_appointment_contacts()")).fields.map((field) => field.name);
  assert.deepEqual(columns, ["appointment_id", "contact_name"]);
  for (const table of ["leads", "lead_events"]) assert.equal((await as(p.preparer, `SELECT * FROM ${table}`)).rowCount, 0);
  await assert.rejects(as(p.preparer, "UPDATE leads SET name='x'"), refused("42501"));

  // A past appointment and a suspended account reveal nothing.
  await admin.query("UPDATE appointments SET starts_at=now()-interval '2 hours',ends_at=now()-interval '1 hour' WHERE id=$1", [mine]);
  assert.deepEqual(await names(p.preparer), {});
  await admin.query("UPDATE users SET is_active=false WHERE id=$1", [p.otherPreparer]);
  assert.deepEqual(await names(p.otherPreparer), {});
}));

test("invoice ledger stays balanced under duplicates, concurrency and cancellation", { skip }, () => scenario(async ({ as, one, p, sessionFor, financialSessionFor }) => {
  const invoice = uuid();
  const absentGrantSession = await sessionFor(p.administrator);
  await assert.rejects(as(p.administrator,
    "SELECT app_create_invoice_commercial($1,$2,NULL,'Synthetic service',20000,CURRENT_DATE,NULL,$3)",
    [uuid(), p.customer, absentGrantSession]), refused("PT428"), "financial mutations require step-up");
  const adminSession = await financialSessionFor(p.administrator);
  const create = () => as(p.administrator,
    "SELECT app_create_invoice_commercial($1,$2,NULL,'Synthetic service',20000,CURRENT_DATE,NULL,$3)",
    [invoice, p.customer, adminSession]);
  await Promise.all([create(), create()]);
  const balance = async () => (await one("SELECT sum(amount_cents)::int AS b FROM invoice_entries WHERE invoice_id=$1", [invoice])).b;
  assert.equal(await balance(), 20000);
  for (const actor of [p.customer, p.preparer]) {
    await assert.rejects(as(actor, "SELECT app_record_test_payment($1,$2,100)", [uuid(), invoice]), refused("PT403"));
    const actorSession = await sessionFor(actor);
    await assert.rejects(as(actor, "SELECT app_adjust_invoice_commercial($1,$2,'discount',100,'x',$3)", [uuid(), invoice, actorSession]), refused("PT403"));
    await assert.rejects(as(actor, "SELECT app_cancel_invoice_commercial($1,'x',$2)", [invoice, actorSession]), refused("PT403"));
  }
  await as(p.administrator, "SELECT app_adjust_invoice_commercial($1,$2,'discount',2000,'Synthetic discount',$3)", [uuid(), invoice, adminSession]);
  const payment = uuid();
  const pay = (amount, key = uuid()) => as(p.administrator, "SELECT app_record_test_payment($1,$2,$3)", [key, invoice, amount]);
  await pay(5000, payment);
  await pay(5000, payment);
  assert.equal(await balance(), 13000, "a retried payment is recorded once");
  await assert.rejects(pay(6000, payment), refused("PT409"));
  const race = await Promise.allSettled([pay(10000), pay(10000)]);
  assert.equal(race.filter((item) => item.status === "fulfilled").length, 1);
  assert.equal(await balance(), 3000);
  await assert.rejects(as(p.administrator, "SELECT app_adjust_invoice_commercial($1,$2,'discount',4000,'too much',$3)", [uuid(), invoice, adminSession]), refused("PT409"));
  assert.equal((await as(p.customer, "SELECT id FROM invoices WHERE id=$1", [invoice])).rowCount, 1);
  assert.equal((await as(p.otherCustomer, "SELECT id FROM invoice_entries WHERE invoice_id=$1", [invoice])).rowCount, 0);
  await as(p.administrator, "SELECT app_cancel_invoice_commercial($1,'Synthetic cancellation',$2)", [invoice, adminSession]);
  assert.equal(await balance(), 0);
  await assert.rejects(as(p.administrator, "SELECT app_cancel_invoice_commercial($1,'again',$2)", [invoice, adminSession]), refused("PT409"));
  await assert.rejects(pay(100), refused("PT409"));
  for (const table of ["invoices", "invoice_entries", "referral_ledger", "referrals"]) {
    await assert.rejects(as(p.administrator, `DELETE FROM ${table}`), refused("42501"), table);
    await assert.rejects(as(p.administrator, `INSERT INTO ${table} DEFAULT VALUES`), refused("42501"), table);
  }
}));

test("referrals resist self-referral and duplicates, and credit cannot be overspent", { skip }, () => scenario(async (ctx) => {
  const { admin, as, one, p, financialSessionFor } = ctx;
  await admin.query("UPDATE referral_campaigns SET enabled=false");
  const referrer = await one("SELECT referral_code,email FROM users WHERE id=$1", [p.customer]);
  const register = (email, code = referrer.referral_code, id = uuid()) => as(null,
    "SELECT register_referred_customer($1,$2,'scrypt$00$00','Referred Person',$3,$4,9999999999,'http://localhost/v','{}'::jsonb,$5)",
    [id, email, sha().slice(0, 14).toUpperCase(), sha(), code]).then(() => id);
  const fresh = () => `${uuid()}@synthetic.protaxfiler.test`;
  await assert.rejects(register(fresh()), refused("PT400"), "no enabled campaign");
  const campaign = uuid();
  await assert.rejects(as(p.customer, "SELECT app_create_campaign_commercial($1,'x','x','fixed',2500,'return_acknowledged',1,true,NULL,NULL)", [campaign]), refused("PT403"));
  await as(p.administrator, "SELECT app_create_campaign_commercial($1,'Synthetic','Synthetic terms','fixed',2500,'account_verified',1,true,NULL,NULL)", [campaign]);
  await assert.rejects(register(referrer.email.replace("@", "+alias@")), refused("PT400"), "self-referral through an alias");
  await assert.rejects(register(fresh(), "NOTACODE"), refused("PT400"));
  const email = fresh();
  const referred = await register(email);
  await assert.rejects(register(email), refused("23505"), "one attribution per person");
  const second = await register(fresh());
  const referral = async (user) => (await one("SELECT id FROM referrals WHERE referred_id=$1", [user])).id;
  const [a, b] = [await referral(referred), await referral(second)];
  const qualify = (id) => as(p.administrator, "SELECT app_review_referral($1,'qualified')", [id]);
  const approve = (id) => as(p.administrator, "SELECT app_approve_referral($1)", [id]);
  await assert.rejects(qualify(a), refused("PT409"), "milestone not reached");
  await assert.rejects(approve(a), refused("PT409"));
  await admin.query("UPDATE users SET email_verified_at=now() WHERE id=ANY($1)", [[referred, second]]);
  await qualify(a);
  await qualify(b);
  const approvals = await Promise.allSettled([approve(a), approve(a), approve(b)]);
  assert.equal(approvals.filter((item) => item.status === "fulfilled").length, 1, "one reward within the limit of one");
  const awarded = (await one("SELECT referral_id FROM referral_ledger WHERE user_id=$1", [p.customer])).referral_id;
  const credit = async () => (await one("SELECT COALESCE(sum(amount_cents),0)::int AS b FROM referral_ledger WHERE user_id=$1", [p.customer])).b;
  assert.equal(await credit(), 2500);

  const invoices = [uuid(), uuid()];
  const adminSession = await financialSessionFor(p.administrator);
  for (const id of invoices) await as(p.administrator,
    "SELECT app_create_invoice_commercial($1,$2,NULL,'Synthetic',5000,CURRENT_DATE,NULL,$3)", [id, p.customer, adminSession]);
  const redeem = (invoice, amount = 2500, actor = p.customer, key = uuid()) => as(actor, "SELECT app_redeem_credit($1,$2,$3)", [key, invoice, amount]);
  await assert.rejects(redeem(invoices[0], 2500, p.otherCustomer), refused("PT404"));
  await assert.rejects(redeem(invoices[0], 2600), refused("PT409"));
  const race = await Promise.allSettled([redeem(invoices[0]), redeem(invoices[1])]);
  assert.equal(race.filter((item) => item.status === "fulfilled").length, 1, "credit is spent once");
  assert.equal(await credit(), 0);
  const used = race[0].status === "fulfilled" ? invoices[0] : invoices[1];
  const reverse = () => as(p.administrator, "SELECT app_reverse_referral($1,'Synthetic reversal')", [awarded]);
  await assert.rejects(reverse(), refused("PT409"), "used credit cannot be clawed back into a negative balance");
  await as(p.administrator, "SELECT app_cancel_invoice_commercial($1,'Synthetic',$2)", [used, adminSession]);
  assert.equal(await credit(), 2500);
  await reverse();
  await assert.rejects(reverse(), refused("PT409"));
  assert.equal(await credit(), 0);
  assert.equal((await one("SELECT sum(amount_cents)::int AS b FROM invoice_entries WHERE invoice_id=$1", [used])).b, 0);
  assert.equal((await as(p.otherCustomer, "SELECT id FROM referral_ledger")).rowCount, 0);
  await admin.query("UPDATE referral_campaigns SET enabled=false");
}));

test("audit history, content and administration are restricted", { skip }, () => scenario(async ({ as, p, sessionFor }) => {
  for (const actor of [p.customer, p.preparer, p.reviewer, null]) {
    await assert.rejects(as(actor, "SELECT * FROM app_audit_history('','',NULL,NULL)"), refused("PT403"));
    await assert.rejects(as(actor, "SELECT * FROM app_notification_stats()"), refused("PT403"));
    const sessionHash = actor ? await sessionFor(actor) : sha();
    await assert.rejects(as(actor, "SELECT app_save_commercial_settings($1,$2,$3,$4,$5,$6,$7,$8)",
      ["x", "", "", "", "", "", "", sessionHash]), refused("PT403"));
    await assert.rejects(as(actor, "SELECT app_save_content_item($1,'faq','x','x',1,true)", [uuid()]), refused("PT403"));
  }
  await assert.rejects(as(p.administrator, "SELECT details_json FROM audit_logs"), refused("42501"));
  const history = await as(p.administrator, "SELECT * FROM app_audit_history('','',NULL,NULL) LIMIT 1");
  assert.ok(!history.fields.some((field) => field.name === "details_json"));
  const draft = uuid();
  await as(p.administrator, "SELECT app_save_content_item($1,'faq','Draft question','Draft answer',900,false)", [draft]);
  assert.equal((await as(null, "SELECT id FROM content_items WHERE id=$1", [draft])).rowCount, 0);
  assert.equal((await as(p.administrator, "SELECT id FROM content_items WHERE id=$1", [draft])).rowCount, 1);
}));

test("external payment reports require customer ownership and verified step-up, with balanced reversals", { skip }, () => scenario(async (ctx) => {
  const { as, one, p, financialSessionFor, sessionFor } = ctx;
  const invoice = uuid();
  const createSession = await financialSessionFor(p.administrator);
  await as(p.administrator, "SELECT app_create_invoice_commercial($1,$2,NULL,'Synthetic service',10000,CURRENT_DATE,NULL,$3)",
    [invoice, p.customer, createSession]);
  const requestKey = uuid();
  const reportId = uuid();
  const reference = `SYNTHETIC-TRACE-${uuid()}`;
  const report = () => as(p.customer,
    "SELECT app_report_external_payment($1,$2,$3,'ach',5000,CURRENT_DATE,$4)",
    [reportId, requestKey, invoice, reference]);
  await report();
  await report();
  assert.equal((await one("SELECT sum(amount_cents)::int AS total FROM invoice_entries WHERE invoice_id=$1", [invoice])).total, 10000,
    "a payment report alone never changes the invoice balance");
  await assert.rejects(as(p.otherCustomer,
    "SELECT app_report_external_payment($1,$2,$3,'ach',5000,CURRENT_DATE,'SYNTHETIC-TRACE-OTHER')",
    [uuid(), uuid(), invoice]), refused("PT404"));
  await assert.rejects(as(p.customer,
    "SELECT app_report_external_payment($1,$2,$3,'ach',5000,CURRENT_DATE,$4)",
    [uuid(), uuid(), invoice, reference]), refused("PT409"), "a payment reference cannot be reported twice");
  assert.equal((await as(p.otherCustomer, "SELECT id FROM external_payment_reports WHERE id=$1", [reportId])).rowCount, 0);
  const withoutStepUp = await sessionFor(p.administrator);
  await assert.rejects(as(p.administrator, "SELECT app_resolve_external_payment($1,'verify','',$2)", [reportId, withoutStepUp]), refused("PT428"));
  await assert.rejects(as(p.customer, "SELECT app_resolve_external_payment($1,'verify','',$2)", [reportId, withoutStepUp]), refused("PT403"));
  const verifySession = await financialSessionFor(p.administrator);
  const verify = () => as(p.administrator, "SELECT app_resolve_external_payment($1,'verify','',$2)", [reportId, verifySession]);
  await verify();
  await verify();
  assert.equal((await one("SELECT sum(amount_cents)::int AS total FROM invoice_entries WHERE invoice_id=$1", [invoice])).total, 5000,
    "verified payment is added exactly once");
  assert.equal((await one("SELECT status FROM external_payment_reports WHERE id=$1", [reportId])).status, "verified");
  const reverseSession = await financialSessionFor(p.administrator);
  const reverse = () => as(p.administrator, "SELECT app_reverse_external_payment($1,'Synthetic correction',$2)", [reportId, reverseSession]);
  await reverse();
  await reverse();
  assert.equal((await one("SELECT sum(amount_cents)::int AS total FROM invoice_entries WHERE invoice_id=$1", [invoice])).total, 10000,
    "reversal appends a balancing entry exactly once");
  assert.equal((await one("SELECT status FROM external_payment_reports WHERE id=$1", [reportId])).status, "reversed");
}));

test("external filing milestones are assignment-gated and require authorization, submission and acceptance", { skip }, () => scenario(async (ctx) => {
  const { admin, as, p } = ctx;
  const filing = await filingWithAssignment(ctx);
  const source = await upload(ctx, p.customer, filing, "W-2");
  await as(p.customer, "SELECT app_submit_filing($1)", [filing]);
  await move(ctx, p.preparer, filing, "In Preparation");
  await as(p.preparer, "SELECT app_review_document($1,'approved','',false)", [source]);
  await reviewAndAcknowledge(ctx, filing);
  const today = (await admin.query("SELECT CURRENT_DATE::text AS value")).rows[0].value;
  const record = (actor, milestone, sourceType = "") =>
    as(actor, "SELECT app_record_external_filing_milestone($1,$2,$3::date,$4,'SYNTHETIC-EXT-REF','Synthetic workflow check')",
      [filing, milestone, today, sourceType]);
  await assert.rejects(record(p.customer, "authorization_recorded", "signed_form_received"), refused("PT403"), "customers cannot record filing milestones");
  await assert.rejects(record(p.otherPreparer, "authorization_recorded", "signed_form_received"), refused("PT403"), "unassigned preparers cannot record milestones");
  await assert.rejects(record(p.reviewer, "authorization_recorded", "signed_form_received"), refused("PT403"), "reviewers cannot record external filing milestones");
  await assert.rejects(record(p.preparer, "submitted"), refused("PT409"), "external authorization must precede submission");
  await assert.rejects(record(p.preparer, "accepted"), refused("PT409"), "acceptance requires a recorded submission");
  await record(p.preparer, "authorization_recorded", "signed_form_received");
  await record(p.preparer, "submitted");
  await record(p.preparer, "accepted");
  await record(p.preparer, "completed");
  assert.equal((await admin.query("SELECT status FROM applications WHERE id=$1", [filing])).rows[0].status, "Completed");
  assert.equal((await as(p.customer, "SELECT id FROM external_filing_milestones WHERE application_id=$1", [filing])).rowCount, 0,
    "customers cannot read staff-only external processing references");
  assert.equal((await as(p.preparer, "SELECT id FROM external_filing_milestones WHERE application_id=$1", [filing])).rowCount, 4);
  assert.equal((await as(p.otherPreparer, "SELECT id FROM external_filing_milestones WHERE application_id=$1", [filing])).rowCount, 0,
    "unassigned staff cannot read external processing references");
  await assert.rejects(record(p.preparer, "submitted"), refused("PT409"), "closed filings cannot record more milestones");
}));

test("referral campaign date windows prevent early attribution and qualification", { skip }, () => scenario(async ({ admin, as, one, p }) => {
  await admin.query("UPDATE referral_campaigns SET enabled=false");
  const future = uuid();
  await as(p.administrator, `SELECT app_create_campaign_commercial($1,'Future','Synthetic terms','fixed',1000,
    'account_verified',NULL,true,CURRENT_DATE+1,NULL)`, [future]);
  const referrer = await one("SELECT referral_code FROM users WHERE id=$1", [p.customer]);
  const register = (id = uuid()) => as(null,
    "SELECT register_referred_customer($1,$2,'scrypt$00$00','Synthetic Referred',$3,$4,9999999999,'http://localhost/v','{}'::jsonb,$5)",
    [id, `${id}@synthetic.protaxfiler.test`, sha().slice(0, 14).toUpperCase(), sha(), referrer.referral_code]);
  await assert.rejects(register(), refused("PT400"), "a not-yet-active campaign cannot accept referrals");

  const active = uuid();
  await as(p.administrator, `SELECT app_create_campaign_commercial($1,'Active','Synthetic terms','fixed',1000,
    'account_verified',NULL,true,CURRENT_DATE,CURRENT_DATE)`, [active]);
  const referredId = uuid();
  await register(referredId);
  await admin.query("UPDATE users SET email_verified_at=now() WHERE id=$1", [referredId]);
  await admin.query("UPDATE referral_campaigns SET starts_on=CURRENT_DATE+1,ends_on=CURRENT_DATE+1 WHERE id=$1", [active]);
  const referralId = (await one("SELECT id FROM referrals WHERE referred_id=$1", [referredId])).id;
  await assert.rejects(as(p.administrator, "SELECT app_review_referral($1,'qualified')", [referralId]), refused("PT409"),
    "an attribution outside the configured date window cannot qualify");
}));

test("MFA recovery fails closed, needs two people and forces fresh enrollment", { skip }, () => scenario(async (ctx) => {
  const { admin, as, one, p } = ctx;
  const email = (await one("SELECT email FROM users WHERE id=$1", [p.customer])).email;
  await admin.query("INSERT INTO mfa_credentials(user_id,secret_ciphertext,enabled_at) VALUES($1,'synthetic',now())", [p.customer]);
  await admin.query("INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES($1,$2,9999999999)", [sha(), p.customer]);
  await admin.query("UPDATE identity_verification_policies SET retired_at=now() WHERE retired_at IS NULL");
  const request = uuid();
  const open = (actor, method = "synthetic-video-check", id = request) =>
    as(actor, "SELECT app_request_customer_mfa_recovery($1,$2,$3,'SYNTHETIC-REF-1')", [id, email, method]);
  const decide = (actor, approve = true) => as(actor, "SELECT app_decide_customer_mfa_recovery($1,$2,$3,9999999999,'http://localhost/reset')", [request, approve, sha()]);
  await assert.rejects(open(p.owner), refused("PT503"), "no approved policy");
  await assert.rejects(as(p.owner, "INSERT INTO identity_verification_policies(id,version,methods,approved_by) VALUES($1,'x','{x}','x')", [uuid()]), refused("42501"));
  await admin.query("INSERT INTO identity_verification_policies(id,version,methods,approved_by) VALUES($1,'TEST-ONLY','{synthetic-video-check}','Integration test fixture')", [uuid()]);
  try {
    for (const actor of [p.customer, p.preparer, p.reviewer]) await assert.rejects(open(actor), refused("PT403"));
    await assert.rejects(open(p.owner, "unapproved"), refused("PT400"));
    await open(p.owner);
    await assert.rejects(open(p.administrator, "synthetic-video-check", uuid()), refused("23505"));
    await assert.rejects(decide(p.owner), refused("PT403"), "requester cannot approve");
    await assert.rejects(decide(p.administrator), refused("PT403"), "approval needs a super-administrator");
    await admin.query("UPDATE mfa_recovery_requests SET requested_by=$1 WHERE id=$2", [p.administrator, request]);
    await decide(p.owner);
    await assert.rejects(decide(p.owner), refused("PT409"));
    const state = await one(`SELECT u.mfa_reenrollment_required AS required,u.password_hash LIKE 'disabled$%' AS disabled,
      (SELECT count(*)::int FROM mfa_credentials m WHERE m.user_id=u.id) AS factors,
      (SELECT count(*)::int FROM auth_sessions s WHERE s.user_id=u.id AND s.revoked_at IS NULL) AS sessions
      FROM users u WHERE u.id=$1`, [p.customer]);
    assert.deepEqual(state, { required: true, disabled: true, factors: 0, sessions: 0 });
    assert.equal((await as(p.customer, "SELECT app_actor_role() AS role")).rows[0].role, "none");
    assert.equal((await as(p.customer, "SELECT id FROM user_notifications")).rowCount, 0);
    const session = sha();
    assert.equal((await as(null, "SELECT app_start_session($1,$2,9999999999,NULL,NULL) AS r", [p.customer, session])).rows[0].r, "enrollment");
    assert.equal((await as(null, "SELECT id FROM app_pending_staff_enrollment($1)", [session])).rowCount, 1);
    await admin.query("INSERT INTO mfa_credentials(user_id,secret_ciphertext) VALUES($1,'synthetic')", [p.customer]);
    await admin.query("UPDATE mfa_credentials SET enabled_at=now() WHERE user_id=$1", [p.customer]);
    assert.equal((await as(p.customer, "SELECT app_actor_role() AS role")).rows[0].role, "customer");
  } finally {
    await admin.query("UPDATE identity_verification_policies SET retired_at=now() WHERE retired_at IS NULL");
  }
}));
