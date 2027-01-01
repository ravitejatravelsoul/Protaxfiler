// The synthetic-only guard, the email outbox and delivery recovery, against a throwaway
// database. The transport here is a stand-in; the staging test uses the capture service.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { deliverNext, maximumAttempts, messageId } from "../lib/email/delivery.mjs";
import { createTransport } from "../lib/email/transport.mjs";
import { createImportTarget } from "./support/import-target.mjs";

let target;
let database;
const sent = [];
let broken = false;
const transport = {
  async send(message) {
    if (broken) throw Object.assign(new Error("synthetic outage for someone@synthetic.protaxfiler.test"), { code: "ECONNECTION" });
    sent.push(message);
  },
  async wasAccepted(id) {
    return sent.some((message) => message.messageId === id);
  },
};
const deliver = (extra = {}) => deliverNext({ client: database, transport, baseUrl: "http://localhost:3200", retryBaseSeconds: 0, ...extra });
const rows = async (sql, values) => (await database.query(sql, values)).rows;
const outbox = () => rows("SELECT * FROM email_outbox ORDER BY created_at");
const user = async (email, role = "customer") => {
  const id = randomUUID();
  await database.query("INSERT INTO users(id,email,password_hash,name,role,email_verified_at) VALUES($1,$2,'scrypt$00$00','Synthetic Person',$3,now())", [id, email, role]);
  return id;
};
const notify = (id, source) => database.query("SELECT app_notify($1,'billing','New invoice','Amount due: 999','/payments',$2)", [id, source]);
let customer;

before(async () => {
  target = await createImportTarget();
  database = target.database;
});
after(async () => { await target?.drop(); });

describe("outbox", () => {
  test("legacy workers can claim mail with the one-argument function after an upgrade", async () => {
    await database.query("BEGIN");
    try {
      await database.query("SET LOCAL ROLE protaxfiler_worker");
      const result = await database.query("SELECT * FROM app_claim_email($1)", [1]);
      assert.deepEqual(result.fields.map((field) => field.name),
        ["id", "recipient", "template", "title", "link", "attempts", "reclaimed"]);
    } finally {
      await database.query("ROLLBACK");
    }
  });

  test("nothing is queued or restricted until the deployment turns it on", async () => {
    customer = await user("person@gmail.com");
    await notify(customer, "before");
    assert.equal((await outbox()).length, 0);
    await database.query("DELETE FROM users WHERE id=$1", [customer]);
    await database.query("UPDATE deployment_policy SET synthetic_only=true,email_outbox=true");
  });

  test("real-looking data is refused wherever it would be stored", async () => {
    const refused = (promise) => assert.rejects(promise, { code: "PT422" });
    await refused(user("person@gmail.com"));
    customer = await user("casey@synthetic.protaxfiler.test");
    const profile = (data) => database.query("INSERT INTO profiles(user_id,data_json) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET data_json=EXCLUDED.data_json", [customer, data]);
    await refused(profile({ phone: "212-867-5309" }));
    await refused(profile({ address: "12 Oak Street" }));
    await refused(profile({ occupation: "123-45-6789" }));
    await refused(profile({ notes: "Employer 12-3456789" }));
    await profile({ phone: "(212) 555-0142", address: "12 Synthetic Way", email: "casey@example.test" });
  });

  test("a change and its email are written in one transaction, once", async () => {
    await database.query("BEGIN");
    await notify(customer, "rolled-back");
    await database.query("ROLLBACK");
    assert.equal((await outbox()).length, 0);
    await notify(customer, "invoice:1");
    await notify(customer, "invoice:1");
    const [queued, extra] = await outbox();
    assert.equal(extra, undefined);
    assert.equal(queued.title, "New invoice");
    assert.ok(!JSON.stringify(queued).includes("Amount due: 999"), "the notice text does not travel");
  });

  test("a failed delivery is retried, recorded without addresses, then delivered once", async () => {
    broken = true;
    assert.equal(await deliver(), "retry");
    const [waiting] = await outbox();
    assert.deepEqual([waiting.status, waiting.attempts, waiting.last_error], ["pending", 1, "ECONNECTION"]);
    broken = false;
    assert.equal(await deliver(), "sent");
    assert.equal(await deliver(), null);
    assert.equal(sent.length, 1);
    assert.deepEqual((await rows("SELECT outcome FROM email_attempts ORDER BY id")).map((row) => row.outcome), ["retry", "sent"]);
  });

  test("a worker that stops after sending does not cause a second message", async () => {
    await notify(customer, "invoice:2");
    await assert.rejects(deliver({ leaseSeconds: 1, afterSend: () => { throw new Error("stopped"); } }), /stopped/);
    assert.equal(await deliver(), null, "held until the lease ends");
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal(await deliver(), "confirmed");
    assert.equal(sent.length, 2);
  });

  test("Resend idempotency recovers a crash before its provider ID is recorded", async () => {
    await notify(customer, "invoice:resend-recovery");
    const [queued] = await rows(
      "SELECT id FROM email_outbox WHERE recipient='casey@synthetic.protaxfiler.test' ORDER BY created_at DESC LIMIT 1",
    );
    const accepted = new Map();
    let providerSends = 0;
    const resend = createTransport({
      PROTAXFILER_ENV: "staging",
      PROTAXFILER_EXTERNAL_EMAIL_APPROVED: "true",
      EMAIL_TRANSPORT: "resend",
      RESEND_API_KEY: `re_${"k".repeat(32)}`,
      EMAIL_FROM: "Protaxfiler <noreply@example.test>",
      STAGING_ALLOWED_EMAILS: "casey@synthetic.protaxfiler.test",
    }, async (_url, options) => {
      const key = options.headers["Idempotency-Key"];
      let id = accepted.get(key);
      if (!id) {
        providerSends += 1;
        id = `em_${providerSends}`;
        accepted.set(key, id);
      }
      return new Response(JSON.stringify({ id }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    await assert.rejects(deliver({
      transport: resend,
      leaseSeconds: 1,
      afterSend: () => { throw new Error("synthetic worker crash after accepted delivery"); },
    }), /crash after accepted delivery/);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal(await deliver({ transport: resend, leaseSeconds: 1 }), "sent");
    assert.equal(providerSends, 1);
    assert.deepEqual(
      (await rows("SELECT outcome FROM email_attempts WHERE outbox_id=$1 ORDER BY id", [queued.id])).map((row) => row.outcome),
      ["uncertain", "sent"],
    );
  });

  test("it gives up after the last attempt and can be found", async () => {
    await notify(customer, "invoice:3");
    broken = true;
    const outcomes = [];
    for (let attempt = 0; attempt < maximumAttempts; attempt += 1) outcomes.push(await deliver());
    broken = false;
    assert.equal(outcomes.at(-1), "failed");
    assert.equal(await deliver(), null);
    // An operator can put it back in the queue once the cause is fixed.
    const env = { ...process.env, PROTAXFILER_ENV: "staging", DATABASE_MIGRATION_URL: target.env.DATABASE_TEST_MIGRATION_URL, WORKER_DATABASE_URL: target.appUrl };
    assert.match(execFileSync(process.execPath, ["scripts/worker.mjs", "requeue"], { env, encoding: "utf8" }), /"requeued":1/);
    assert.equal(await deliver(), "sent");
  });

  test("authentication links are cleared once delivered or expired", async () => {
    const capture = () => database.query("INSERT INTO email_capture(id,recipient,subject,body) VALUES($1,'casey@synthetic.protaxfiler.test','Reset your Protaxfiler demo password','http://localhost:3200/reset-password?token=abc')", [randomUUID()]);
    await capture();
    assert.equal(await deliver(), "sent");
    assert.match(sent.at(-1).text, /reset-password\?token=abc/);
    assert.equal((await rows("SELECT count(*)::int AS n FROM email_capture"))[0].n, 0);
    assert.equal((await outbox()).at(-1).link, null);
    await capture();
    await database.query("UPDATE email_outbox SET expires_at=clock_timestamp()-interval '1 second' WHERE status='pending'");
    const before = sent.length;
    assert.equal(await deliver(), null);
    assert.equal(sent.length, before);
    assert.deepEqual([(await outbox()).at(-1).status, (await outbox()).at(-1).link], ["expired", null]);
    assert.equal(sent.at(-1).messageId, messageId((await outbox()).at(-2).id));
  });

  test("the application role cannot read the queue or claim from it", async () => {
    const app = new pg.Client({ connectionString: target.appUrl });
    await app.connect();
    await assert.rejects(app.query("SELECT * FROM email_outbox"), { code: "42501" });
    await assert.rejects(app.query("SELECT * FROM app_claim_email(1)"), { code: "42501" });
    await assert.rejects(app.query("UPDATE deployment_policy SET synthetic_only=false"), { code: "42501" });
    assert.equal((await app.query("SELECT app_email_delivery_status() AS status")).rows[0].status, null);
    await app.end();
  });
});
