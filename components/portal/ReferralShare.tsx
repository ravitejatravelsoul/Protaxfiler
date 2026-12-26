"use client";

import { useState, useSyncExternalStore } from "react";
import { Copy, Share2 } from "lucide-react";
import { panel } from "@/components/portal/widgets";

const never = () => () => undefined;

export default function ReferralShare({ code }: { code: string }) {
  // Both depend on the browser, so the server renders neither.
  const origin = useSyncExternalStore(never, () => window.location.origin, () => "");
  const canShare = useSyncExternalStore(never, () => typeof navigator.share === "function", () => false);
  const [status, setStatus] = useState("");
  const link = `${origin}/register?ref=${code}`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setStatus("Referral link copied.");
    } catch {
      setStatus("Copying was blocked by the browser. Select the link and copy it.");
    }
  }

  async function share() {
    try {
      await navigator.share({ title: "Protaxfiler", text: "Create a Protaxfiler demo account with my referral link.", url: link });
    } catch (error) {
      // Closing the share sheet is not a failure.
      if (!(error instanceof Error && error.name === "AbortError")) setStatus("Sharing is not available. Copy the link instead.");
    }
  }

  return (
    <section className={panel}>
      <h2 className="font-extrabold text-navy">Your referral code</h2>
      <p className="mt-2 font-mono text-2xl font-bold text-navy" data-testid="referral-code">{code}</p>
      <p className="mt-2 break-all text-sm text-slate-700">Referral link: <a href={link} className="font-semibold text-brand-800 underline">{link}</a></p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => void copy()} className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-brand-700"><Copy size={15} aria-hidden="true" /> Copy link</button>
        {canShare && <button type="button" onClick={() => void share()} className="inline-flex items-center gap-2 rounded-lg border border-navy/20 px-4 py-2.5 text-sm font-bold hover:bg-ivory"><Share2 size={15} aria-hidden="true" /> Share</button>}
      </div>
      <p role="status" className="mt-2 text-sm text-brand-800">{status}</p>
      <p className="text-xs text-slate-600">Share only with people you know. You cannot refer yourself.</p>
    </section>
  );
}
