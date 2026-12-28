// A long-running service says it is alive twice: in a file for its supervisor, and in the
// database for the monitor and the administrator screen.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const instance = `${os.hostname()}:${process.pid}`;

/** Written even while the database is down, so a healthy process is not restarted for it. */
export function touchHeartbeat(file = process.env.PROTAXFILER_HEARTBEAT_FILE) {
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${new Date().toISOString()} ${instance}\n`);
}

export async function recordHeartbeat(client, service) {
  await client.query("SELECT app_heartbeat($1,$2)", [service, instance]);
}

export function heartbeatAge(file) {
  try {
    return (Date.now() - fs.statSync(file).mtimeMs) / 1000;
  } catch {
    return Infinity;
  }
}
