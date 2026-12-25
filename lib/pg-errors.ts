import { NextResponse } from "next/server";

/**
 * Maps expected database refusals to HTTP responses. PTxxx messages are written by
 * the migration functions for end users; every other error stays private.
 */
export function pgRefusal(error: unknown): NextResponse | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  const code = String(error.code);
  const reply = (status: number, message: string) => NextResponse.json({ error: message }, { status });
  if (/^PT[45]\d\d$/.test(code)) return reply(Number(code.slice(2)), (error as unknown as Error).message);
  if (code === "42501") return reply(403, "You are not authorized to perform this action.");
  if (code === "23505") return reply(409, "This record changed while you were working. Reload and try again.");
  if (code === "23514" || code === "23502" || code === "22P02") return reply(400, "Check the values you entered.");
  return null;
}
