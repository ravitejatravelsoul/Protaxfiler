import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { cookies } from "next/headers";
import { db, dataDirectory } from "@/lib/db";
import { isPostgresRuntime, withPgActor } from "@/lib/postgres";

export const sessionCookieName = "ptf_session";
const sessionLifetimeSeconds = 60 * 60 * 8;

export type UserRole = "customer" | "tax_preparer" | "tax_reviewer" | "administrator" | "super_administrator";

export type Actor = {
  id: string;
  email: string;
  name: string;
  role: UserRole;
};

function sessionSecret(): Buffer {
  const configured = process.env.SESSION_SECRET;
  if (process.env.NODE_ENV === "production") {
    if (!configured || configured.length < 32) {
      throw new Error("SESSION_SECRET must be configured with at least 32 characters in production.");
    }
    return Buffer.from(configured);
  }

  if (configured) return Buffer.from(configured);
  const secretPath = path.join(dataDirectory, "session.secret");
  fs.mkdirSync(dataDirectory, { recursive: true });
  if (!fs.existsSync(secretPath)) {
    fs.writeFileSync(secretPath, randomBytes(48), { mode: 0o600, flag: "wx" });
  }
  return fs.readFileSync(secretPath);
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [algorithm, saltHex, hashHex] = stored.split("$");
  if (algorithm !== "scrypt" || !saltHex || !hashHex) {
    return stored.length === password.length && timingSafeEqual(Buffer.from(stored), Buffer.from(password));
  }
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function createSessionToken(userId: string): { token: string; maxAge: number } {
  const maxAge = sessionLifetimeSeconds;
  const payload = Buffer.from(JSON.stringify({
    sub: userId,
    exp: Math.floor(Date.now() / 1000) + maxAge,
    jti: randomBytes(16).toString("base64url"),
  })).toString("base64url");
  const signature = createHmac("sha256", sessionSecret()).update(payload).digest("base64url");
  return { token: `${payload}.${signature}`, maxAge };
}

export function issueSession(userId: string): { token: string; maxAge: number } {
  const { token, maxAge } = createSessionToken(userId);
  db.prepare("INSERT INTO auth_sessions (token_hash,user_id,expires_at) VALUES (?,?,?)")
    .run(createHash("sha256").update(token).digest("hex"), userId, Math.floor(Date.now() / 1000) + maxAge);
  db.prepare("DELETE FROM auth_sessions WHERE expires_at<=? OR revoked_at IS NOT NULL").run(Math.floor(Date.now() / 1000));
  return { token, maxAge };
}

export function revokeSession(token: string | undefined): void {
  if (!token) return;
  db.prepare("UPDATE auth_sessions SET revoked_at=CURRENT_TIMESTAMP WHERE token_hash=?")
    .run(createHash("sha256").update(token).digest("hex"));
}

export function revokeUserSessions(userId: string): void {
  db.prepare("UPDATE auth_sessions SET revoked_at=CURRENT_TIMESTAMP WHERE user_id=? AND revoked_at IS NULL").run(userId);
}

function mfaEncryptionKey(): Buffer {
  const configured = process.env.MFA_ENCRYPTION_KEY;
  if (process.env.NODE_ENV === "production") {
    if (!configured) throw new Error("MFA_ENCRYPTION_KEY must be configured separately from SESSION_SECRET.");
    const key = Buffer.from(configured, "base64url");
    if (key.length !== 32) throw new Error("MFA_ENCRYPTION_KEY must be a base64url-encoded 32-byte key.");
    return key;
  }
  if (configured) {
    const key = Buffer.from(configured, "base64url");
    if (key.length !== 32) throw new Error("MFA_ENCRYPTION_KEY must be a base64url-encoded 32-byte key.");
    return key;
  }
  const keyPath = path.join(dataDirectory, "mfa.encryption-key");
  fs.mkdirSync(dataDirectory, { recursive: true });
  if (!fs.existsSync(keyPath)) fs.writeFileSync(keyPath, randomBytes(32), { mode: 0o600, flag: "wx" });
  const key = fs.readFileSync(keyPath);
  if (key.length !== 32) throw new Error("Local MFA encryption key has an invalid length.");
  return key;
}

export function encryptMfaSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", mfaEncryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return `v1:${iv.toString("base64url")}:${cipher.getAuthTag().toString("base64url")}:${ciphertext.toString("base64url")}`;
}

export function decryptMfaSecret(value: string): string {
  const [version, iv, tag, ciphertext, extra] = value.split(":");
  if (version !== "v1" || !iv || !tag || !ciphertext || extra) throw new Error("Stored MFA secret is invalid.");
  const decipher = createDecipheriv("aes-256-gcm", mfaEncryptionKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
}

export function createTotpSecret(): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes = randomBytes(20);
  let bits = "";
  for (const byte of bytes) bits += byte.toString(2).padStart(8, "0");
  let result = "";
  for (let index = 0; index < bits.length; index += 5) {
    result += alphabet[Number.parseInt(bits.slice(index, index + 5).padEnd(5, "0"), 2)];
  }
  return result;
}

function decodeBase32(value: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const normalized = value.toUpperCase().replace(/=+$/, "");
  let bits = "";
  for (const character of normalized) {
    const position = alphabet.indexOf(character);
    if (position < 0) throw new Error("Invalid TOTP secret.");
    bits += position.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
  }
  return Buffer.from(bytes);
}

export function verifyTotp(secret: string, code: string, now = Date.now()): boolean {
  return matchTotpStep(secret, code, now) !== null;
}

/** Returns the 30-second time step a code belongs to, so callers can reject replays. */
export function matchTotpStep(secret: string, code: string, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const key = decodeBase32(secret);
  const counter = Math.floor(now / 30_000);
  for (let offset = -1; offset <= 1; offset += 1) {
    const message = Buffer.alloc(8);
    message.writeBigUInt64BE(BigInt(counter + offset));
    const digest = createHmac("sha1", key).update(message).digest();
    const index = digest[digest.length - 1] & 0x0f;
    const binary = digest.readUInt32BE(index) & 0x7fffffff;
    const expected = String(binary % 1_000_000).padStart(6, "0");
    if (timingSafeEqual(Buffer.from(expected), Buffer.from(code))) return counter + offset;
  }
  return null;
}

export async function getActor(): Promise<Actor | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(sessionCookieName)?.value;
  if (!token) return null;
  const [payload, providedSignature, extra] = token.split(".");
  if (!payload || !providedSignature || extra) return null;

  const expectedSignature = createHmac("sha256", sessionSecret()).update(payload).digest();
  let actualSignature: Buffer;
  try {
    actualSignature = Buffer.from(providedSignature, "base64url");
  } catch {
    return null;
  }
  if (actualSignature.length !== expectedSignature.length || !timingSafeEqual(actualSignature, expectedSignature)) return null;

  let session: { sub: string; exp: number };
  try {
    session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { sub: string; exp: number };
  } catch {
    return null;
  }
  if (!session.sub || session.exp <= Math.floor(Date.now() / 1000)) return null;
  if (isPostgresRuntime) {
    const tokenHash = createHash("sha256").update(token).digest("hex");
    return withPgActor(session.sub, async (client) => {
      const result = await client.query<Actor>(`SELECT u.id,u.email,u.name,u.role
        FROM auth_sessions s JOIN users u ON u.id=s.user_id
        WHERE s.token_hash=$1 AND s.user_id=$2 AND s.expires_at>$3
          AND s.revoked_at IS NULL AND NOT s.mfa_enrollment_only AND u.is_active`,
      [tokenHash, session.sub, Math.floor(Date.now() / 1000)]);
      return result.rows[0] ?? null;
    });
  }
  try {
    const activeSession = db.prepare("SELECT 1 FROM auth_sessions WHERE token_hash=? AND user_id=? AND expires_at>? AND revoked_at IS NULL")
      .get(createHash("sha256").update(token).digest("hex"), session.sub, Math.floor(Date.now() / 1000));
    if (!activeSession) return null;
    const user = db.prepare("SELECT id,email,name,role FROM users WHERE id=? AND is_active=1").get(session.sub) as Actor | undefined;
    return user ?? null;
  } catch {
    return null;
  }
}

export function requireRole(actor: Actor, roles: UserRole[]): void {
  if (!roles.includes(actor.role)) throw new AuthorizationError();
}

export class AuthorizationError extends Error {
  constructor(message = "You are not authorized to perform this action.") {
    super(message);
    this.name = "AuthorizationError";
  }
}

export function recordAudit(actorId: string | null, action: string, targetId: string | null, details: Record<string, unknown> = {}): void {
  db.prepare("INSERT INTO audit_logs (actor_id, action, target_id, details_json) VALUES (?, ?, ?, ?)")
    .run(actorId, action, targetId, JSON.stringify(details));
}

export function isSafeLocalDevelopment(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.ENABLE_LOCAL_WORKFLOWS !== "false";
}
