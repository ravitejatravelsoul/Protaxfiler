import fs from "node:fs";
import path from "node:path";
import { RecoveryError } from "../recovery/errors.mjs";

const inside = (parent, child) => {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

/** The schedule file shared by the scheduler and the monitor. */
export function readSchedule(file) {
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
  if (result.secondaryS3) {
    if (typeof result.secondaryS3 !== "object" || Array.isArray(result.secondaryS3)
      || typeof result.secondaryS3.bucket !== "string" || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(result.secondaryS3.bucket)) {
      problems.push("secondaryS3.bucket must be a valid bucket name");
    }
    if (result.secondaryS3.prefix !== undefined
      && (typeof result.secondaryS3.prefix !== "string" || result.secondaryS3.prefix.split("/").some((part) => part === "." || part === ".." || part.includes("\\")))) {
      problems.push("secondaryS3.prefix must be a safe object-key prefix");
    }
    if (result.secondaryDirectory) problems.push("configure either secondaryDirectory or secondaryS3, not both");
  }
  if (problems.length) throw new RecoveryError(`The schedule is invalid: ${problems.join("; ")}.`);
  return result;
}
