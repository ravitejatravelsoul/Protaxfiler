import { randomBytes } from "node:crypto";
import { access, writeFile } from "node:fs/promises";

for (const file of ["infra/postgres/.env", ".env.local"]) {
  try {
    await access(file);
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") continue;
    throw error;
  }
  throw new Error(`${file} already exists; refusing to overwrite local database credentials.`);
}

const adminPassword = randomBytes(32).toString("hex");
const appPassword = randomBytes(32).toString("hex");
await writeFile("infra/postgres/.env", [
  `POSTGRES_ADMIN_PASSWORD=${adminPassword}`,
  `POSTGRES_APP_PASSWORD=${appPassword}`,
  "",
].join("\n"), { mode: 0o600, flag: "wx" });

const host = "127.0.0.1:54329";
await writeFile(".env.local", [
  `DATABASE_URL=postgresql://protaxfiler_app:${appPassword}@${host}/protaxfiler`,
  `DATABASE_MIGRATION_URL=postgresql://postgres:${adminPassword}@${host}/protaxfiler`,
  `DATABASE_TEST_URL=postgresql://protaxfiler_app:${appPassword}@${host}/protaxfiler_test`,
  `DATABASE_TEST_MIGRATION_URL=postgresql://postgres:${adminPassword}@${host}/protaxfiler_test`,
  "ENABLE_LOCAL_WORKFLOWS=true",
  "ENABLE_DEMO_SEED=false",
  "",
].join("\n"), { mode: 0o600, flag: "wx" });
console.log("Created ignored local PostgreSQL credentials in infra/postgres/.env and .env.local.");
