// Confirms a fixture customer's filing information the way the application does:
// as that customer, with a live session, through the database function.
import crypto from "node:crypto";

export async function fixtureSession(admin, userId) {
  const hash = crypto.randomBytes(32).toString("hex");
  await admin.query("INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES($1,$2,extract(epoch FROM now())::bigint+3600)", [hash, userId]);
  return hash;
}

export async function confirmFixtureInformation(admin, as, customerId, filingId) {
  const hash = await fixtureSession(admin, customerId);
  await as(customerId, "SELECT app_confirm_filing_information($1,$2::jsonb,'',0,$3)",
    [filingId, JSON.stringify({ firstName: "Synthetic", lastName: "Customer" }), hash]);
}
