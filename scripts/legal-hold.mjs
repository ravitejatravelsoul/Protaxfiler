// Places, releases and lists legal holds, with the local administrator connection.
//
//   node --env-file=.env.local scripts/legal-hold.mjs place --customer <email> [--filing <id>] --reason <text>
//   node --env-file=.env.local scripts/legal-hold.mjs release --hold <id>
//   node --env-file=.env.local scripts/legal-hold.mjs list        [--database <name>] [--test]
import { randomUUID } from "node:crypto";
import { argument } from "./local-database.mjs";
import { connect, localAdminUrl, RecoveryError } from "./recovery/lib.mjs";

const command = process.argv[2];
try {
  const client = await connect(localAdminUrl(argument("database")));
  try {
    const audit = (action, target) => client.query("INSERT INTO audit_logs(action,target_id) VALUES($1,$2)", [action, target]);
    if (command === "place") {
      const reason = argument("reason")?.trim();
      const customer = (await client.query("SELECT id FROM users WHERE email=lower($1) AND role='customer'", [argument("customer") ?? ""])).rows[0];
      if (!customer || !reason) throw new RecoveryError("--customer <email> of a customer and --reason are required.");
      const filing = argument("filing");
      if (filing && !(await client.query("SELECT 1 FROM applications WHERE id=$1 AND customer_id=$2", [filing, customer.id])).rowCount) {
        throw new RecoveryError("That filing does not belong to the customer.");
      }
      const id = randomUUID();
      await client.query("INSERT INTO legal_holds(id,customer_id,application_id,reason) VALUES($1,$2,$3,$4)", [id, customer.id, filing ?? null, reason]);
      await audit("legal_hold.placed", id);
      console.log(JSON.stringify({ result: "placed", hold: id }));
    } else if (command === "release") {
      const updated = await client.query("UPDATE legal_holds SET released_at=now() WHERE id=$1 AND released_at IS NULL", [argument("hold")]);
      if (!updated.rowCount) throw new RecoveryError("No open hold has that identifier.");
      await audit("legal_hold.released", argument("hold"));
      console.log(JSON.stringify({ result: "released" }));
    } else if (command === "list") {
      console.log(JSON.stringify((await client.query("SELECT id,customer_id,application_id,placed_at,released_at FROM legal_holds ORDER BY placed_at")).rows, null, 2));
    } else throw new RecoveryError("Use: place | release | list.");
  } finally {
    await client.end();
  }
} catch (error) {
  console.error(error instanceof RecoveryError ? error.message : `Legal hold command failed: ${error.code ?? error.name}`);
  process.exitCode = 1;
}
