import pg from "pg";
import { localHosts, localWorkflowsEnabled } from "../lib/deployment.mjs";

/** Administrator connection for development-only tooling; refuses anything but a local database. */
export async function connectLocalAdmin() {
  if (!localWorkflowsEnabled() || process.env.ENABLE_LOCAL_WORKFLOWS !== "true") {
    throw new Error("This command only runs with ENABLE_LOCAL_WORKFLOWS=true outside production.");
  }
  const connectionString = process.argv.includes("--test")
    ? process.env.DATABASE_TEST_MIGRATION_URL
    : process.env.DATABASE_MIGRATION_URL;
  if (!connectionString) throw new Error("The local PostgreSQL migration URL is required.");
  if (!localHosts().includes(new URL(connectionString).hostname)) {
    throw new Error("Refusing to run against a database that is not on this machine.");
  }
  const client = new pg.Client({ connectionString, application_name: "protaxfiler-local-tooling" });
  await client.connect();
  return client;
}

export function argument(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}
