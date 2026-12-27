import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initialiseKeyring, listKeys, loadKeys, revokeKey, rotateKeyring } from "../scripts/recovery/keys.mjs";
import { fingerprint } from "../scripts/recovery/lib.mjs";
import { chunkBytes, decryptFile, encryptToFile } from "../scripts/recovery/stream.mjs";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ptf-stream-test-"));
test.after(() => fs.rmSync(directory, { recursive: true, force: true }));
const at = (name) => path.join(directory, name);
const key = randomBytes(32);
const collect = async (master, name, file) => {
  const parts = [];
  for await (const part of decryptFile(master, name, file)) parts.push(part);
  return Buffer.concat(parts);
};
/** Splits a sealed file into its preamble and chunk records. */
function records(file) {
  const bytes = fs.readFileSync(file);
  const found = [];
  let offset = 21;
  while (offset < bytes.length) {
    const length = 5 + bytes.readUInt32BE(offset) + 16;
    found.push(bytes.subarray(offset, offset + length));
    offset += length;
  }
  return { preamble: bytes.subarray(0, 21), found };
}

test("streams of any size round-trip in bounded chunks", async () => {
  for (const size of [0, 1, chunkBytes - 1, chunkBytes, chunkBytes + 1, chunkBytes * 3 + 7]) {
    const data = randomBytes(size);
    const pieces = [];
    for (let offset = 0; offset < size; offset += 65_537) pieces.push(data.subarray(offset, offset + 65_537));
    const file = at(`size-${size}`);
    const written = await encryptToFile(key, "database.dump.enc", pieces, file);
    assert.equal(written.bytes, size);
    assert.ok((await collect(key, "database.dump.enc", file)).equals(data), `size ${size}`);
    assert.ok(records(file).found.every((item) => item.length <= chunkBytes + 21));
  }
});

test("damaged, reordered, shortened and extended files are refused", async () => {
  const file = at("original");
  await encryptToFile(key, "artifact", [randomBytes(chunkBytes * 3 + 100)], file);
  const { preamble, found } = records(file);
  assert.equal(found.length, 4);
  const flipped = Buffer.from(found[1]);
  flipped[flipped.length - 40] ^= 1;
  const cases = {
    corrupted: [preamble, found[0], flipped, found[2], found[3]],
    reordered: [preamble, found[1], found[0], found[2], found[3]],
    repeated: [preamble, found[0], found[0], found[1], found[2], found[3]],
    "final chunk missing": [preamble, found[0], found[1], found[2]],
    "cut inside a chunk": [preamble, found[0], found[1].subarray(0, 500)],
    extended: [preamble, ...found, found[3]],
    "preamble only": [preamble],
  };
  for (const [label, parts] of Object.entries(cases)) {
    fs.writeFileSync(at("damaged"), Buffer.concat(parts));
    await assert.rejects(collect(key, "artifact", at("damaged")), /authentication|truncated/, label);
  }
  await assert.rejects(collect(randomBytes(32), "artifact", file), /authentication/, "wrong key");
  await assert.rejects(collect(key, "other-name", file), /authentication/, "a file under another name");
  await assert.rejects(collect(key, "artifact", at("absent")), /is missing/);
});

test("a source that fails leaves no complete file", async () => {
  async function* interrupted() {
    yield randomBytes(chunkBytes * 2);
    throw new Error("interrupted");
  }
  await assert.rejects(encryptToFile(key, "artifact", interrupted(), at("partial")), /interrupted/);
  await assert.rejects(collect(key, "artifact", at("partial")), /truncated/);
});

test("rotation seals with the new version and still opens the old ones until revoked", () => {
  const file = at("ring/keyring.json");
  const [first] = initialiseKeyring(file);
  const old = loadKeys({ keyring: file }).active;
  assert.throws(() => initialiseKeyring(file), /already exists/);
  const rotated = rotateKeyring(file);
  assert.deepEqual(rotated.map((item) => [item.version, item.status]), [[1, "retired"], [2, "active"]]);
  const keys = loadKeys({ keyring: file });
  assert.equal(keys.active.version, 2);
  assert.ok(keys.find(first.keyId).equals(old.key));
  assert.equal(fingerprint("backup", keys.find(first.keyId)), first.keyId);
  assert.throws(() => revokeKey(file, 2), /Rotate before/);
  revokeKey(file, 1);
  assert.throws(() => loadKeys({ keyring: file }).find(first.keyId), /revoked/);
  assert.throws(() => loadKeys({ keyring: file }).find("0".repeat(16)), /different key/);
  // Listings never carry key material.
  const secrets = JSON.parse(fs.readFileSync(file, "utf8")).keys.map((item) => item.key);
  for (const secret of secrets) assert.ok(!JSON.stringify(listKeys(file)).includes(secret));
  assert.deepEqual(fs.readdirSync(at("ring")), ["keyring.json"], "no copy of the keys is left behind");
});

test("a keyring may not live in the project or beside a backup", () => {
  assert.throws(() => initialiseKeyring("keyring.json"), /outside the project/);
  assert.throws(() => loadKeys({ keyring: at("ring/keyring.json") }, directory), /not be stored with the backup/);
});
