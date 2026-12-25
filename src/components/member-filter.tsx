import type { MemberFilter } from "@/lib/member-filter";
import { EXTRA_TEAMS, MACHINES, MACHINE_LEVELS, SUBTEAMS } from "@/lib/members";

/** The form a MemberFilterFields sits in. Phones: search on its own row, then two controls per row. */
export const FILTER_FORM_CLASS = "grid grid-cols-2 gap-2 sm:flex sm:flex-wrap";

/** Search, team, machine and who, for a list of members (lib/member-filter.ts). Goes inside a GET form. */
export function MemberFilterFields({ value: f, people }: { value: MemberFilter; people: { value: string; label: string }[] }) {
  return (
    <>
      <input name="q" defaultValue={f.q} placeholder="Search name, email, phone" className="input col-span-2 sm:max-w-xs sm:flex-1" aria-label="Search" />
      <select name="subteam" defaultValue={f.subteam} className="input sm:w-auto" aria-label="Team">
        <option value="">All teams</option>
        <optgroup label="Subteams">
          {SUBTEAMS.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </optgroup>
        <optgroup label="Also on">
          {EXTRA_TEAMS.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </optgroup>
      </select>
      <select name="tag" defaultValue={f.tag} className="input sm:w-auto" aria-label="Machine">
        <option value="">All machines</option>
        {MACHINES.map((machine) => (
          <optgroup key={machine} label={machine}>
            {Object.entries(MACHINE_LEVELS).map(([level, label]) => (
              <option key={level} value={`${machine}:${level}`}>
                {machine} {label}
                {level === "capable" ? " (and guides)" : ""}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <select name="filter" defaultValue={f.filter} className="input sm:w-auto" aria-label="Who">
        {people.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </>
  );
}
