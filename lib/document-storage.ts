import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataDirectory } from "@/lib/db";
import { isPostgresRuntime } from "@/lib/postgres";
import { scannerConfirmedClean, scannerDetectedThreat } from "@/lib/scanner-verdict.mjs";

export const maximumDocumentBytes = 10 * 1024 * 1024;
const allowedTypes = new Set(["application/pdf", "image/jpeg", "image/png"]);

export class ScannerUnavailableError extends Error {
  constructor() {
    super("An approved local malware scanner is unavailable or did not return a clean result.");
    this.name = "ScannerUnavailableError";
  }
}

export class InfectedDocumentError extends Error {
  constructor() {
    super("The local malware scanner detected a threat.");
    this.name = "InfectedDocumentError";
  }
}

export function validateDocument(bytes: Buffer, claimedType: string): string | null {
  if (bytes.length === 0 || bytes.length > maximumDocumentBytes) return null;
  if (!allowedTypes.has(claimedType)) return null;
  if (claimedType === "application/pdf") {
    const header = bytes.subarray(0, 8).toString("ascii");
    const tail = bytes.subarray(Math.max(0, bytes.length - 1024)).toString("latin1");
    const body = bytes.subarray(8).toString("latin1");
    return /^%PDF-\d\.\d$/.test(header) && body.includes("endobj") && body.includes("trailer") && tail.includes("%%EOF")
      ? claimedType
      : null;
  }
  if (claimedType === "image/png") {
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    return bytes.subarray(0, 8).equals(signature) ? claimedType : null;
  }
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? claimedType : null;
}

function storagePaths() {
  // PostgreSQL and SQLite records never share a directory, so reconciliation stays safe.
  const root = path.resolve(dataDirectory, isPostgresRuntime ? "private-documents-postgres" : "private-documents");
  const projectRelative = path.relative(path.resolve(/*turbopackIgnore: true*/ process.cwd()), root);
  if (projectRelative === "" || (!projectRelative.startsWith("..") && !path.isAbsolute(projectRelative))) {
    throw new Error("Private document storage must be outside the application project directory.");
  }
  const quarantine = path.join(root, "quarantine");
  const objects = path.join(root, "objects");
  for (const directory of [root, quarantine, objects]) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(directory).isSymbolicLink()) throw new Error("Private document storage cannot use symbolic links.");
  }
  const realRoot = fs.realpathSync(root);
  if (realRoot !== root && path.relative(realRoot, root) !== "") throw new Error("Private document storage path is invalid.");
  return { root, quarantine, objects };
}

function runScanner(command: string, args: string[]): Promise<{ exitCode: number; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let failed = false;
    const timeout = setTimeout(() => {
      failed = true;
      child.kill();
    }, 60_000);
    const append = (chunk: Buffer) => {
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
      if (failed) reject(new Error("Malware scan timed out."));
      else resolve({ exitCode: code ?? -1, output });
    });
  });
}

async function scanFile(filePath: string): Promise<string> {
  const configuredClam = process.env.PROTAXFILER_CLAMSCAN_PATH;
  const defenderPath = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Windows Defender", "MpCmdRun.exe");
  const command = configuredClam ?? (process.platform === "win32" && fs.existsSync(defenderPath) ? defenderPath : null);
  if (!command) throw new ScannerUnavailableError();
  let result: { exitCode: number; output: string };
  try {
    result = configuredClam
      // The clean verdict requires the "Infected files: 0" summary line.
      ? await runScanner(command, [filePath])
      : await runScanner(command, ["-Scan", "-ScanType", "3", "-File", filePath, "-DisableRemediation", "-ReturnHR"]);
  } catch {
    throw new ScannerUnavailableError();
  }
  if (scannerDetectedThreat(result.exitCode, result.output)) {
    throw new InfectedDocumentError();
  }
  if (!scannerConfirmedClean(configuredClam ? "ClamAV" : "Microsoft Defender", result.exitCode, result.output)) {
    throw new ScannerUnavailableError();
  }
  return configuredClam ? "ClamAV" : "Microsoft Defender";
}

export async function quarantineAndStore(bytes: Buffer): Promise<{
  id: string;
  objectName: string;
  sha256: string;
  scanEngine: string;
  paths: { quarantine: string; object: string };
}> {
  const paths = storagePaths();
  const id = randomUUID();
  const objectName = `${id}.blob`;
  const quarantinePath = path.join(paths.quarantine, `${id}.blob`);
  const objectPath = path.join(paths.objects, objectName);
  try {
    fs.writeFileSync(quarantinePath, bytes, { flag: "wx", mode: 0o600 });
    const scanEngine = await scanFile(quarantinePath);
    fs.renameSync(quarantinePath, objectPath);
    return { id, objectName, sha256: createHash("sha256").update(bytes).digest("hex"), scanEngine, paths: { quarantine: quarantinePath, object: objectPath } };
  } catch (error) {
    fs.rmSync(quarantinePath, { force: true });
    fs.rmSync(objectPath, { force: true });
    throw error;
  }
}

export function readStoredDocument(objectName: string): Buffer {
  if (!/^[0-9a-f-]{36}\.blob$/i.test(objectName)) throw new Error("Stored document key is invalid.");
  const { objects } = storagePaths();
  const filePath = path.resolve(objects, objectName);
  if (path.dirname(filePath) !== objects) throw new Error("Stored document path is invalid.");
  return fs.readFileSync(filePath);
}

export function removeStoredDocument(objectName: string): void {
  if (!/^[0-9a-f-]{36}\.blob$/i.test(objectName)) return;
  const { objects } = storagePaths();
  fs.rmSync(path.resolve(objects, objectName), { force: true });
}
