// Keeps one long-running service alive: restarts it when it exits, and kills it when it
// stops updating its heartbeat file. Works in a container and on a plain host.
//
//   node scripts/supervise.mjs --heartbeat <file> [--stale-seconds 90] -- <script> [args]
//   node scripts/supervise.mjs check --heartbeat <file> [--stale-seconds 90]
import { spawn } from "node:child_process";
import fs from "node:fs";
import { argument } from "./local-database.mjs";
import { heartbeatAge } from "./operations/heartbeat.mjs";

const split = process.argv.indexOf("--");
const heartbeat = argument("heartbeat");
const stale = Number(argument("stale-seconds") ?? 90);
if (!heartbeat) throw new Error("--heartbeat <file> is required.");

if (process.argv[2] === "check") {
  process.exit(heartbeatAge(heartbeat) <= stale ? 0 : 1);
}
if (split === -1) throw new Error("Pass the script to supervise after --.");
const [script, ...args] = process.argv.slice(split + 1);
const say = (event, detail = {}) => console.log(JSON.stringify({ at: new Date().toISOString(), supervisor: script, event, ...detail }));

let child = null;
let startedAt = 0;
let failures = 0;
let stopping = false;

function start() {
  fs.rmSync(heartbeat, { force: true });
  startedAt = Date.now();
  child = spawn(process.execPath, [script, ...args], { stdio: "inherit", env: { ...process.env, PROTAXFILER_HEARTBEAT_FILE: heartbeat }, windowsHide: true });
  say("started", { pid: child.pid });
  child.on("exit", (code, signal) => {
    child = null;
    if (stopping) process.exit(0);
    // A process that ran for a minute was healthy; one that dies at once backs off.
    failures = Date.now() - startedAt > 60_000 ? 1 : failures + 1;
    const delay = Math.min(1000 * 2 ** (failures - 1), 30_000);
    say("exited", { code, signal, restartInMs: delay });
    setTimeout(start, delay);
  });
}

setInterval(() => {
  // Starting up gets the same allowance as a missed beat.
  if (child && Date.now() - startedAt > stale * 1000 && heartbeatAge(heartbeat) > stale) {
    say("heartbeat-lost", { pid: child.pid });
    child.kill("SIGKILL");
  }
}, Math.min(stale * 1000 / 3, 5000));

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopping = true;
    if (!child) process.exit(0);
    child.kill(signal);
    setTimeout(() => process.exit(0), 8000).unref();
  });
}
start();
