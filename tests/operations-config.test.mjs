import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readSchedule } from "../scripts/operations/config.mjs";

const temporaryDirectory = () => fs.mkdtempSync(path.join(os.tmpdir(), "ptf-schedule-"));

test("OCI staging schedule matches its isolated R2 bucket template", () => {
  const storageFile = new URL("../infra/oci/storage.env.example", import.meta.url);
  const scheduleFile = new URL("../infra/oci/schedule.json", import.meta.url);
  const storage = Object.fromEntries(fs.readFileSync(storageFile, "utf8").split(/\r?\n/)
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const separator = line.indexOf("=");
      return [line.slice(0, separator), line.slice(separator + 1)];
    }));
  const schedule = readSchedule(scheduleFile, storage);
  assert.equal(schedule.secondaryS3.bucket, "protaxfiler-staging-backups");
  assert.equal(storage.S3_DOCUMENT_BUCKET, "protaxfiler-staging-documents");
  assert.equal(storage.S3_QUARANTINE_BUCKET, "protaxfiler-staging-quarantine");
  assert.equal(storage.S3_RESTORE_DOCUMENT_BUCKET, "protaxfiler-staging-restore-documents");
  assert.equal(storage.S3_RESTORE_QUARANTINE_BUCKET, "protaxfiler-staging-restore-quarantine");
});

test("remote backup schedule validation isolates configured buckets and destinations", () => {
  const directory = temporaryDirectory();
  const file = path.join(directory, "schedule.json");
  const base = {
    intervalMinutes: 10,
    outputDirectory: path.join(directory, "backups"),
    stateDirectory: path.join(directory, "state"),
    keyring: path.join(directory, "keyring.json"),
  };
  try {
    fs.writeFileSync(file, JSON.stringify({
      ...base,
      secondaryS3: { bucket: "r2-bucket", prefix: "staging" },
    }));
    assert.throws(() => readSchedule(file, {
      BACKUP_S3_BUCKET: "different-bucket", BACKUP_S3_PREFIX: "staging",
    }), /must match secondaryS3.bucket/);

    fs.writeFileSync(file, JSON.stringify({
      ...base,
      secondaryS3: { bucket: "r2-bucket", prefix: "staging" },
      additionalS3: { bucket: "b2-bucket", prefix: "staging" },
    }));
    const environment = {
      BACKUP_S3_BUCKET: "r2-bucket",
      BACKUP_S3_PREFIX: "staging",
      BACKUP_B2_BUCKET: "b2-bucket",
      BACKUP_B2_PREFIX: "staging",
      BACKUP_B2_ENDPOINT: "https://s3.region.example.invalid",
      BACKUP_B2_REGION: "region",
      BACKUP_B2_ACCESS_KEY_ID: "synthetic-b2-key",
      BACKUP_B2_SECRET_ACCESS_KEY: "synthetic-b2-secret",
    };
    assert.equal(readSchedule(file, environment).additionalS3.bucket, "b2-bucket");
    assert.throws(() => readSchedule(file, { ...environment, BACKUP_B2_BUCKET: "another-bucket" }), /must match additionalS3.bucket/);
    assert.throws(() => readSchedule(file, { ...environment, S3_DOCUMENT_BUCKET: "b2-bucket" }), /separate from document/);
    assert.throws(() => readSchedule(file, { ...environment, BACKUP_B2_SECRET_ACCESS_KEY: undefined }), /BACKUP_B2_SECRET_ACCESS_KEY is required/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
