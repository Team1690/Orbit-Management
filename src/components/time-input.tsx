"use client";

import { useEffect, useRef, useState } from "react";

// A 24-hour time picker that submits "HH:MM" under `name`, like <input type="time">. The browser's own
// time input follows the phone's 12/24-hour setting and can show AM/PM, so this uses an hour list
// (00–23) and a minute list instead.

/**
 * These inputs hold their value in React state, which a form's reset (after saving) doesn't touch: the lists would
 * show empty while the state still has the old value. `onReset` puts the state back, in the render after the reset,
 * so to the values just saved and not the ones before. The returned version goes in the controls' keys, so they're
 * drawn again from the state.
 */
export function useFormReset<T extends HTMLElement>(onReset: () => void) {
  const ref = useRef<T>(null);
  const [version, setVersion] = useState(0);
  const [done, setDone] = useState(0);
  if (done !== version) {
    setDone(version);
    onReset();
  }
  useEffect(() => {
    const form = ref.current?.closest("form");
    const listener = (e: Event) => {
      if (!e.defaultPrevented) setVersion((v) => v + 1);
    };
    form?.addEventListener("reset", listener);
    return () => form?.removeEventListener("reset", listener);
  }, []);
  return { ref, version };
}

const HOURS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, "0"));

export function TimeInput({
  name,
  defaultValue = "",
  required = false,
  step = 5,
  compact = false,
  "aria-label": label,
}: {
  name: string;
  defaultValue?: string;
  required?: boolean;
  /** Minutes between choices: 5 for meeting times, 1 for exact check-in times. */
  step?: number;
  /** Smaller lists for tight rows. */
  compact?: boolean;
  "aria-label"?: string;
}) {
  const [h0 = "", m0 = ""] = defaultValue ? defaultValue.split(":") : [];
  const [hour, setHour] = useState(h0);
  const [minute, setMinute] = useState(m0);
  const { ref, version } = useFormReset<HTMLSpanElement>(() => {
    setHour(h0);
    setMinute(m0);
  });
  // Every `step` minutes, plus the saved minute when it falls between (a check-in at 15:47).
  const minutes = [...new Set([...Array.from({ length: 60 / step }, (_, i) => String(i * step).padStart(2, "0")), ...(m0 ? [m0] : [])])].sort();
  const cls = compact ? "input w-auto px-1.5 py-1 text-xs" : "input w-auto px-2";

  return (
    <span ref={ref} className="inline-flex items-center gap-1" role="group" aria-label={label}>
      <select
        key={`hour-${version}`}
        value={hour}
        onChange={(e) => {
          setHour(e.target.value);
          if (e.target.value && !minute) setMinute("00");
        }}
        required={required}
        className={cls}
        aria-label={label ? `${label}: hour` : "Hour"}
      >
        <option value="">--</option>
        {HOURS.map((h) => (
          <option key={h}>{h}</option>
        ))}
      </select>
      <span className="text-slate-500">:</span>
      <select
        key={`minute-${version}`}
        value={minute}
        onChange={(e) => setMinute(e.target.value)}
        required={required || !!hour}
        className={cls}
        aria-label={label ? `${label}: minutes` : "Minutes"}
      >
        <option value="">--</option>
        {minutes.map((m) => (
          <option key={m}>{m}</option>
        ))}
      </select>
      <input type="hidden" name={name} value={hour && minute ? `${hour}:${minute}` : ""} />
    </span>
  );
}

/**
 * When a mentor leaves: a time, or "Until close" (submits `until_close` instead; the end of that day's
 * last meeting). Has its own label, since a checkbox can't sit inside a Field's.
 */
export function LeaveInput({
  defaultValue = "",
  defaultUntilClose = false,
  compact = false,
  className = "",
}: {
  defaultValue?: string;
  defaultUntilClose?: boolean;
  compact?: boolean;
  className?: string;
}) {
  const [untilClose, setUntilClose] = useState(defaultUntilClose);
  const { ref, version } = useFormReset<HTMLDivElement>(() => setUntilClose(defaultUntilClose));
  return (
    <div ref={ref} className={className} role="group" aria-label="Leave">
      {!compact && <span className="label">Leave</span>}
      <span className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 ${compact ? "text-xs" : "min-h-10 text-sm"}`}>
        {!untilClose && <TimeInput name="end_time" defaultValue={defaultUntilClose ? "" : defaultValue} required compact={compact} aria-label="Leave" />}
        <label className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap">
          <input
            key={version}
            type="checkbox"
            name="until_close"
            checked={untilClose}
            onChange={(e) => setUntilClose(e.target.checked)}
            className={compact ? "size-3.5 accent-brand-600" : "size-4 accent-brand-600"}
          />
          Until close
        </label>
      </span>
    </div>
  );
}
