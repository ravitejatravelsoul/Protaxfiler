// Storage selection shared by the maintenance commands. --test always means the test buckets.
import os from "node:os";
import path from "node:path";
import { createDocumentStore, storageConfig, testStorageEnvironment } from "../lib/object-store.mjs";

export function maintenanceStorage() {
  const root = path.resolve(process.env.PROTAXFILER_DATA_DIR ?? path.join(os.homedir(), ".protaxfiler"), "private-documents-postgres");
  const env = process.argv.includes("--test") && storageConfig(process.env).kind === "s3"
    ? { ...process.env, ...testStorageEnvironment(process.env) }
    : process.env;
  return { root, store: createDocumentStore(env, root) };
}
