import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { deploymentEnvironment, localHosts, localWorkflowsEnabled, productionProblems, publicPreviewEnabled, stagingProblems } from "../lib/deployment.mjs";
import { databaseRoles, postgresClientConfig, rewriteMigrationRoles } from "../lib/postgres-config.mjs";
import { stagingEmailAllowed } from "../lib/staging-access.mjs";
import { externalHealthAuthorized, externalHealthEnabled } from "../lib/external-health.mjs";
import { maximumAttempts, retryDelay } from "../lib/email/delivery.mjs";
import { renderEmail } from "../lib/email/templates.mjs";
import { createTransport } from "../lib/email/transport.mjs";
import { capacity } from "../scripts/operations/capacity.mjs";

test("production stays closed, and only a named staging deployment opens workflows in a production build", () => {
  assert.equal(localWorkflowsEnabled({ NODE_ENV: "production" }), false);
  assert.equal(localWorkflowsEnabled({ NODE_ENV: "production", ENABLE_LOCAL_WORKFLOWS: "true" }), false);
  assert.equal(localWorkflowsEnabled({ NODE_ENV: "production", PROTAXFILER_ENV: "production", ENABLE_LOCAL_WORKFLOWS: "true" }), false);
  // A misspelt environment is treated as production.
  assert.equal(deploymentEnvironment({ NODE_ENV: "development", PROTAXFILER_ENV: "stagin" }), "production");
  assert.equal(publicPreviewEnabled({ NODE_ENV: "production" }), false);
  assert.equal(publicPreviewEnabled({ PROTAXFILER_ENV: "staging" }), true);
  assert.equal(publicPreviewEnabled({ PROTAXFILER_ENV: "invalid" }), false);
  assert.equal(localWorkflowsEnabled({ NODE_ENV: "production", PROTAXFILER_ENV: "staging" }), true);
  assert.equal(localWorkflowsEnabled({ NODE_ENV: "development" }), true);
  assert.deepEqual(localHosts({ PROTAXFILER_STACK_HOSTS: "postgres" }).includes("postgres"), false);
  assert.equal(localHosts({ PROTAXFILER_ENV: "staging", PROTAXFILER_STACK_HOSTS: "postgres" }).includes("postgres"), true);
});

test("staging refuses weak, missing and misplaced settings without printing values", () => {
  const value = "Zq3vT9xLm2Rk8WnB5pYd7HcJ4sFg6AeU1oNiXrPt0Kb";
  const app = {
    PROTAXFILER_ENV: "staging", ENABLE_DEMO_SEED: "false", APP_BASE_URL: "http://localhost:3200", SESSION_SECRET: value,
    MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64url"), DATABASE_URL: `postgresql://protaxfiler_app:${value}@postgres:5432/protaxfiler`,
    DOCUMENT_STORAGE: "s3", S3_SECRET_ACCESS_KEY: value, PROTAXFILER_CLAMD_ADDRESS: "scanner:3310",
    STAGING_ALLOWED_EMAILS: "owner@stage.invalid",
  };
  assert.deepEqual(stagingProblems("app", app), []);
  const bad = stagingProblems("app", {
    ...app, SESSION_SECRET: "ci-only-secret-value-with-at-least-32-characters", DATABASE_URL: "postgresql://postgres:password@postgres/protaxfiler",
    DATABASE_MIGRATION_URL: "postgresql://postgres:hunter2@postgres/x", ENABLE_DEMO_SEED: "true", APP_BASE_URL: "http://staging.example.com",
  });
  for (const name of ["SESSION_SECRET", "DATABASE_URL", "DATABASE_MIGRATION_URL", "ENABLE_DEMO_SEED", "APP_BASE_URL"]) assert.ok(bad.some((item) => item.includes(name)), name);
  assert.doesNotMatch(bad.join(" "), /hunter2|ci-only-secret/);
  assert.ok(stagingProblems("worker", { ...app, EMAIL_TRANSPORT: "smtp" }).some((problem) => problem.includes("EMAIL_TRANSPORT")));
});

test("managed PostgreSQL requires an explicitly allowed host and verified CA TLS", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ptf-postgres-ca-"));
  const ca = path.join(directory, "root.crt");
  fs.writeFileSync(ca, "synthetic test CA");
  const env = {
    PROTAXFILER_DATABASE_MODE: "managed",
    PROTAXFILER_DATABASE_HOSTS: "db.staging.invalid",
    PGSSLROOTCERT: ca,
  };
  const configured = postgresClientConfig("postgresql://role:password@db.staging.invalid/app?sslmode=verify-full", "test", env);
  assert.equal(configured.ssl.rejectUnauthorized, true);
  assert.equal(configured.ssl.ca, "synthetic test CA");
  assert.throws(() => postgresClientConfig("postgresql://role:password@other.invalid/app?sslmode=verify-full", "test", env), /explicitly listed/);
  assert.throws(() => postgresClientConfig("postgresql://role:password@db.staging.invalid/app", "test", { ...env, PGSSLROOTCERT: undefined }), /verified TLS/);
  assert.throws(() => postgresClientConfig("postgresql://role:password@db.staging.invalid/app?sslmode=require", "test", env), /unverified TLS/);
  fs.rmSync(directory, { recursive: true, force: true });
});

test("managed database roles can be configured without changing migration SQL semantics", () => {
  const roles = databaseRoles({
    DATABASE_MIGRATION_ROLE: "app_migrator",
    DATABASE_APP_ROLE: "web_app",
    DATABASE_WORKER_ROLE: "mail_worker",
    DATABASE_OPERATIONS_ROLE: "ops_reader",
    DATABASE_BACKUP_ROLE: "snapshot_reader",
  });
  assert.deepEqual(roles, {
    migration: "app_migrator", app: "web_app", worker: "mail_worker", operations: "ops_reader", backup: "snapshot_reader",
  });
  assert.equal(rewriteMigrationRoles("ALTER FUNCTION x() OWNER TO postgres; GRANT SELECT TO protaxfiler_backup;", {
    DATABASE_MIGRATION_ROLE: "app_migrator", DATABASE_BACKUP_ROLE: "snapshot_reader",
  }), "ALTER FUNCTION x() OWNER TO app_migrator; GRANT SELECT TO snapshot_reader;");
  assert.throws(() => databaseRoles({ DATABASE_APP_ROLE: "role;drop" }), /simple PostgreSQL role name/);
});

test("managed staging access fails closed to the explicitly configured users", () => {
  const env = {
    PROTAXFILER_ENV: "staging",
    PROTAXFILER_DATABASE_MODE: "managed",
    STAGING_ALLOWED_EMAILS: "owner@stage.invalid,tester@stage.invalid",
  };
  assert.equal(stagingEmailAllowed("OWNER@stage.invalid", env), true);
  assert.equal(stagingEmailAllowed("unknown@stage.invalid", env), false);
  assert.equal(stagingEmailAllowed("owner@stage.invalid", { ...env, STAGING_ALLOWED_EMAILS: "" }), false);
  const local = { ...env, PROTAXFILER_DATABASE_MODE: "local" };
  assert.equal(stagingEmailAllowed("owner@stage.invalid", local), true);
  assert.equal(stagingEmailAllowed("unknown@stage.invalid", local), false);
  assert.ok(stagingProblems("app", { ...env, STAGING_ALLOWED_EMAILS: "" }).some((item) => item.includes("STAGING_ALLOWED_EMAILS")));
  assert.equal(stagingEmailAllowed("anyone@stage.invalid", { PROTAXFILER_ENV: "production", PROTAXFILER_DATABASE_MODE: "managed" }), true);
});

test("managed staging requires a secret-authenticated external health probe", () => {
  const problems = stagingProblems("app", {
    PROTAXFILER_ENV: "staging", PROTAXFILER_DATABASE_MODE: "managed",
    PROTAXFILER_DATABASE_HOSTS: "db.staging.invalid", PGSSLROOTCERT: "unused-ca-path",
    DATABASE_URL: "postgresql://web_app:Zq3vT9xLm2Rk8WnB5pYd7HcJ4sFg6AeU1oNiXrPt0Kb@db.staging.invalid/app?sslmode=verify-full",
    DATABASE_APP_ROLE: "web_app", STAGING_ALLOWED_EMAILS: "owner@stage.invalid",
    SESSION_SECRET: "Zq3vT9xLm2Rk8WnB5pYd7HcJ4sFg6AeU1oNiXrPt0Kb",
    MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64url"), APP_BASE_URL: "https://stage.invalid",
    DOCUMENT_STORAGE: "s3", S3_SECRET_ACCESS_KEY: "Zq3vT9xLm2Rk8WnB5pYd7HcJ4sFg6AeU1oNiXrPt0Kb",
    PROTAXFILER_CLAMD_ADDRESS: "scanner:3310",
  });
  assert.ok(problems.some((problem) => problem.includes("PROTAXFILER_EXTERNAL_HEALTH_ENABLED")));
  assert.ok(problems.some((problem) => problem.includes("PROTAXFILER_EXTERNAL_HEALTH_TOKEN")));
});

test("production configuration requires a release approval and leaves the email worker blocked", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ptf-production-ca-"));
  const ca = path.join(directory, "root.crt");
  fs.writeFileSync(ca, "synthetic test CA");
  const secret = "Zq3vT9xLm2Rk8WnB5pYd7HcJ4sFg6AeU1oNiXrPt0Kb";
  const app = {
    PROTAXFILER_ENV: "production", PROTAXFILER_DATABASE_MODE: "managed",
    PROTAXFILER_DATABASE_HOSTS: "db.production.invalid", PGSSLROOTCERT: ca,
    DATABASE_APP_ROLE: "web_app", DATABASE_URL: `postgresql://web_app:${secret}@db.production.invalid/app?sslmode=verify-full`,
    ENABLE_DEMO_SEED: "false", ENABLE_LOCAL_WORKFLOWS: "false",
    PROTAXFILER_PRODUCTION_RELEASE_APPROVED: "true",
    PROTAXFILER_DOCUMENT_STORAGE_LIMIT_BYTES: "1073741824",
    SESSION_SECRET: secret, MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64url"),
    DOCUMENT_STORAGE: "s3", S3_SECRET_ACCESS_KEY: secret, PROTAXFILER_CLAMD_ADDRESS: "scanner:3310",
    APP_BASE_URL: "https://app.example.invalid",
  };
  try {
    assert.deepEqual(productionProblems("app", app), []);
    assert.ok(productionProblems("app", { ...app, PROTAXFILER_PRODUCTION_RELEASE_APPROVED: undefined })
      .some((problem) => problem.includes("PROTAXFILER_PRODUCTION_RELEASE_APPROVED")));
    assert.ok(productionProblems("worker", {
      ...app, DATABASE_WORKER_ROLE: "mail_worker",
      WORKER_DATABASE_URL: `postgresql://mail_worker:${secret}@db.production.invalid/app?sslmode=verify-full`,
    }).some((problem) => problem.includes("email worker remains disabled")));
    assert.ok(productionProblems("app", { ...app, PROTAXFILER_FAULT_DIR: "/faults" })
      .some((problem) => problem.includes("PROTAXFILER_FAULT_DIR")));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("external health checks require an explicit staging token and reveal no values", () => {
  const env = {
    PROTAXFILER_ENV: "staging",
    PROTAXFILER_EXTERNAL_HEALTH_ENABLED: "true",
    PROTAXFILER_EXTERNAL_HEALTH_TOKEN: "SyntheticExternalHealthCredential-0123456789",
  };
  assert.equal(externalHealthEnabled(env), true);
  assert.equal(externalHealthAuthorized(`Bearer ${env.PROTAXFILER_EXTERNAL_HEALTH_TOKEN}`, env), true);
  assert.equal(externalHealthAuthorized("Bearer wrong", env), false);
  assert.equal(externalHealthEnabled({ ...env, PROTAXFILER_ENV: "production" }), false);
});

test("capture is the default and unsupported transports stay disabled", () => {
  assert.throws(() => createTransport({ EMAIL_TRANSPORT: "smtp" }), /external delivery is not enabled/);
  assert.throws(() => createTransport({ SMTP_HOST: "smtp.example.com" }), /capture service/);
});

test("Resend delivery is staging-only, allowlisted, idempotent and capped below the free-plan limit", async () => {
  const env = {
    PROTAXFILER_ENV: "staging",
    PROTAXFILER_EXTERNAL_EMAIL_APPROVED: "true",
    EMAIL_TRANSPORT: "resend",
    RESEND_API_KEY: `re_${"k".repeat(32)}`,
    EMAIL_FROM: "Protaxfiler <noreply@example.test>",
    STAGING_ALLOWED_EMAILS: "owner@stage.invalid",
  };
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    return new Response(JSON.stringify({ id: "em_synthetic-1" }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const transport = createTransport(env, fetchImpl);
  const key = "outbox-1@protaxfiler.mail";
  assert.equal(transport.dailyLimit, 90);
  assert.equal(await transport.send({
    to: "owner@stage.invalid", subject: "Synthetic notice", text: "Sign in", html: "<p>Sign in</p>", messageId: key,
  }), "em_synthetic-1");
  assert.equal(requests[0].url, "https://api.resend.com/emails");
  assert.equal(requests[0].options.headers["Idempotency-Key"], key);
  assert.equal(requests[0].options.headers.Authorization, `Bearer ${env.RESEND_API_KEY}`);
  assert.equal(await transport.wasAccepted(key, "em_synthetic-1"), true);
  assert.equal(requests[1].url, "https://api.resend.com/emails/em_synthetic-1");
  await assert.rejects(transport.send({
    to: "unauthorized@stage.invalid", subject: "Synthetic notice", text: "Sign in", html: "<p>Sign in</p>", messageId: key,
  }), { code: "RESEND_RECIPIENT_NOT_ALLOWED" });
  assert.throws(() => createTransport({ ...env, PROTAXFILER_EXTERNAL_EMAIL_APPROVED: "false" }), /must be true/);
  assert.throws(() => createTransport({ ...env, RESEND_DAILY_LIMIT: "101" }), /from 1 to 100/);
  assert.throws(() => createTransport({ ...env, PROTAXFILER_ENV: "production" }), /only in explicitly configured staging/);
});

test("emails link only to this deployment and escape what they show", () => {
  const mail = renderEmail({ template: "notification.messages", title: "<b>New\r\nBcc: x</b>", link: "https://attacker.example/steal?token=1" }, "http://localhost:3200");
  assert.ok(mail.text.includes("http://localhost:3200/steal?token=1"));
  assert.ok(!mail.html.includes("attacker.example") && !mail.html.includes("<b>New"));
  assert.doesNotMatch(mail.subject, /[\r\n]/);
  assert.match(mail.html, /@media \(max-width:600px\)/);
  assert.match(renderEmail({ template: "password-reset", title: "Reset", link: "/reset-password?token=a" }, "http://localhost:3200").text, /expires in 20 minutes/);
  assert.throws(() => renderEmail({ template: "other", title: "x", link: "/" }, "http://localhost:3200"));
});

test("retries back off and end", () => {
  assert.deepEqual([1, 2, 3, 20].map((attempt) => retryDelay(attempt, 30)), [30, 60, 120, 3600]);
  assert.equal(maximumAttempts, 8);
});

test("a backup is blocked before it would exceed the limit or the reserve", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ptf-capacity-"));
  fs.writeFileSync(path.join(directory, "a"), Buffer.alloc(900));
  const limits = { maxBackupBytes: 1000, minFreeBytes: 0, warnPercent: 80 };
  assert.deepEqual(capacity(directory, limits).warnings, ["backup storage is near its limit"]);
  assert.deepEqual(capacity(directory, limits, 200).blocked, ["the backup storage limit is reached"]);
  assert.deepEqual(capacity(directory, { ...limits, maxBackupBytes: null, minFreeBytes: Number.MAX_SAFE_INTEGER }).blocked, ["free disk space is below the reserve"]);
  fs.rmSync(directory, { recursive: true, force: true });
});
