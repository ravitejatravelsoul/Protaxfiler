// A throwaway, empty PostgreSQL database for import acceptance tests. Only databases
// created here (name prefix protaxfiler_import_test_) are ever dropped.
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";

const withDatabase = (url, name) => { const result = new URL(url); result.pathname = `/${name}`; return result.toString(); };

export async function createImportTarget() {
  const adminBase = process.env.DATABASE_TEST_MIGRATION_URL;
  const appBase = process.env.DATABASE_TEST_URL;
  if (!adminBase || !appBase) throw new Error("The PostgreSQL test URLs are required.");
  const run = randomBytes(4).toString("hex");
  const name = `protaxfiler_import_test_${run}`;
  const maintenance = new pg.Client({ connectionString: withDatabase(adminBase, "postgres") });
  await maintenance.connect();
  await maintenance.query(`CREATE DATABASE ${name}`);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ptf-import-test-"));
  const dataDirectory = path.join(directory, "target-data");
  const env = {
    ...process.env, ENABLE_LOCAL_WORKFLOWS: "true", PROTAXFILER_DATA_DIR: dataDirectory,
    DATABASE_TEST_MIGRATION_URL: withDatabase(adminBase, name), DATABASE_TEST_URL: withDatabase(appBase, name),
  };
  const node = (args) => execFileSync(process.execPath, args, { env, encoding: "utf8" });
  node(["scripts/migrate-postgres.mjs", "--test"]);
  const operatorEmail = `operator-${run}@synthetic.protaxfiler.test`;
  const operatorPassword = /password: (\S+)/.exec(
    node(["scripts/provision-local-staff.mjs", "--email", operatorEmail, "--role", "super_administrator", "--test"]))[1];
  const database = new pg.Client({ connectionString: env.DATABASE_TEST_MIGRATION_URL });
  await database.connect();

  return {
    run, name, env, directory, dataDirectory, database, operatorEmail, operatorPassword,
    appUrl: env.DATABASE_TEST_URL,
    /** Runs the import command; returns its status, parsed report and error output. */
    importData(dataset, fixture, extra = []) {
      const report = path.join(directory, `${dataset}-${randomBytes(3).toString("hex")}.json`);
      const result = spawnSync(process.execPath, ["scripts/import-sqlite.mjs", "--source", fixture.file, "--documents", fixture.documentsDirectory,
        "--dataset", dataset, "--operator", operatorEmail, "--synthetic", "--test", "--report", report, ...extra], { env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
      return { status: result.status, stderr: result.stderr, report: fs.existsSync(report) ? JSON.parse(fs.readFileSync(report, "utf8")) : null };
    },
    async drop() {
      await database.end();
      await maintenance.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await maintenance.end();
      fs.rmSync(directory, { recursive: true, force: true });
    },
  };
}
