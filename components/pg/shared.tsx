"use client";

import { useCallback, useEffect, useState } from "react";

export const card = "rounded-xl border border-slate-200 bg-white p-5";
export const input = "mt-1 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal";
export const area = "mt-1 w-full rounded-lg border border-slate-300 bg-white p-3 font-normal";
export const label = "block text-sm font-semibold text-slate-700";
export const primary = "rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60";
export const secondary = "rounded-lg border border-brand-200 px-3 py-2 text-sm font-semibold text-brand-800 hover:bg-brand-50 disabled:opacity-60";
export const danger = "rounded-lg border border-red-200 px-3 py-2 text-sm font-semibold text-red-800 disabled:opacity-60";
export const heading = "font-bold text-navy";

export const money = (amountCents: number) => `${amountCents < 0 ? "−" : ""}$${(Math.abs(amountCents) / 100).toFixed(2)}`;

/** Parses a typed dollar amount into whole cents without floating-point rounding. */
export function toCents(value: string): number | null {
  const match = /^(-?)(\d{1,7})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const amount = Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  return match[1] ? -amount : amount;
}

/** Loads one workflow resource and posts actions, reloading after each success. */
export function useWorkflow<T>(query: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch(`/api/workflows?${query}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Could not load records.");
    setData(result as T);
  }, [query]);

  useEffect(() => {
    void Promise.resolve().then(load).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load records."));
  }, [load]);

  const post = useCallback(async (action: string, payload: Record<string, unknown>) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/workflows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, data: payload }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "The request could not be completed.");
      await load();
      setMessage(result.message ?? "Saved.");
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The request could not be completed.");
      return false;
    } finally {
      setBusy(false);
    }
  }, [load]);

  return { data, error, message, busy, post, setError };
}

export function Feedback({ error, message }: { error: string; message: string }) {
  return (
    <>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {message && <p role="status" className="rounded-lg bg-brand-50 p-3 text-sm text-brand-900">{message}</p>}
    </>
  );
}
