"use client";

import { useActionState, useState } from "react";
import { respondRsvp } from "@/actions/rsvp";
import { keepValues } from "@/components/client";
import { CheckIcon, ClockIcon, XIcon } from "@/components/icons";
import { LATE_BY_OPTIONS, lateByLabel } from "@/lib/late-by";

type Response = "yes" | "late" | "no";

const OPTIONS: { value: Response; label: string; icon: typeof CheckIcon; on: string }[] = [
  { value: "yes", label: "Coming", icon: CheckIcon, on: "border-emerald-500 bg-emerald-50 text-emerald-800" },
  { value: "late", label: "Late", icon: ClockIcon, on: "border-amber-500 bg-amber-50 text-amber-800" },
  { value: "no", label: "Can't come", icon: XIcon, on: "border-rose-500 bg-rose-50 text-rose-800" },
];

export function RsvpCard({
  meetingId,
  title,
  when,
  current,
  currentNote,
  currentLateBy,
  currentLeavingEarly,
  answerBy,
  closed,
}: {
  meetingId: number;
  title: string;
  when: string;
  current: Response | null;
  currentNote: string | null;
  currentLateBy: number | null;
  /** Their reason for leaving early, if they said so. */
  currentLeavingEarly: string | null;
  /** When answers close, e.g. "Today 10:00"; null when there's no deadline. */
  answerBy: string | null;
  /** Past the deadline: only "Coming" and "Late" can still switch, until the start. */
  closed: boolean;
}) {
  const [choice, setChoice] = useState<Response | null>(null);
  const [leaving, setLeaving] = useState(!!currentLeavingEarly);
  const [state, action, pending] = useActionState(async (prev: Awaited<ReturnType<typeof respondRsvp>>, fd: FormData) => {
    const result = await respondRsvp(prev, fd);
    if (!result?.error) setChoice(null);
    return result;
  }, undefined);
  const shown = choice ?? current;
  const locked = closed && (current === null || current === "no");
  const options = closed ? OPTIONS.filter((o) => o.value !== "no") : OPTIONS;

  return (
    <div className="card card-pad">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-xs font-semibold tracking-wide text-brand-600 uppercase">Will you come?</div>
          <div className="mt-0.5 font-semibold text-slate-900">{title}</div>
          <div className="text-sm text-slate-500">{when}</div>
          {answerBy && !closed && !current && <div className="text-xs font-medium text-amber-700">Answer by {answerBy}</div>}
        </div>
        {current && !choice && (
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">Answered</span>
        )}
      </div>

      {locked ? (
        <p className="mt-3 text-sm text-slate-600">
          {current === "no" ? "You said you can't come. " : "You didn't answer in time. "}
          Answers for this meeting are closed. Ask a captain to change yours.
        </p>
      ) : (
      <form ref={keepValues} data-keep={state?.error ? "" : undefined} action={action} className="mt-3">
        <input type="hidden" name="meeting_id" value={meetingId} />
        {closed && <p className="mb-2 text-xs text-slate-500">Answers are closed, but you can still switch between Coming and Late until the meeting starts.</p>}
        <div className={`grid gap-2 ${closed ? "grid-cols-2" : "grid-cols-3"}`}>
          {options.map((o) => {
            const Icon = o.icon;
            const selected = shown === o.value;
            return (
              <button
                key={o.value}
                type={o.value === "yes" ? "submit" : "button"}
                name={o.value === "yes" ? "response" : undefined}
                value={o.value === "yes" ? "yes" : undefined}
                disabled={pending}
                onClick={() => setChoice(o.value === "yes" ? null : o.value)}
                className={`flex flex-col items-center gap-1 rounded-xl border-2 px-2 py-2.5 text-sm font-semibold transition ${
                  selected ? o.on : "border-slate-200 text-slate-700 hover:border-slate-300"
                }`}
              >
                <Icon width={20} height={20} />
                {o.label}
              </button>
            );
          })}
        </div>

        {choice && choice !== "yes" && (
          <div className="mt-3 space-y-2">
            <input type="hidden" name="response" value={choice} />
            {choice === "late" && (
              <select
                name="late_by"
                required
                autoFocus
                defaultValue={current === "late" && currentLateBy ? String(currentLateBy) : ""}
                className="input"
                aria-label="How late will you be?"
              >
                <option value="" disabled>
                  How late will you be?
                </option>
                {LATE_BY_OPTIONS.map((min) => (
                  <option key={min} value={min}>
                    {lateByLabel(min)}
                  </option>
                ))}
              </select>
            )}
            <input
              name="note"
              required={choice === "no"}
              autoFocus={choice === "no"}
              defaultValue={current === choice ? (currentNote ?? "") : ""}
              maxLength={300}
              placeholder={choice === "late" ? "Anything to add? (optional)" : "Reason, e.g. exam tomorrow"}
              className="input"
            />
            <div className="flex gap-2">
              <button type="submit" className="btn btn-primary flex-1" disabled={pending}>
                Send to captains
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setChoice(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {choice !== "no" && (
          <div className="mt-3 rounded-xl border border-slate-200 p-3">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" name="leave_early" checked={leaving} onChange={(e) => setLeaving(e.target.checked)} className="size-4" />
              Leaving early
            </label>
            {leaving && (
              <input
                name="leave_note"
                required
                maxLength={200}
                defaultValue={currentLeavingEarly ?? ""}
                placeholder="Why, and when? e.g. bus at 19:00"
                className="input mt-2"
              />
            )}
            {/* Already answered Coming or Late: save just this change. */}
            {!choice && (current === "yes" || current === "late") && leaving !== !!currentLeavingEarly && (
              <>
                {current === "late" && currentLateBy && <input type="hidden" name="late_by" value={currentLateBy} />}
                {current === "late" && currentNote && <input type="hidden" name="note" value={currentNote} />}
                <button type="submit" name="response" value={current} className="btn btn-primary btn-sm mt-2" disabled={pending}>
                  Save
                </button>
              </>
            )}
            {!choice && (current === "yes" || current === "late") && leaving && leaving === !!currentLeavingEarly && (
              <button type="submit" name="response" value={current} className="btn btn-secondary btn-sm mt-2" disabled={pending}>
                Update reason
              </button>
            )}
          </div>
        )}
        {!choice && current === "late" && currentLateBy && (
          <p className="mt-2 text-xs text-slate-500">You&apos;ll be late: {lateByLabel(currentLateBy)}</p>
        )}
        {!choice && current && current !== "yes" && currentNote && (
          <p className="mt-2 text-xs text-slate-500">Your note: {currentNote}</p>
        )}
        {state?.error && <p className="mt-2 text-sm font-medium text-rose-600">{state.error}</p>}
      </form>
      )}
    </div>
  );
}
