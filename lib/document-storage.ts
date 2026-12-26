import { randomUUID } from "node:crypto";
import path from "node:path";
import { dataDirectory } from "@/lib/db";
import { scanAndPromote } from "@/lib/document-lifecycle.mjs";
import { createDocumentStore, StorageConfigurationError, storageConfig } from "@/lib/object-store.mjs";
import { isPostgresRuntime } from "@/lib/postgres";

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

let store: ReturnType<typeof createDocumentStore> | null = null;

export function documentStore(): ReturnType<typeof createDocumentStore> {
  if (!store) {
    if (!isPostgresRuntime && storageConfig(process.env).kind !== "filesystem") {
      throw new StorageConfigurationError("Object storage requires PostgreSQL mode.");
    }
    // PostgreSQL and SQLite records never share a directory, so reconciliation stays safe.
    store = createDocumentStore(process.env, path.resolve(dataDirectory, isPostgresRuntime ? "private-documents-postgres" : "private-documents"));
  }
  return store;
}

export async function quarantineAndStore(bytes: Buffer, metadata?: Record<string, string>): Promise<{
  id: string;
  objectName: string;
  sha256: string;
  scanEngine: string;
}> {
  const id = randomUUID();
  const objectName = `${id}.blob`;
  const result = await scanAndPromote(documentStore(), objectName, bytes, metadata);
  if (result.verdict !== "clean") throw result.verdict === "infected" ? new InfectedDocumentError() : new ScannerUnavailableError();
  return { id, objectName, sha256: result.sha256, scanEngine: result.engine };
}

/** Null when the object does not exist; throws when storage cannot be reached. */
export function readStoredDocument(objectName: string): Promise<Buffer | null> {
  return documentStore().get("documents", objectName);
}

export async function removeStoredDocument(objectName: string): Promise<void> {
  await documentStore().delete("documents", objectName);
}
