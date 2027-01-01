import { databaseRoles, postgresClientConfig } from "./postgres-config.mjs";

// Which deployment this is, and whether its settings are safe to start with.
// Problems name settings only; values never appear.

/** @typedef {Record<string, string | undefined>} Env */

/** @param {Env} [env] */
export function deploymentEnvironment(env = process.env) {
  const named = env.PROTAXFILER_ENV;
  if (named === "development" || named === "test" || named === "staging" || named === "production") return named;
  if (named) return "production"; // An unknown name is treated as the most restricted one.
  return env.NODE_ENV === "production" ? "production" : "development";
}

/** Registration, uploads, recovery and invitations. Production stays closed. @param {Env} [env] */
export function localWorkflowsEnabled(env = process.env) {
  const name = deploymentEnvironment(env);
  if (name === "production") return false;
  if (env.ENABLE_LOCAL_WORKFLOWS === "false") return false;
  return name === "staging" || env.NODE_ENV !== "production";
}

/** Service names inside the staging network that count as this machine. @param {Env} [env] */
export function localHosts(env = process.env) {
  const loopback = ["127.0.0.1", "localhost", "[::1]"];
  if (deploymentEnvironment(env) !== "staging") return loopback;
  return [...loopback, ...String(env.PROTAXFILER_STACK_HOSTS ?? "").split(",").map((item) => item.trim()).filter(Boolean)];
}

const weak = /ci-only|change-?me|replace-?me|placeholder|^password|^secret|^test|^example/i;
/** @param {string | undefined} value @param {number} length */
const strong = (value, length) => typeof value === "string" && value.length >= length && !weak.test(value) && new Set(value).size >= 10;

/** @param {Env} env @param {string} name @param {string} user @param {string[]} problems */
function databaseLogin(env, name, role, envName, problems) {
  try {
    const url = new URL(String(env[name]));
    const user = databaseRoles(env)[role];
    if (decodeURIComponent(url.username) !== user) problems.push(`${name} must use the configured ${role} role`);
    postgresClientConfig(url.toString(), `protaxfiler-staging-${envName}`, env);
    if (!strong(decodeURIComponent(url.password), 24)) problems.push(`${name} needs a generated password of at least 24 characters`);
  } catch {
    problems.push(`${name} is required or its TLS/host configuration is invalid`);
  }
}

// What each service needs, and what it must never be given.
const forbidden = {
  app: ["DATABASE_MIGRATION_URL", "DATABASE_OPERATIONS_URL", "DATABASE_BACKUP_URL", "WORKER_DATABASE_URL", "S3_ADMIN_SECRET_ACCESS_KEY", "SMTP_HOST", "BOOTSTRAP_ADMIN_PASSWORD"],
  worker: ["DATABASE_URL", "DATABASE_MIGRATION_URL", "DATABASE_OPERATIONS_URL", "DATABASE_BACKUP_URL", "SESSION_SECRET", "MFA_ENCRYPTION_KEY", "S3_SECRET_ACCESS_KEY", "S3_ADMIN_SECRET_ACCESS_KEY"],
  operations: ["DATABASE_URL", "DATABASE_MIGRATION_URL", "SESSION_SECRET", "WORKER_DATABASE_URL", "S3_ADMIN_SECRET_ACCESS_KEY", "BOOTSTRAP_ADMIN_PASSWORD"],
};

const productionForbidden = {
  app: ["DATABASE_MIGRATION_URL", "DATABASE_OPERATIONS_URL", "DATABASE_BACKUP_URL", "WORKER_DATABASE_URL", "BOOTSTRAP_ADMIN_EMAIL", "BOOTSTRAP_ADMIN_PASSWORD", "STAGING_ALLOWED_EMAILS", "PROTAXFILER_FAULT_DIR", "SMTP_HOST"],
  worker: ["DATABASE_URL", "DATABASE_MIGRATION_URL", "DATABASE_OPERATIONS_URL", "DATABASE_BACKUP_URL", "BOOTSTRAP_ADMIN_EMAIL", "BOOTSTRAP_ADMIN_PASSWORD", "STAGING_ALLOWED_EMAILS", "PROTAXFILER_FAULT_DIR", "S3_ADMIN_SECRET_ACCESS_KEY"],
  operations: ["DATABASE_URL", "DATABASE_MIGRATION_URL", "WORKER_DATABASE_URL", "BOOTSTRAP_ADMIN_EMAIL", "BOOTSTRAP_ADMIN_PASSWORD", "STAGING_ALLOWED_EMAILS", "PROTAXFILER_FAULT_DIR", "S3_ADMIN_SECRET_ACCESS_KEY"],
};

/**
 * Staging refuses to start with a missing, default or misplaced setting.
 * @param {"app" | "worker" | "operations"} service @param {Env} [env] @returns {string[]}
 */
export function stagingProblems(service, env = process.env) {
  /** @type {string[]} */
  const problems = [];
  for (const name of forbidden[service]) if (env[name]) problems.push(`${name} must not be given to the ${service} service`);
  if (env.ENABLE_DEMO_SEED !== "false") problems.push("ENABLE_DEMO_SEED must be false");
  const mfa = () => {
    if (!env.MFA_ENCRYPTION_KEY || Buffer.from(env.MFA_ENCRYPTION_KEY, "base64url").length !== 32) problems.push("MFA_ENCRYPTION_KEY must be 32 bytes, base64url");
  };
  const storage = () => {
    if (env.DOCUMENT_STORAGE !== "s3") problems.push("DOCUMENT_STORAGE must be s3");
    if (!strong(env.S3_SECRET_ACCESS_KEY, 32)) problems.push("S3_SECRET_ACCESS_KEY needs a generated value");
    if (!env.PROTAXFILER_CLAMD_ADDRESS) problems.push("PROTAXFILER_CLAMD_ADDRESS is required");
  };
  if (env.PROTAXFILER_DATABASE_MODE !== undefined && !["local", "managed"].includes(env.PROTAXFILER_DATABASE_MODE)) {
    problems.push("PROTAXFILER_DATABASE_MODE must be local or managed");
  }
  if (deploymentEnvironment(env) === "staging" && service === "app") {
    const authorized = String(env.STAGING_ALLOWED_EMAILS ?? "").split(",").map((email) => email.trim()).filter(Boolean);
    if (!authorized.length) problems.push("STAGING_ALLOWED_EMAILS must contain at least one authorized user");
    if (authorized.some((email) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))) {
      problems.push("STAGING_ALLOWED_EMAILS must contain comma-separated email addresses");
    }
  }
  if (service === "app") {
    databaseLogin(env, "DATABASE_URL", "app", "app", problems);
    if (env.PROTAXFILER_DATABASE_MODE === "managed") {
      if (env.PROTAXFILER_EXTERNAL_HEALTH_ENABLED !== "true") problems.push("PROTAXFILER_EXTERNAL_HEALTH_ENABLED must be true for managed staging");
      if (!strong(env.PROTAXFILER_EXTERNAL_HEALTH_TOKEN, 32)) problems.push("PROTAXFILER_EXTERNAL_HEALTH_TOKEN needs a generated value of at least 32 characters");
    }
    if (!strong(env.SESSION_SECRET, 43)) problems.push("SESSION_SECRET needs a generated value of at least 43 characters");
    mfa();
    storage();
    try {
      const url = new URL(String(env.APP_BASE_URL));
      if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) problems.push("APP_BASE_URL must use https");
    } catch {
      problems.push("APP_BASE_URL is required");
    }
  }
  if (service === "worker") {
    databaseLogin(env, "WORKER_DATABASE_URL", "worker", "worker", problems);
    if (env.EMAIL_TRANSPORT !== "capture") problems.push("EMAIL_TRANSPORT must be capture; external delivery is not enabled");
    if (!env.SMTP_HOST || !localHosts(env).includes(env.SMTP_HOST)) problems.push("SMTP_HOST must be the capture service in this stack");
    if (!env.APP_BASE_URL) problems.push("APP_BASE_URL is required");
  }
  if (service === "operations") {
    databaseLogin(env, "DATABASE_OPERATIONS_URL", "operations", "operations", problems);
    databaseLogin(env, "DATABASE_BACKUP_URL", "backup", "backup", problems);
    mfa();
    storage();
  }
  return problems;
}

/** @param {"app" | "worker" | "operations"} service @param {Env} [env] */
export function assertStagingConfiguration(service, env = process.env) {
  if (deploymentEnvironment(env) !== "staging") return;
  const problems = stagingProblems(service, env);
  if (problems.length) throw new Error(`Staging cannot start: ${problems.join("; ")}.`);
}

/**
 * Production remains deliberately non-operational until the owner approves email delivery.
 * @param {"app" | "worker" | "operations"} service @param {Env} [env] @returns {string[]}
 */
export function productionProblems(service, env = process.env) {
  /** @type {string[]} */
  const problems = [];
  if (deploymentEnvironment(env) !== "production" || env.PROTAXFILER_ENV !== "production") {
    problems.push("PROTAXFILER_ENV must be explicitly set to production");
  }
  if (env.ENABLE_DEMO_SEED !== "false") problems.push("ENABLE_DEMO_SEED must be false");
  if (env.ENABLE_LOCAL_WORKFLOWS !== "false") problems.push("ENABLE_LOCAL_WORKFLOWS must be false");
  if (env.PROTAXFILER_DATABASE_MODE !== "managed") problems.push("PROTAXFILER_DATABASE_MODE must be managed");
  for (const name of productionForbidden[service]) {
    if (env[name]) problems.push(`${name} must not be given to the ${service} service`);
  }

  const mfa = () => {
    if (!env.MFA_ENCRYPTION_KEY || Buffer.from(env.MFA_ENCRYPTION_KEY, "base64url").length !== 32) {
      problems.push("MFA_ENCRYPTION_KEY must be 32 bytes, base64url");
    }
  };
  const storage = () => {
    if (env.DOCUMENT_STORAGE !== "s3") problems.push("DOCUMENT_STORAGE must be s3");
    if (!strong(env.S3_SECRET_ACCESS_KEY, 32)) problems.push("S3_SECRET_ACCESS_KEY needs a generated value");
    if (!env.PROTAXFILER_CLAMD_ADDRESS) problems.push("PROTAXFILER_CLAMD_ADDRESS is required");
  };

  if (service === "app") {
    databaseLogin(env, "DATABASE_URL", "app", "production", problems);
    if (!strong(env.SESSION_SECRET, 43)) problems.push("SESSION_SECRET needs a generated value of at least 43 characters");
    mfa();
    storage();
    try {
      const url = new URL(String(env.APP_BASE_URL));
      if (url.protocol !== "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
        problems.push("APP_BASE_URL must be a public HTTPS origin");
      }
    } catch {
      problems.push("APP_BASE_URL is required");
    }
  }
  if (service === "worker") {
    databaseLogin(env, "WORKER_DATABASE_URL", "worker", "production", problems);
    problems.push("The email worker remains disabled until the owner approves and configures an external provider.");
  }
  if (service === "operations") {
    databaseLogin(env, "DATABASE_OPERATIONS_URL", "operations", "production", problems);
    databaseLogin(env, "DATABASE_BACKUP_URL", "backup", "production", problems);
    mfa();
    storage();
  }
  return problems;
}

/** @param {"app" | "worker" | "operations"} service @param {Env} [env] */
export function assertProductionConfiguration(service, env = process.env) {
  if (deploymentEnvironment(env) !== "production") throw new Error("This configuration check is for production only.");
  const problems = productionProblems(service, env);
  if (problems.length) throw new Error(`Production ${service} is blocked: ${problems.join("; ")}.`);
}
