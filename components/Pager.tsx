"use client";

import { useState } from "react";

export type PageInfo = { page: number; pageSize: number; pages: number; total: number };

const button = "rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50";

/** Renders nothing when the server did not page the list (SQLite mode). */
export default function Pager({ info, onPage, label }: { info?: PageInfo | null; onPage: (page: number) => void; label: string }) {
  if (!info) return null;
  const first = info.total === 0 ? 0 : (info.page - 1) * info.pageSize + 1;
  const last = Math.min(info.page * info.pageSize, info.total);
  return (
    <nav aria-label={`${label} pages`} className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm text-slate-600">
      <span>Showing {first}–{Math.max(last, 0)} of {info.total} · page {info.page} of {info.pages}</span>
      <span className="flex gap-2">
        <button type="button" disabled={info.page <= 1} onClick={() => onPage(info.page - 1)} className={button}>Previous</button>
        <button type="button" disabled={info.page >= info.pages} onClick={() => onPage(info.page + 1)} className={button}>Next</button>
      </span>
    </nav>
  );
}

export function SearchBox({ label, onSearch }: { label: string; onSearch: (value: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <form onSubmit={(event) => { event.preventDefault(); onSearch(value.trim()); }} className="flex flex-wrap items-end gap-2">
      <label className="min-w-0 max-w-md flex-1 basis-60 text-sm font-semibold text-slate-700">{label}
        <input type="search" maxLength={100} value={value} onChange={(event) => setValue(event.target.value)} className="mt-1 block h-10 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal" />
      </label>
      <button className={`${button} h-10`}>Search</button>
    </form>
  );
}
