"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { CheckIcon, CopyIcon } from "@/components/icons";

type State =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "done"; rows: number; columns: number }
  | { kind: "manual"; text: string }
  | { kind: "error"; message: string };

/** The export form: builds the list from the ticked choices and copies it to the clipboard instead of downloading a file. */
export function CopyExportForm({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ kind: "idle" });

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const params = new URLSearchParams();
    for (const [k, v] of fd) if (typeof v === "string" && v) params.append(k, v);
    const columns = fd.getAll("col").length + 1;
    setState({ kind: "busy" });

    let rows = 0;
    const text = fetch(`/api/members-export?${params}`, { cache: "no-store" }).then(async (r) => {
      if (!r.ok) throw new Error(r.status === 401 ? "You're signed out. Log in again and retry." : "Couldn't make the list. Try again.");
      rows = Number(r.headers.get("X-Rows") ?? 0);
      return r.text();
    });
    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        // Handing the clipboard the request itself keeps the permission from the tap on iPhone,
        // which a copy after waiting for the server would lose.
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((t) => new Blob([t], { type: "text/plain" })) })]);
      } else {
        await navigator.clipboard.writeText(await text);
      }
      setState({ kind: "done", rows, columns });
    } catch {
      let t: string;
      try {
        t = await text;
      } catch (err) {
        setState({ kind: "error", message: err instanceof Error ? err.message : "Couldn't make the list. Try again." });
        return;
      }
      try {
        await navigator.clipboard.writeText(t);
        setState({ kind: "done", rows, columns });
      } catch {
        // No clipboard access here: show the list to copy by hand.
        setState({ kind: "manual", text: t });
      }
    }
  }

  return (
    <form onSubmit={onSubmit} onChange={() => state.kind !== "busy" && setState({ kind: "idle" })} className="space-y-5">
      {children}
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn btn-primary" disabled={state.kind === "busy"}>
          <CopyIcon /> {state.kind === "busy" ? "Copying…" : "Copy to clipboard"}
        </button>
        {state.kind === "done" && (
          <span className="flex items-center gap-1.5 text-sm font-medium text-emerald-700">
            <CheckIcon width={18} height={18} /> Copied {state.rows} {state.rows === 1 ? "student" : "students"} × {state.columns} columns. Paste it into a sheet.
          </span>
        )}
        {state.kind === "error" && <span className="text-sm font-medium text-rose-600">{state.message}</span>}
      </div>
      {state.kind === "manual" && (
        <div>
          <p className="mb-1 text-sm text-slate-600">This browser doesn&apos;t allow copying from here. Select all of this and copy it:</p>
          <textarea readOnly value={state.text} rows={8} className="input font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
        </div>
      )}
    </form>
  );
}
