import fs from "node:fs";

const roleDefaults = {
  migration: "postgres",
  app: "protaxfiler_app",
  worker: "protaxfiler_worker",
  operations: "protaxfiler_ops",
  backup: "protaxfiler_backup",
};

const roleVariables = {
  migration: "DATABASE_MIGRATION_ROLE",
  app: "DATABASE_APP_ROLE",
  worker: "DATABASE_WORKER_ROLE",
  operations: "DATABASE_OPERATIONS_ROLE",
  backup: "DATABASE_BACKUP_ROLE",
};

const roleUrlVariables = {
  migration: "DATABASE_MIGRATION_URL",
  app: "DATABASE_URL",
  worker: "WORKER_DATABASE_URL",
  operations: "DATABASE_OPERATIONS_URL",
  backup: "DATABASE_BACKUP_URL",
};

export function databaseMode(env = process.env) {
  const mode = env.PROTAXFILER_DATABASE_MODE ?? "local";
  if (mode !== "local" && mode !== "managed") throw new Error("PROTAXFILER_DATABASE_MODE must be local or managed.");
  return mode;
}

export function databaseRoles(env = process.env) {
  return Object.fromEntries(Object.entries(roleVariables).map(([key, variable]) => {
    const role = env[variable] ?? roleDefaults[key];
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(role)) throw new Error(`${variable} must be a simple PostgreSQL role name.`);
    return [key, role];
  }));
}

export function databaseUrlForRole(role, env = process.env) {
  const variable = roleUrlVariables[role];
  if (!variable) throw new Error(`Unknown PostgreSQL role: ${role}.`);
  const url = env[variable];
  if (url) return url;
  if (databaseMode(env) === "managed") throw new Error(`${variable} is required in managed database mode.`);
  if (role === "operations" || role === "backup") return env.DATABASE_MIGRATION_URL;
  return undefined;
}

export function assertDatabaseLogin(connectionString, role, env = process.env) {
  const configured = databaseRoles(env)[role];
  if (!configured) throw new Error(`Unknown PostgreSQL role: ${role}.`);
  let actual;
  try {
    actual = decodeURIComponent(new URL(connectionString).username);
  } catch {
    throw new Error(`A valid PostgreSQL connection URL is required for the ${role} role.`);
  }
  if (actual !== configured) throw new Error(`The ${role} database URL must use the configured ${role} role.`);
}

/** Returns node-postgres connection settings with certificate verification enabled. */
export function postgresClientConfig(connectionString, applicationName, env = process.env) {
  const url = new URL(connectionString);
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") throw new Error("PostgreSQL connection URLs must use postgres or postgresql.");
  const mode = databaseMode(env);
  const sslMode = url.searchParams.get("sslmode") ?? env.PGSSLMODE;
  const caFile = url.searchParams.get("sslrootcert") ?? env.PGSSLROOTCERT;
  let ssl;
  if (sslMode && sslMode !== "disable") {
    if (!["verify-ca", "verify-full"].includes(sslMode)) {
      throw new Error("PostgreSQL TLS must use sslmode=verify-ca or sslmode=verify-full; unverified TLS is not supported.");
    }
    if (!caFile) throw new Error("PGSSLROOTCERT or sslrootcert must identify the trusted PostgreSQL CA certificate.");
    ssl = { ca: fs.readFileSync(caFile, "utf8"), rejectUnauthorized: true };
    url.searchParams.delete("sslmode");
    url.searchParams.delete("sslrootcert");
  } else if (mode === "managed") {
    throw new Error("Managed PostgreSQL requires verified TLS with sslmode=verify-full and a trusted CA certificate.");
  }
  if (mode === "managed") {
    const allowedHosts = String(env.PROTAXFILER_DATABASE_HOSTS ?? "").split(",").map((host) => host.trim()).filter(Boolean);
    if (!allowedHosts.includes(url.hostname)) throw new Error("The managed PostgreSQL host must be explicitly listed in PROTAXFILER_DATABASE_HOSTS.");
    if (sslMode !== "verify-full") throw new Error("Managed PostgreSQL requires sslmode=verify-full.");
  }
  return {
    connectionString: url.toString(),
    ...(ssl ? { ssl } : {}),
    application_name: applicationName,
  };
}

export function rewriteMigrationRoles(sql, env = process.env) {
  const roles = databaseRoles(env);
  const replacements = Object.fromEntries(Object.entries(roleDefaults).map(([key, role]) => [role, roles[key]]));
  return sql.replace(/\b(postgres|protaxfiler_app|protaxfiler_worker|protaxfiler_ops|protaxfiler_backup)\b/g, (role) => replacements[role]);
}
