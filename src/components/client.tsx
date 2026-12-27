"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import type { FormState } from "@/lib/forms";

/** React resets a form after its action, also when the action returned an error: by then the form carries data-keep. */
const blockReset = (e: Event) => {
  if (e.currentTarget instanceof HTMLFormElement && e.currentTarget.dataset.keep !== undefined) e.preventDefault();
};
/** The ref of a form that keeps what was typed while it has data-keep. A stable one, so the listener is there when the reset comes. */
export function keepValues(form: HTMLFormElement | null) {
  form?.addEventListener("reset", blockReset);
  return () => form?.removeEventListener("reset", blockReset);
}

/**
 * A form bound to a Server Action that returns FormState; shows its error/success message.
 * After an error, what was typed stays, so only the mistake needs fixing. After saving, the form goes back to
 * its defaults, unless `keep` (long forms) keeps what was typed then too.
 */
export function ActionForm({
  action,
  children,
  className,
  keep = false,
}: {
  action: (state: FormState, formData: FormData) => Promise<FormState>;
  children: ReactNode;
  className?: string;
  keep?: boolean;
}) {
  const [state, formAction] = useActionState(action, undefined);
  return (
    <form ref={keepValues} data-keep={keep || state?.error ? "" : undefined} action={formAction} className={className}>
      {children}
      {state?.error && <p className="mt-2 text-sm font-medium text-rose-600">{state.error}</p>}
      {state?.message && <p className="mt-2 text-sm font-medium text-emerald-700">{state.message}</p>}
      {state?.link && <CopyField value={state.link} />}
      {state?.links && state.links.length > 0 && (
        <div className="mt-3 space-y-2">
          {state.links.map((l) => (
            <div key={l.value}>
              <div className="text-xs font-medium text-slate-600">{l.label}</div>
              <CopyField value={l.value} />
            </div>
          ))}
        </div>
      )}
    </form>
  );
}

export function SubmitButton({
  children,
  className = "btn btn-primary",
  pendingText,
  title,
  pressed,
}: {
  children: ReactNode;
  className?: string;
  pendingText?: string;
  title?: string;
  /** For a button that turns something on and off: whether it's on. */
  pressed?: boolean;
}) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={className} disabled={pending} title={title} aria-pressed={pressed}>
      {pending && pendingText ? pendingText : children}
    </button>
  );
}

/** A submit button that asks for confirmation first. */
export function ConfirmButton({ children, message, className = "btn btn-secondary btn-sm" }: { children: ReactNode; message: string; className?: string }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className={className}
      disabled={pending}
      onClick={(e) => {
        if (!confirm(message)) e.preventDefault();
      }}
    >
      {children}
    </button>
  );
}

export function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-2 flex items-center gap-2">
      <input readOnly value={value} className="input font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
      <button
        type="button"
        className="btn btn-secondary btn-sm shrink-0"
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

export function CopyButton({ value, children, className = "btn btn-secondary btn-sm" }: { value: string; children: ReactNode; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        await navigator.clipboard.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? "Copied!" : children}
    </button>
  );
}

/** Opens the phone's share menu with a link; copies it where there's none. */
export function ShareButton({ url, title }: { url: string; title: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-primary btn-sm"
      onClick={async () => {
        // Closing the share menu without picking anything is an error too.
        if (typeof navigator.share === "function") return void navigator.share({ title, url }).catch(() => {});
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? "Copied" : "Share"}
    </button>
  );
}

/** Re-renders the page's server data every `seconds` while the tab is visible. */
export function AutoRefresh({ seconds = 20 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, seconds * 1000);
    const onVisible = () => document.visibilityState === "visible" && router.refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [router, seconds]);
  return null;
}

/** A <select> that submits its form as soon as it changes. */
export function AutoSubmitSelect(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} onChange={(e) => e.currentTarget.form?.requestSubmit()} />;
}

/** Shows `children` only after the toggle is clicked. */
export function Reveal({ label, children, className = "btn btn-secondary btn-sm" }: { label: ReactNode; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  if (open) return <>{children}</>;
  return (
    <button type="button" className={className} onClick={() => setOpen(true)}>
      {label}
    </button>
  );
}
