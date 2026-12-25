import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";

export async function POST(request: NextRequest) {
  const body = await request.json();
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");

  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email) as
    | { id: string; email: string; password_hash: string; name: string; role: string }
    | undefined;

  if (!user || user.password_hash !== password) {
    return NextResponse.json({ error: "Invalid email or password" }, { status: 401 });
  }

  db.prepare("INSERT INTO audit_logs (actor_id, action, target_id) VALUES (?,?,?)")
    .run(user.id, "login.success", user.id);

  const response = NextResponse.json({ ok: true, role: user.role, name: user.name });
  response.cookies.set("ptf_session", Buffer.from(JSON.stringify({ id: user.id, role: user.role, name: user.name })).toString("base64url"), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60 * 8,
    path: "/",
  });
  return response;
}

export async function DELETE() {
  const response = NextResponse.json({ ok: true });
  response.cookies.delete("ptf_session");
  return response;
}
