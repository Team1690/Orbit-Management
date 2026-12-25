import { EXTRA_TEAMS, SUBTEAMS } from "@/lib/members";
import { MENTOR_SLOT } from "@/lib/volunteers";

// The "Ask for volunteers" part of a one-off meeting's form: how many mentors, and rows of "how many
// students, from which team" (read by readVolunteerRequest in actions/meetings.ts, each a vol_count with
// its vol_team). Empty rows are ignored.

export function VolunteerFields({
  slots = [],
  reaskHours = 24,
  className = "",
}: {
  slots?: { team: string | null; wanted: number }[];
  reaskHours?: number | null;
  className?: string;
}) {
  const mentors = slots.find((s) => s.team === MENTOR_SLOT)?.wanted;
  const students = slots.filter((s) => s.team !== MENTOR_SLOT);
  const rows = [...students, ...Array.from({ length: Math.max(1, 3 - students.length) }, () => ({ team: null, wanted: 0 }))];
  const count = { name: "vol_count", type: "number", min: 1, max: 100, placeholder: "0", className: "input w-20 shrink-0" };
  return (
    <fieldset className={className}>
      <legend className="label">Ask for volunteers</legend>
      <p className="mb-2 text-xs text-slate-500">
        People who aren&apos;t invited above see the request on their home screen and get a notification. They can only say yes; volunteers are
        then expected like everyone invited and get the meeting&apos;s reminder.
      </p>
      <div className="space-y-3 rounded-xl border border-slate-200 p-3">
        <label className="flex items-center gap-2 text-sm">
          <input {...count} defaultValue={mentors ?? ""} aria-label="How many mentor volunteers" />
          <input type="hidden" name="vol_team" value={MENTOR_SLOT} />
          <span>
            Mentor volunteers
            <span className="block text-xs text-slate-500">Any mentor or lead mentor who isn&apos;t invited already.</span>
          </span>
        </label>
        <details open={students.length > 0}>
          <summary className="cursor-pointer text-sm font-medium text-brand-700">Student volunteers{students.length ? ` (${students.length})` : ""}</summary>
          <div className="mt-2 space-y-2">
            {rows.map((r, i) => (
              <div key={i} className="flex items-center gap-2">
                <input {...count} defaultValue={r.wanted || ""} aria-label={`Row ${i + 1}: how many`} />
                <span className="shrink-0 text-sm text-slate-500">from</span>
                <select name="vol_team" defaultValue={r.team ?? ""} className="input" aria-label={`Row ${i + 1}: from which team`}>
                  <option value="">Anyone on the team</option>
                  <optgroup label="Subteams">
                    {SUBTEAMS.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </optgroup>
                  <optgroup label="Teams">
                    {EXTRA_TEAMS.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </optgroup>
                </select>
              </div>
            ))}
          </div>
        </details>
        <label className="block">
          <span className="label">Ask again after (hours)</span>
          <input name="vol_reask_hours" type="number" min={1} max={336} defaultValue={reaskHours ?? ""} className="input w-28" />
          <span className="mt-1 block text-xs text-slate-500">
            If spots are still open this long after the first ask, everyone who can still volunteer is asked again. Leave empty to ask once.
          </span>
        </label>
      </div>
    </fieldset>
  );
}
