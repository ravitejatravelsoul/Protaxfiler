// Development only. Reads the local email capture; nothing is ever sent.
import { argument, connectLocalAdmin } from "./local-database.mjs";

const email = argument("email")?.trim().toLowerCase();
if (!email) throw new Error("Pass --email <address>.");
const client = await connectLocalAdmin();
try {
  const mail = await client.query(
    "SELECT subject,body,created_at FROM email_capture WHERE recipient=$1 ORDER BY created_at DESC LIMIT 5", [email]);
  if (!mail.rowCount) console.log("No captured messages.");
  for (const message of mail.rows) console.log(`${message.created_at.toISOString()}  ${message.subject}\n${message.body}\n`);
} finally {
  await client.end();
}
