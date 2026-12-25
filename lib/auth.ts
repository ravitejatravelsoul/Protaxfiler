import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { cookies } from "next/headers";
import { db, dataDirectory } from "@/lib/db";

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

export function issueSession(userId: string): { token: string; maxAge: number } {
  const payload = Buffer.from(JSON.stringify({
    sub: userId,
    exp: Math.floor(Date.now() / 1000) + sessionLifetimeSeconds,
  })).toString("base64url");
  const signature = createHmac("sha256", sessionSecret()).update(payload).digest("base64url");
  return { token: `${payload}.${signature}`, maxAge: sessionLifetimeSeconds };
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

  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { sub: string; exp: number };
    if (!session.sub || session.exp <= Math.floor(Date.now() / 1000)) return null;
    const user = db.prepare("SELECT id,email,name,role FROM users WHERE id=?").get(session.sub) as Actor | undefined;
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
