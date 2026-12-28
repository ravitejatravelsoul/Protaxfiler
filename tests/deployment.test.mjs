import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { deploymentEnvironment, localHosts, localWorkflowsEnabled, stagingProblems } from "../lib/deployment.mjs";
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
  };
  assert.deepEqual(stagingProblems("app", app), []);
  const bad = stagingProblems("app", {
    ...app, SESSION_SECRET: "ci-only-secret-value-with-at-least-32-characters", DATABASE_URL: "postgresql://postgres:password@postgres/protaxfiler",
    DATABASE_MIGRATION_URL: "postgresql://postgres:hunter2@postgres/x", ENABLE_DEMO_SEED: "true", APP_BASE_URL: "http://staging.example.com",
  });
  for (const name of ["SESSION_SECRET", "DATABASE_URL", "DATABASE_MIGRATION_URL", "ENABLE_DEMO_SEED", "APP_BASE_URL"]) assert.ok(bad.some((item) => item.includes(name)), name);
  assert.doesNotMatch(bad.join(" "), /hunter2|ci-only-secret/);
  assert.ok(stagingProblems("worker", { ...app, EMAIL_TRANSPORT: "smtp" }).length >= 3);
});

test("only a capture service can receive email", () => {
  assert.throws(() => createTransport({ EMAIL_TRANSPORT: "smtp" }), /external delivery is not enabled/);
  assert.throws(() => createTransport({ SMTP_HOST: "smtp.example.com" }), /capture service/);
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
