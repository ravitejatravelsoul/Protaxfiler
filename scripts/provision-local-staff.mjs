// Development only. Creates a synthetic staff account, or with --reset-mfa recovers one.
// MFA is never pre-provisioned: the account enrolls in the browser at first sign-in.
import { randomBytes, randomUUID, scryptSync } from "node:crypto";
import { argument, connectLocalAdmin } from "./local-database.mjs";

const email = argument("email")?.trim().toLowerCase();
const role = argument("role") ?? "administrator";
const resetMfa = process.argv.includes("--reset-mfa");
if (!email?.endsWith(".test")) throw new Error("Pass --email with a synthetic address ending in .test.");
if (!["tax_preparer", "tax_reviewer", "administrator", "super_administrator"].includes(role)) {
  throw new Error("--role must be tax_preparer, tax_reviewer, administrator or super_administrator.");
}

const password = randomBytes(18).toString("base64url");
const salt = randomBytes(16);
const passwordHash = `scrypt$${salt.toString("hex")}$${scryptSync(password, salt, 64).toString("hex")}`;

const client = await connectLocalAdmin();
try {
  await client.query("BEGIN");
  if (resetMfa) {
    const account = await client.query(
      "UPDATE users SET password_hash=$2 WHERE email=$1 AND role<>'customer' RETURNING id", [email, passwordHash]);
    if (!account.rowCount) throw new Error("No staff account has that email.");
    const { id } = account.rows[0];
    await client.query("DELETE FROM mfa_recovery_codes WHERE user_id=$1", [id]);
    await client.query("DELETE FROM mfa_credentials WHERE user_id=$1", [id]);
    await client.query("UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", [id]);
    await client.query("INSERT INTO audit_logs(actor_id,action,target_id) VALUES($1,'staff.mfa_reset_local_tool',$2)", [id, id]);
  } else {
    const id = randomUUID();
    await client.query(
      "INSERT INTO users(id,email,password_hash,name,role,email_verified_at) VALUES($1,$2,$3,$4,$5,now())",
      [id, email, passwordHash, argument("name") ?? email.split("@")[0], role]);
    await client.query("INSERT INTO audit_logs(actor_id,action,target_id) VALUES($1,'staff.provisioned_local_tool',$2)", [id, id]);
  }
  await client.query("COMMIT");
  console.log(`${resetMfa ? "Reset" : "Created"} ${email}\nOne-time shown password: ${password}\nSign in at /login to set up the authenticator.`);
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
