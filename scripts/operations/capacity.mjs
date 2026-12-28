// Room for backups: what is used, what is free and whether another backup may start.
import fs from "node:fs";
import path from "node:path";

export function directoryBytes(directory) {
  let total = 0;
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) total += directoryBytes(file);
    else if (entry.isFile()) total += fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  }
  return total;
}

function freeBytes(directory) {
  let existing = path.resolve(directory);
  while (!fs.existsSync(existing)) existing = path.dirname(existing);
  const stats = fs.statfsSync(existing);
  return Number(stats.bavail) * Number(stats.bsize);
}

/**
 * @param {string} directory
 * @param {{ maxBackupBytes: number | null, minFreeBytes: number, warnPercent: number }} limits
 * @param {number} expectedBytes What the next backup is likely to need.
 */
export function capacity(directory, limits, expectedBytes = 0) {
  const usedBytes = directoryBytes(directory);
  const free = freeBytes(directory);
  const blocked = [];
  const warnings = [];
  if (free - expectedBytes < limits.minFreeBytes) blocked.push("free disk space is below the reserve");
  else if (free - expectedBytes < limits.minFreeBytes * 2) warnings.push("free disk space is close to the reserve");
  if (limits.maxBackupBytes !== null) {
    if (usedBytes + expectedBytes > limits.maxBackupBytes) blocked.push("the backup storage limit is reached");
    else if (usedBytes + expectedBytes > limits.maxBackupBytes * limits.warnPercent / 100) warnings.push("backup storage is near its limit");
  }
  return { usedBytes, freeBytes: free, blocked, warnings };
}
