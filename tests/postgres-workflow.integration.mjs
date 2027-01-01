// Phase 5A.4 database authorization checks using the restricted runtime role.
// The administrator connection only arranges fixtures. No files are involved here.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import pg from "pg";
import { confirmFixtureInformation } from "./support/filing-information.mjs";
import { minimumDocumentStorageLimitBytes } from "../lib/document-storage-limit.mjs";

const url = process.env.DATABASE_TEST_URL;
const adminUrl = process.env.DATABASE_TEST_MIGRATION_URL;
const skip = !url || !adminUrl;
const refused = (code) => ({ code });
const uuid = () => crypto.randomUUID();
const sha = () => crypto.randomBytes(32).toString("hex");

/** Runs one scenario with two customers, their filings and assigned staff. */
async function scenario(run) {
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
  const user = async (role) => {
    const id = uuid();
    await admin.query("INSERT INTO users(id,email,password_hash,name,role,email_verified_at) VALUES($1,$2,'scrypt$00$00',$3,$4,now())",
      [id, `${id}@synthetic.protaxfiler.test`, `Synthetic ${role}`, role]);
    if (role !== "customer") await admin.query("INSERT INTO mfa_credentials(user_id,secret_ciphertext,enabled_at) VALUES($1,'synthetic',now())", [id]);
    return id;
  };
  try {
    const p = {
      customer: await user("customer"), otherCustomer: await user("customer"),
      preparer: await user("tax_preparer"), otherPreparer: await user("tax_preparer"),
      reviewer: await user("tax_reviewer"), otherReviewer: await user("tax_reviewer"),
      administrator: await user("administrator"),
    };
    const filing = async (customerId, taxYear = 2025) => {
      const id = uuid();
      await as(customerId, "SELECT app_create_customer_application($1,$2,'Original return','Federal')", [id, taxYear]);
      await as(customerId, "SELECT app_save_customer_questionnaire($1,$2::jsonb,$3::jsonb)",
        [id, JSON.stringify({ filingStatus: "Single", incomeSources: ["W-2 wages"] }), JSON.stringify({ spouse: null, dependents: [] })]);
      await confirmFixtureInformation(admin, as, customerId, id);
      return id;
    };
    const assign = (filingId, preparer = p.preparer, reviewer = p.reviewer) =>
      as(p.administrator, "SELECT app_assign_customer_filing($1,$2,$3)", [filingId, preparer, reviewer]);
    const upload = async (actor, filingId, category, replaces = null, requestId = null) => {
      const id = uuid();
      await as(actor, "SELECT app_register_document($1,$2,$3,$4,$5,'application/pdf',100,$6,'fixture')",
        [id, filingId, category, replaces, requestId, sha()]);
      return id;
    };
    const review = (actor, documentId, decision, note = "", verified = false) =>
      as(actor, "SELECT app_review_document($1,$2,$3,$4)", [documentId, decision, note, verified]);
    const move = (actor, filingId, status, reason = "") => as(actor, "SELECT app_transition_filing($1,$2,$3)", [filingId, status, reason]);
    const status = async (filingId) => (await admin.query("SELECT status FROM applications WHERE id=$1", [filingId])).rows[0].status;
    const visible = async (actor, documentId) => (await as(actor, "SELECT * FROM app_authorize_document($1)", [documentId])).rowCount === 1;
    await run({ app, admin, as, p, filing, assign, upload, review, move, status, visible });
  } finally {
    await app.end();
    await admin.end();
  }
}

/** Customer filing submitted and taken into preparation, with its W-2 accepted. */
async function inPreparation({ as, p, filing, assign, upload, review, move }) {
  const id = await filing(p.customer);
  await assign(id);
  const w2 = await upload(p.customer, id, "W-2");
  await as(p.customer, "SELECT app_submit_filing($1)", [id]);
  await move(p.preparer, id, "In Preparation");
  await review(p.preparer, w2, "approved");
  return { id, w2 };
}

test("runtime role cannot write workflow tables or read storage keys", { skip }, () => scenario(async ({ as, p }) => {
  for (const table of ["documents", "document_requests", "preparation_tasks", "return_reviews", "application_messages", "message_reads"]) {
    await assert.rejects(as(p.administrator, `INSERT INTO ${table} DEFAULT VALUES`), refused("42501"), table);
    await assert.rejects(as(p.administrator, `DELETE FROM ${table}`), refused("42501"), table);
  }
  await assert.rejects(as(p.administrator, "SELECT object_name FROM documents"), refused("42501"));
  await assert.rejects(as(p.administrator, "UPDATE applications SET status='Completed'"), refused("42501"));
  await assert.rejects(as(p.administrator, "SELECT app_set_filing_status($1,'Draft','Completed','')", [uuid()]), refused("42501"));
  await assert.rejects(as(p.administrator, "SELECT app_record_filing_event($1,'x',NULL,NULL,NULL,'x')", [uuid()]), refused("42501"));
}));

test("document storage limit is enforced across customers", { skip }, () => scenario(async ({ as, admin, p, filing }) => {
  const firstFiling = await filing(p.customer);
  const secondFiling = await filing(p.otherCustomer);
  const firstDocument = uuid();
  const secondDocument = uuid();
  const size = 6 * 1024 * 1024;
  const before = await admin.query("SELECT count(*)::int AS documents,coalesce(sum(byte_size),0)::bigint AS bytes FROM documents");
  const proposedLimit = BigInt(before.rows[0].bytes) + BigInt(size);
  const limit = String(proposedLimit < BigInt(minimumDocumentStorageLimitBytes)
    ? BigInt(minimumDocumentStorageLimitBytes)
    : proposedLimit);
  const register = (actor, documentId, applicationId) => as(actor, `
    SELECT app_register_document($1,$2,'W-2',NULL,NULL,'application/pdf',$3,$4,'fixture','s3',$5)
  `, [documentId, applicationId, size, sha(), limit]);
  const concurrent = await Promise.allSettled([
    register(p.customer, firstDocument, firstFiling),
    register(p.otherCustomer, secondDocument, secondFiling),
  ]);
  assert.equal(concurrent.filter((result) => result.status === "fulfilled").length, 1,
    JSON.stringify(concurrent.map((result) => result.status === "rejected"
      ? { status: result.status, code: result.reason.code, message: result.reason.message }
      : { status: result.status })));
  assert.equal(concurrent.find((result) => result.status === "rejected").reason.code, "PT413");
  const totals = await admin.query("SELECT count(*)::int AS documents,sum(byte_size)::bigint AS bytes FROM documents");
  assert.equal(totals.rows[0].documents, before.rows[0].documents + 1);
  assert.equal(BigInt(totals.rows[0].bytes), BigInt(before.rows[0].bytes) + BigInt(size));
  const created = await admin.query("SELECT id FROM documents WHERE id=ANY($1::uuid[])", [[firstDocument, secondDocument]]);
  assert.equal(created.rowCount, 1);
}));

test("documents and messages are isolated by customer, tax year, assignment and visibility", { skip }, () => scenario(async (ctx) => {
  const { as, p, filing, assign, upload, visible } = ctx;
  const current = await filing(p.customer, 2025);
  const prior = await filing(p.customer, 2024);
  const other = await filing(p.otherCustomer, 2025);
  await assign(current);
  const document = await upload(p.customer, current, "W-2");

  assert.equal(await visible(p.customer, document), true);
  assert.equal(await visible(p.preparer, document), true);
  for (const actor of [p.otherCustomer, p.otherPreparer, p.otherReviewer, null]) assert.equal(await visible(actor, document), false);
  assert.equal((await as(p.otherCustomer, "SELECT id FROM documents WHERE id=$1", [document])).rowCount, 0);
  await assert.rejects(upload(p.otherCustomer, current, "W-2"), refused("PT404"));
  // A version from one tax year can never be replaced from another year or customer.
  await assert.rejects(upload(p.customer, prior, "W-2", document), refused("PT404"));
  await assert.rejects(upload(p.otherCustomer, other, "W-2", document), refused("PT404"));
  await assert.rejects(upload(p.preparer, current, "W-2"), refused("PT403"));
  await assert.rejects(upload(p.customer, current, "Prepared return"), refused("PT403"));

  const post = (actor, filingId, internal) => as(actor, "SELECT app_post_message($1,$2,'synthetic',$3)", [uuid(), filingId, internal]);
  await post(p.customer, current, false);
  await post(p.preparer, current, true);
  await post(p.preparer, current, false);
  await assert.rejects(post(p.customer, current, true), refused("PT403"));
  await assert.rejects(post(p.otherCustomer, current, false), refused("PT404"));
  await assert.rejects(post(p.otherPreparer, current, false), refused("PT404"));
  await assert.rejects(post(p.customer, prior, false), refused("PT409"));
  const read = async (actor) => (await as(actor, "SELECT visibility FROM application_messages WHERE application_id=$1", [current])).rows;
  assert.deepEqual((await read(p.customer)).map((row) => row.visibility), ["customer", "customer"]);
  assert.equal((await read(p.preparer)).length, 3);
  assert.equal((await read(p.otherCustomer)).length, 0);
  assert.equal((await read(p.otherPreparer)).length, 0);

  await assign(current, p.otherPreparer);
  assert.equal(await visible(p.preparer, document), false);
  assert.equal((await read(p.preparer)).length, 0);
  await assert.rejects(post(p.preparer, current, false), refused("PT404"));
  assert.equal(await visible(p.otherPreparer, document), true);
}));

test("filing statuses follow the permitted roles, prerequisites and reasons", { skip }, () => scenario(async (ctx) => {
  const { as, p, filing, assign, upload, review, move, status } = ctx;
  const id = await filing(p.customer);
  await assign(id);
  await assert.rejects(as(p.customer, "SELECT app_submit_filing($1)", [id]), refused("PT409"));
  const w2 = await upload(p.customer, id, "W-2");
  await assert.rejects(as(p.otherCustomer, "SELECT app_submit_filing($1)", [id]), refused("PT404"));
  await as(p.customer, "SELECT app_submit_filing($1)", [id]);
  await assert.rejects(move(p.customer, id, "In Preparation"), refused("PT403"));
  await assert.rejects(move(p.otherPreparer, id, "In Preparation"), refused("PT404"));
  await assert.rejects(move(p.reviewer, id, "In Preparation"), refused("PT403"));
  await assert.rejects(move(p.administrator, id, "Completed"), refused("PT403"));
  await move(p.preparer, id, "In Preparation");
  await assert.rejects(move(p.preparer, id, "Ready for Customer Review"), refused("PT403"));
  await assert.rejects(move(p.administrator, id, "Ready for Quality Review"), refused("PT403"));
  // Prerequisites for independent review.
  await assert.rejects(move(p.preparer, id, "Ready for Quality Review"), refused("PT409"));
  await upload(p.preparer, id, "Prepared return");
  await assert.rejects(move(p.preparer, id, "Ready for Quality Review"), refused("PT409"));
  await review(p.preparer, w2, "approved");
  const task = uuid();
  await as(p.preparer, "SELECT app_create_task($1,$2,'Verify wages','')", [task, id]);
  await assert.rejects(move(p.preparer, id, "Ready for Quality Review"), refused("PT409"));
  await as(p.preparer, "SELECT app_update_task($1,'completed')", [task]);

  await assert.rejects(move(p.preparer, id, "On Hold"), refused("PT400"));
  await move(p.preparer, id, "On Hold", "Synthetic pause");
  await assert.rejects(move(p.preparer, id, "Ready for Quality Review"), refused("PT403"));
  await move(p.preparer, id, "In Preparation");
  await move(p.preparer, id, "Ready for Quality Review");
  await assert.rejects(move(p.preparer, id, "In Quality Review"), refused("PT403"));
  await assert.rejects(move(p.preparer, id, "Cancelled", "no"), refused("PT403"));
  await move(p.administrator, id, "Cancelled", "Synthetic cancellation");
  assert.equal(await status(id), "Cancelled");
  await assert.rejects(upload(p.customer, id, "W-2"), refused("PT409"));
  const history = await as(p.administrator, "SELECT details_json FROM application_events WHERE application_id=$1 AND to_status='Cancelled'", [id]);
  assert.equal(history.rows[0].details_json.reason, "Synthetic cancellation");
}));

test("approval is independent, version-bound and invalidated by a new return", { skip }, () => scenario(async (ctx) => {
  const { admin, as, p, upload, review, move, status, visible } = ctx;
  const { id } = await inPreparation(ctx);
  const first = await upload(p.preparer, id, "Prepared return");
  assert.equal(await visible(p.customer, first), false);
  await move(p.preparer, id, "Ready for Quality Review");
  await assert.rejects(review(p.reviewer, first, "approved", "", true), refused("PT409"));
  await move(p.reviewer, id, "In Quality Review");
  for (const actor of [p.preparer, p.administrator]) await assert.rejects(review(actor, first, "approved", "", true), refused("PT403"));
  await assert.rejects(review(p.otherReviewer, first, "approved", "", true), refused("PT404"));
  await assert.rejects(review(p.reviewer, first, "approved", "", false), refused("PT400"));
  await assert.rejects(review(p.reviewer, first, "rejected"), refused("PT400"));
  await review(p.reviewer, first, "approved", "", true);
  assert.equal(await status(id), "Ready for Customer Review");
  assert.equal(await visible(p.customer, first), true);
  await assert.rejects(upload(p.preparer, id, "Prepared return"), refused("PT409"));

  await move(p.preparer, id, "In Preparation", "Correct a synthetic figure");
  assert.equal(await visible(p.customer, first), false);
  const second = await upload(p.preparer, id, "Prepared return");
  // The earlier approval no longer counts for anything.
  await assert.rejects(review(p.reviewer, first, "approved", "", true), refused("PT409"));
  await move(p.preparer, id, "Ready for Quality Review");
  await move(p.reviewer, id, "In Quality Review");
  await assert.rejects(review(p.reviewer, first, "approved", "", true), refused("PT409"));
  await review(p.reviewer, second, "approved", "", true);
  const answer = (actor, documentId, decision, note = "") =>
    as(actor, "SELECT app_customer_return_decision($1,$2,$3,$4)", [id, documentId, decision, note]);
  await assert.rejects(answer(p.customer, first, "acknowledged"), refused("PT409"));
  await assert.rejects(answer(p.otherCustomer, second, "acknowledged"), refused("PT404"));
  await assert.rejects(answer(p.preparer, second, "acknowledged"), refused("PT404"));
  await answer(p.customer, second, "acknowledged");
  assert.equal(await status(id), "Customer Acknowledged Review");
  assert.equal(await visible(p.customer, first), false);
  assert.equal(await visible(p.customer, second), true);

  const reviews = await as(p.customer, "SELECT stage FROM return_reviews WHERE application_id=$1", [id]);
  assert.deepEqual(reviews.rows.map((row) => row.stage), ["customer"]);
  await assert.rejects(as(p.reviewer, "UPDATE return_reviews SET decision='approved'"), refused("42501"));
  // The database constraint holds even for a privileged connection.
  await assert.rejects(admin.query("UPDATE documents SET reviewed_by=uploaded_by WHERE id=$1", [second]), refused("23514"));
  await assert.rejects(admin.query("UPDATE applications SET assigned_reviewer_id=assigned_preparer_id WHERE id=$1", [id]), refused("23514"));
}));

test("concurrent replacements of one version allow exactly one winner", { skip }, () => scenario(async ({ p, filing, upload }) => {
  const id = await filing(p.customer);
  const original = await upload(p.customer, id, "W-2");
  const results = await Promise.allSettled([upload(p.customer, id, "W-2", original), upload(p.customer, id, "W-2", original)]);
  assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(results.find((result) => result.status === "rejected").reason.code, "PT409");
}));
