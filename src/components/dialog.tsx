"use client";

import type { ReactNode } from "react";
import { XIcon } from "./icons";

/** A pop-up window, opened by any DialogButton with its id. Closes with the ✕, Escape or a tap outside it. */
export function Dialog({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <dialog
      id={id}
      aria-label={label}
      onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}
      className="card m-auto max-h-[85dvh] w-[min(28rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain p-0 text-slate-900 shadow-xl backdrop:bg-black/50"
    >
      <div className="relative p-5">
        <button
          type="button"
          className="absolute top-3 right-3 rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          aria-label="Close"
          onClick={(e) => e.currentTarget.closest("dialog")?.close()}
        >
          <XIcon width={18} height={18} />
        </button>
        {children}
      </div>
    </dialog>
  );
}

export function DialogButton({ dialog, children, className }: { dialog: string; children: ReactNode; className?: string }) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      className={className}
      onClick={() => {
        const el = document.getElementById(dialog);
        if (el instanceof HTMLDialogElement && !el.open) el.showModal();
      }}
    >
      {children}
    </button>
  );
}
