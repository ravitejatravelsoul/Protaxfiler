// Local malware scanning shared by uploads and the SQLite import. It fails closed:
// only an explicit clean verdict returns.
import { spawn } from "node:child_process";
import fs from "node:fs";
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

/**
 * @param {string} filePath
 * @returns {Promise<{ verdict: "clean", engine: string } | { verdict: "infected" | "unavailable" }>}
 */
export async function scanFile(filePath) {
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
