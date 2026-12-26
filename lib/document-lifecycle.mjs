// Quarantine, scan the stored bytes, verify, promote. Shared by uploads, import and transfer.
import { createHash } from "node:crypto";
import { scanBytes } from "./scanner.mjs";

/** @param {Buffer} bytes */
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * Returns only once a clean, verified copy is in approved storage. Anything else throws
 * and removes what this call created.
 *
 * @param {ReturnType<typeof import("./object-store.mjs").createDocumentStore>} store
 * @param {string} key
 * @param {Buffer} bytes
 * @param {Record<string, string>} [metadata]
 * @returns {Promise<{ verdict: "clean", engine: string, sha256: string, created: boolean } | { verdict: "infected" | "unavailable" }>}
 */
export async function scanAndPromote(store, key, bytes, metadata) {
  const expected = sha256(bytes);
  let promoted = false;
  try {
    await store.put("quarantine", key, bytes, metadata);
    const held = await store.get("quarantine", key);
    if (!held || sha256(held) !== expected) throw new Error("The quarantined file does not match the upload.");
    const result = await scanBytes(held);
    if (result.verdict !== "clean") return result;
    promoted = (await store.put("documents", key, held, metadata)).created;
    const stored = await store.get("documents", key);
    if (!stored || sha256(stored) !== expected) throw new Error("The stored file does not match the upload.");
    return { verdict: "clean", engine: result.engine, sha256: expected, created: promoted };
  } catch (error) {
    if (promoted) await store.delete("documents", key).catch(() => {});
    throw error;
  } finally {
    // A file left here is unreachable by users and is reported by reconciliation.
    await store.delete("quarantine", key).catch(() => {});
  }
}
