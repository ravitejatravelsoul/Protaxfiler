// Bounded-memory encryption for backup files. Each file has its own key, derived from the
// backup key, a random salt and the file's name, and is a sequence of authenticated chunks:
// a swapped file, a changed or reordered chunk and a missing tail are all detected.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { open as openFile } from "node:fs/promises";
import { RecoveryError } from "./errors.mjs";

const magic = Buffer.from("PTFB2");
export const chunkBytes = 1024 * 1024;
const saltBytes = 16;
const tagBytes = 16;

const fileKey = (master, salt, name) => Buffer.from(hkdfSync("sha256", master, salt, `ptfb2:${name}`, 32));
function parameters(counter, final) {
  const iv = Buffer.alloc(12);
  iv.writeUInt32BE(counter, 8);
  const aad = Buffer.alloc(5);
  aad.writeUInt32BE(counter, 0);
  aad[4] = final ? 1 : 0;
  return { iv, aad };
}

/**
 * Encrypts an async iterable of buffers into a new file, holding about one chunk in memory.
 * @returns the plaintext size and digest.
 */
export async function encryptToFile(master, name, source, file) {
  const salt = randomBytes(saltBytes);
  const key = fileKey(master, salt, name);
  const digest = createHash("sha256");
  let bytes = 0;
  let counter = 0;
  const handle = await openFile(file, "wx", 0o600);
  try {
    await handle.write(Buffer.concat([magic, salt]));
    const emit = async (plain, final) => {
      const { iv, aad } = parameters(counter++, final);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(aad);
      const sealed = Buffer.concat([cipher.update(plain), cipher.final()]);
      const header = Buffer.alloc(5);
      header.writeUInt32BE(sealed.length, 0);
      header[4] = final ? 1 : 0;
      await handle.write(Buffer.concat([header, sealed, cipher.getAuthTag()]));
    };
    const pending = Buffer.allocUnsafe(chunkBytes);
    let filled = 0;
    for await (const piece of source) {
      digest.update(piece);
      bytes += piece.length;
      for (let offset = 0; offset < piece.length;) {
        // A full chunk is written only once more data arrives, so the last one can be marked.
        if (filled === chunkBytes) {
          await emit(pending, false);
          filled = 0;
        }
        const taken = piece.copy(pending, filled, offset);
        filled += taken;
        offset += taken;
      }
    }
    await emit(pending.subarray(0, filled), true);
    await handle.sync();
  } finally {
    await handle.close();
  }
  return { bytes, sha256: digest.digest("hex") };
}

/** Yields authenticated plaintext chunks. Throws before returning if anything is wrong or missing. */
export async function* decryptFile(master, name, file) {
  const damaged = () => new RecoveryError(`${name} failed authentication: the key is wrong or the file was modified.`);
  const truncated = () => new RecoveryError(`${name} is truncated or is not a backup artifact.`);
  let handle;
  try {
    handle = await openFile(file, "r");
  } catch {
    throw new RecoveryError(`The backup is incomplete: ${name} is missing.`);
  }
  try {
    const read = async (length) => {
      const buffer = Buffer.allocUnsafe(length);
      let filled = 0;
      while (filled < length) {
        const { bytesRead } = await handle.read(buffer, filled, length - filled, null);
        if (!bytesRead) break;
        filled += bytesRead;
      }
      return buffer.subarray(0, filled);
    };
    const start = await read(magic.length + saltBytes);
    if (start.length < magic.length + saltBytes || !start.subarray(0, magic.length).equals(magic)) throw truncated();
    const key = fileKey(master, start.subarray(magic.length), name);
    for (let counter = 0; ; counter += 1) {
      const header = await read(5);
      if (header.length < 5) throw truncated();
      const length = header.readUInt32BE(0);
      const final = header[4] === 1;
      if (length > chunkBytes) throw damaged();
      const body = await read(length + tagBytes);
      if (body.length < length + tagBytes) throw truncated();
      const { iv, aad } = parameters(counter, final);
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAAD(aad);
      decipher.setAuthTag(body.subarray(length));
      let plain;
      try {
        plain = Buffer.concat([decipher.update(body.subarray(0, length)), decipher.final()]);
      } catch {
        throw damaged();
      }
      yield plain;
      if (final) break;
    }
    if ((await read(1)).length) throw damaged();
  } finally {
    await handle.close();
  }
}
