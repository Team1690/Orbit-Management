const HINTS = {
  "one-off":
    "Only the people invited see it. Unticked (the default), everyone sees it on their home screen and gets an FYI notification, quiet for those not invited.",
  slot: "Only the people invited see these meetings, and they aren't named after the season week. Unticked (the default), everyone sees them on their home screen and in the Calendar, without a notification.",
  weekly:
    "Only the people invited see it, and it isn't named after the season week. Unticked, everyone sees it on their home screen. Opening one that was closed sends everyone an FYI notification, quiet for those not invited.",
};

/** The "Closed meeting" checkbox of a one-off meeting, a slot of the schedule, or one weekly meeting. */
export function ClosedField({ kind, closed = false, className = "" }: { kind: keyof typeof HINTS; closed?: boolean; className?: string }) {
  return (
    <label className={`flex items-start gap-2 text-sm ${className}`}>
      <input type="checkbox" name="closed" defaultChecked={closed} className="mt-0.5 size-4" />
      <span>
        Closed meeting
        <span className="block text-xs text-slate-500">{HINTS[kind]}</span>
      </span>
    </label>
  );
}
