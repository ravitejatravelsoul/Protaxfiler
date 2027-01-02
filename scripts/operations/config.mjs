import fs from "node:fs";
import path from "node:path";
import { RecoveryError } from "../recovery/errors.mjs";

const inside = (parent, child) => {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

/** The schedule file shared by the scheduler and the monitor. */
export function readSchedule(file, env = process.env) {
  if (!file) throw new RecoveryError("--config <schedule file> is required.");
  let config;
  try {
    config = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new RecoveryError("The schedule file cannot be read.");
  }
  const problems = [];
  const number = (name, minimum, fallback) => {
    const value = config[name] ?? fallback;
    if (typeof value !== "number" || !Number.isFinite(value) || value < minimum) problems.push(`${name} must be a number of at least ${minimum}`);
    return value;
  };
  const result = {
    intervalMinutes: number("intervalMinutes", 0.001),
    graceMinutes: number("graceMinutes", 0, 0),
    retries: number("retries", 0, 0),
    retryDelaySeconds: number("retryDelaySeconds", 0, 0),
    outputDirectory: config.outputDirectory,
    secondaryDirectory: config.secondaryDirectory || null,
    secondaryS3: config.secondaryS3 || null,
    additionalS3: config.additionalS3 || null,
    maxBackupBytes: config.maxBackupBytes === undefined || config.maxBackupBytes === null ? null : number("maxBackupBytes", 1),
    maxRemoteBackupBytes: config.maxRemoteBackupBytes === undefined || config.maxRemoteBackupBytes === null ? null : number("maxRemoteBackupBytes", 1),
    minFreeBytes: number("minFreeBytes", 0, 1_073_741_824),
    warnPercent: number("warnPercent", 1, 80),
    // Absent means reconciliation is run by hand.
    reconcileIntervalMinutes: config.reconcileIntervalMinutes === undefined || config.reconcileIntervalMinutes === null ? null : number("reconcileIntervalMinutes", 0.001),
    stateDirectory: config.stateDirectory,
    keyring: config.keyring,
  };
  for (const name of ["outputDirectory", "stateDirectory", "keyring"]) {
    if (typeof result[name] !== "string" || !result[name]) problems.push(`${name} is required`);
    else if (inside(process.cwd(), result[name])) problems.push(`${name} must be outside the project`);
  }
  if (result.secondaryDirectory) {
    if (inside(process.cwd(), result.secondaryDirectory)) problems.push("secondaryDirectory must be outside the project");
    if (result.outputDirectory && (inside(result.outputDirectory, result.secondaryDirectory) || inside(result.secondaryDirectory, result.outputDirectory))) {
      problems.push("secondaryDirectory must be separate from outputDirectory");
    }
  }
  const bucketNames = [
    env.S3_QUARANTINE_BUCKET, env.S3_DOCUMENT_BUCKET, env.S3_TEST_QUARANTINE_BUCKET,
    env.S3_TEST_DOCUMENT_BUCKET, env.S3_RESTORE_QUARANTINE_BUCKET, env.S3_RESTORE_DOCUMENT_BUCKET,
  ].filter(Boolean);
  const validateS3Destination = (name) => {
    const destination = result[name];
    if (!destination) return;
    if (typeof destination !== "object" || Array.isArray(destination)
      || typeof destination.bucket !== "string" || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(destination.bucket)) {
      problems.push(`${name}.bucket must be a valid bucket name`);
      return;
    }
    if (destination.prefix !== undefined
      && (typeof destination.prefix !== "string" || destination.prefix.split("/").some((part) => part === "." || part === ".." || part.includes("\\")))) {
      problems.push(`${name}.prefix must be a safe object-key prefix`);
    }
    if (bucketNames.includes(destination.bucket)) {
      problems.push(`${name}.bucket must be separate from document, restore and test buckets`);
    }
    if (name === "secondaryS3" && env.BACKUP_B2_BUCKET === destination.bucket) {
      problems.push("secondaryS3.bucket must be separate from the additional backup bucket");
    }
    if (name === "additionalS3" && env.BACKUP_S3_BUCKET === destination.bucket) {
      problems.push("additionalS3.bucket must be separate from the primary backup bucket");
    }
  };
  validateS3Destination("secondaryS3");
  validateS3Destination("additionalS3");
  if (result.secondaryS3 && result.secondaryDirectory) {
    problems.push("configure either secondaryDirectory or secondaryS3, not both");
  }
  if (result.secondaryS3 && result.additionalS3
    && result.secondaryS3.bucket === result.additionalS3.bucket) {
    problems.push("secondaryS3 and additionalS3 must use different buckets");
  }
  if (result.secondaryS3 && (!env.BACKUP_S3_BUCKET || result.secondaryS3.bucket !== env.BACKUP_S3_BUCKET)) {
    problems.push("BACKUP_S3_BUCKET must match secondaryS3.bucket");
  }
  if (result.secondaryS3 && (env.BACKUP_S3_PREFIX === undefined
    || env.BACKUP_S3_PREFIX !== (result.secondaryS3.prefix ?? ""))) {
    problems.push("BACKUP_S3_PREFIX must match secondaryS3.prefix");
  }
  if (result.additionalS3) {
    if (!env.BACKUP_B2_BUCKET || env.BACKUP_B2_BUCKET !== result.additionalS3.bucket) {
      problems.push("BACKUP_B2_BUCKET must match additionalS3.bucket");
    }
    if (env.BACKUP_B2_PREFIX === undefined || env.BACKUP_B2_PREFIX !== (result.additionalS3.prefix ?? "")) {
      problems.push("BACKUP_B2_PREFIX must match additionalS3.prefix");
    }
    for (const name of ["BACKUP_B2_ENDPOINT", "BACKUP_B2_REGION", "BACKUP_B2_ACCESS_KEY_ID", "BACKUP_B2_SECRET_ACCESS_KEY"]) {
      if (!env[name]) problems.push(`${name} is required when additionalS3 is configured`);
    }
  }
  if (problems.length) throw new RecoveryError(`The schedule is invalid: ${problems.join("; ")}.`);
  return result;
}
