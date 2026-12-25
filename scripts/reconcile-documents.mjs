// Finds stored PostgreSQL-mode files that no database row references, for example after a
// crash between storing a file and recording it. Lists them by default; --delete removes them.
// Usage: node --env-file=.env.local scripts/reconcile-documents.mjs [--test] [--delete]
import { readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";

const connectionString = process.argv.includes("--test")
  ? process.env.DATABASE_TEST_MIGRATION_URL
  : process.env.DATABASE_MIGRATION_URL;
if (!connectionString) throw new Error("A PostgreSQL migration URL is required.");

const root = path.join(process.env.PROTAXFILER_DATA_DIR ?? path.join(os.homedir(), ".protaxfiler"), "private-documents-postgres");
// Recent files may belong to an upload that is still in progress.
const minimumAgeMs = 15 * 60 * 1000;

async function list(directory) {
  try {
    return await readdir(directory);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

const client = new pg.Client({ connectionString });
await client.connect();
try {
  const recorded = new Set((await client.query("SELECT object_name FROM documents")).rows.map((row) => row.object_name));
  const orphans = [];
  for (const folder of ["quarantine", "objects"]) {
    for (const name of await list(path.join(root, folder))) {
      if (folder === "objects" && recorded.has(name)) continue;
      const file = path.join(root, folder, name);
      if (Date.now() - (await stat(file)).mtimeMs >= minimumAgeMs) orphans.push(file);
    }
  }
  const missing = [];
  const present = new Set(await list(path.join(root, "objects")));
  for (const name of recorded) if (!present.has(name)) missing.push(name);
  console.log(`Recorded documents: ${recorded.size}. Unreferenced files: ${orphans.length}. Records missing a file: ${missing.length}.`);
  for (const file of orphans) {
    if (process.argv.includes("--delete")) await rm(file, { force: true });
    console.log(`${process.argv.includes("--delete") ? "Removed" : "Unreferenced"}: ${file}`);
  }
  for (const name of missing) console.log(`Missing file for record: ${name}`);
} finally {
  await client.end();
}
