// Local malware scanning shared by uploads and the SQLite import. It fails closed:
// only an explicit clean verdict returns.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { scannerConfirmedClean, scannerDetectedThreat } from "./scanner-verdict.mjs";

/** @param {string} command @param {string[]} args @returns {Promise<{ exitCode: number, output: string }>} */
function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 60_000);
    const append = (/** @type {Buffer} */ chunk) => {
      if (output.length >= 128_000) return;
      output += chunk.toString("utf8", 0, Math.min(chunk.length, 128_000 - output.length));
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (timedOut) reject(new Error("Malware scan timed out."));
      else resolve({ exitCode: code ?? -1, output });
    });
  });
}

/** Streams bytes to a ClamAV daemon. Only an exact "stream: OK" reply is clean.
 * @param {string} address host:port @param {Buffer} bytes */
function clamdScan(address, bytes) {
  const [host, port] = address.split(":");
  return new Promise((resolve) => {
    /** @type {Buffer[]} */
    const reply = [];
    const socket = net.connect({ host, port: Number(port) });
    const finish = (/** @type {{ verdict: string, engine?: string }} */ result) => {
      clearTimeout(timeout);
      socket.destroy();
      resolve(result);
    };
    const timeout = setTimeout(() => finish({ verdict: "unavailable" }), Number(process.env.PROTAXFILER_CLAMD_TIMEOUT_MS) || 60_000);
    socket.on("error", () => finish({ verdict: "unavailable" }));
    socket.on("data", (chunk) => reply.push(chunk));
    socket.on("end", () => {
      const text = Buffer.concat(reply).toString("utf8").replace(/\0/g, "").trim();
      if (/^stream: .+ FOUND$/.test(text)) finish({ verdict: "infected" });
      else finish(text === "stream: OK" ? { verdict: "clean", engine: "ClamAV" } : { verdict: "unavailable" });
    });
    socket.on("connect", () => {
      const size = Buffer.alloc(4);
      socket.write("zINSTREAM\0");
      size.writeUInt32BE(bytes.length);
      socket.write(size);
      socket.write(bytes);
      socket.write(Buffer.alloc(4));
    });
  });
}

/**
 * Scans bytes held in memory. With a daemon they never touch the local disk; otherwise a
 * private temporary file is scanned and removed.
 *
 * @param {Buffer} bytes
 * @returns {Promise<{ verdict: "clean", engine: string } | { verdict: "infected" | "unavailable" }>}
 */
export async function scanBytes(bytes) {
  const daemon = process.env.PROTAXFILER_CLAMD_ADDRESS;
  if (daemon) return /** @type {any} */ (await clamdScan(daemon, bytes));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ptf-scan-"));
  try {
    const file = path.join(directory, `${randomUUID()}.blob`);
    fs.writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
    return await scanFile(file);
  } catch {
    return { verdict: "unavailable" };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * @param {string} filePath
 * @returns {Promise<{ verdict: "clean", engine: string } | { verdict: "infected" | "unavailable" }>}
 */
export async function scanFile(filePath) {
  const daemon = process.env.PROTAXFILER_CLAMD_ADDRESS;
  if (daemon) return /** @type {any} */ (await clamdScan(daemon, fs.readFileSync(filePath)));
  const clam = process.env.PROTAXFILER_CLAMSCAN_PATH;
  const defender = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Windows Defender", "MpCmdRun.exe");
  const command = clam ?? (process.platform === "win32" && fs.existsSync(defender) ? defender : null);
  if (!command) return { verdict: "unavailable" };
  let result;
  try {
    result = clam
      // The clean verdict requires the "Infected files: 0" summary line.
      ? await run(command, [filePath])
      : await run(command, ["-Scan", "-ScanType", "3", "-File", filePath, "-DisableRemediation", "-ReturnHR"]);
  } catch {
    return { verdict: "unavailable" };
  }
  if (scannerDetectedThreat(result.exitCode, result.output)) return { verdict: "infected" };
  const engine = clam ? "ClamAV" : "Microsoft Defender";
  return scannerConfirmedClean(engine, result.exitCode, result.output) ? { verdict: "clean", engine } : { verdict: "unavailable" };
}

/**
 * Asks the daemon for its version, which names the loaded signature set and its date.
 *
 * @param {string} [address] host:port
 * @returns {Promise<{ reachable: boolean, engine: string | null, signatureVersion: number | null, signatureDate: string | null }>}
 */
export function scannerStatus(address = process.env.PROTAXFILER_CLAMD_ADDRESS) {
  const unreachable = { reachable: false, engine: null, signatureVersion: null, signatureDate: null };
  if (!address) return Promise.resolve(unreachable);
  const [host, port] = address.split(":");
  return new Promise((resolve) => {
    /** @type {Buffer[]} */
    const reply = [];
    const socket = net.connect({ host, port: Number(port) });
    const finish = (/** @type {any} */ result) => {
      clearTimeout(timeout);
      socket.destroy();
      resolve(result);
    };
    const timeout = setTimeout(() => finish(unreachable), 3_000);
    socket.on("error", () => finish(unreachable));
    socket.on("data", (chunk) => reply.push(chunk));
    socket.on("end", () => {
      // "ClamAV 1.4.3/27123/Thu Dec 25 10:20:30 2026"
      const [engine, version, date] = Buffer.concat(reply).toString("utf8").replace(/\0/g, "").trim().split("/");
      if (!engine?.startsWith("ClamAV")) return finish(unreachable);
      const parsed = date ? new Date(`${date} UTC`) : null;
      finish({
        reachable: true, engine, signatureVersion: Number(version) || null,
        signatureDate: parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : null,
      });
    });
    socket.on("connect", () => socket.write("zVERSION\0"));
  });
}
