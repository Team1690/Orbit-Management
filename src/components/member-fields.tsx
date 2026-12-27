import { Badge, Field } from "./ui";
import { EXTRA_TEAMS, MACHINES, MACHINE_LEVELS, SCHOOL_SUBJECTS, SUBTEAMS, machineTagLabel, type MachineTag } from "@/lib/members";

export function SubteamSelect({ defaultValue, required }: { defaultValue?: string | null; required?: boolean }) {
  return (
    <Field label="Subteam">
      <select name="subteam" defaultValue={defaultValue ?? ""} required={required} className="input">
        <option value="">—</option>
        {SUBTEAMS.map((s) => (
          <option key={s}>{s}</option>
        ))}
      </select>
    </Field>
  );
}

/** A mentor's main subteams: several can be ticked. `subteams_form` tells the server which field to read. */
export function SubteamCheckboxes({ selected = [], className = "" }: { selected?: string[]; className?: string }) {
  return (
    <fieldset className={className}>
      <legend className="label">Subteams</legend>
      <input type="hidden" name="subteams_form" value="1" />
      <div className="flex flex-wrap gap-2">
        {SUBTEAMS.map((s) => (
          <label
            key={s}
            className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-300 px-3 py-2 text-sm has-[:checked]:border-brand-500 has-[:checked]:bg-brand-50 has-[:checked]:text-brand-800"
          >
            <input type="checkbox" name="subteams" value={s} defaultChecked={selected.includes(s)} className="size-4 accent-brand-600" />
            {s}
          </label>
        ))}
      </div>
      <p className="mt-1 text-xs text-slate-500">Mentors can be in several subteams.</p>
    </fieldset>
  );
}

export function TeamCheckboxes({ selected = [], className = "" }: { selected?: string[]; className?: string }) {
  return (
    <fieldset className={className}>
      <legend className="label">Also on these teams</legend>
      <div className="flex flex-wrap gap-2">
        {EXTRA_TEAMS.map((team) => (
          <label
            key={team}
            className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-300 px-3 py-2 text-sm has-[:checked]:border-brand-500 has-[:checked]:bg-brand-50 has-[:checked]:text-brand-800"
          >
            <input type="checkbox" name="teams" value={team} defaultChecked={selected.includes(team)} className="size-4 accent-brand-600" />
            {team}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** One row per machine: not tagged, Capable or Guide. `machines_form` tells the server the form has them. */
export function MachineTagFields({ selected = [], className = "" }: { selected?: MachineTag[]; className?: string }) {
  const choices: [string, string][] = [["", "No"], ...Object.entries(MACHINE_LEVELS)];
  return (
    <fieldset className={className}>
      <legend className="label">Machines</legend>
      <input type="hidden" name="machines_form" value="1" />
      <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
        {MACHINES.map((machine) => {
          const current = selected.find((t) => t.machine === machine)?.level ?? "";
          return (
            <div key={machine} role="radiogroup" aria-label={machine} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span className="text-sm font-medium text-slate-800">{machine}</span>
              <span className="flex gap-1.5">
                {choices.map(([value, label]) => (
                  <label
                    key={value}
                    className="cursor-pointer rounded-lg border border-slate-300 px-2.5 py-1 text-sm text-slate-700 has-[:checked]:border-brand-500 has-[:checked]:bg-brand-50 has-[:checked]:font-medium has-[:checked]:text-brand-800 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-500"
                  >
                    <input type="radio" name={`machine:${machine}`} value={value} defaultChecked={current === value} className="sr-only" />
                    {label}
                  </label>
                ))}
              </span>
            </div>
          );
        })}
      </div>
      <p className="mt-1 text-xs text-slate-500">Capable: can use the machine. Guide: can also teach others to use it.</p>
    </fieldset>
  );
}

/** A member's machine tags as badges: guides green, capable gray. */
export function MachineBadges({ tags }: { tags: MachineTag[] }) {
  return tags.map((t) => (
    <Badge key={t.machine} tone={t.level === "guide" ? "green" : "gray"}>
      {machineTagLabel(t)}
    </Badge>
  ));
}

export function SubjectInputs({
  subject1,
  subject2,
  optional,
  className = "",
}: {
  subject1?: string | null;
  subject2?: string | null;
  /** Says so in the labels, on a form where most fields are required. */
  optional?: boolean;
  className?: string;
}) {
  const suffix = optional ? " (optional)" : "";
  return (
    <div className={`grid gap-4 sm:grid-cols-2 ${className}`}>
      <Field label={`School subject 1${suffix}`} hint="The subjects (majors) chosen at school.">
        <input name="subject_1" list="school-subjects" defaultValue={subject1 ?? ""} className="input" placeholder="e.g. Physics" />
      </Field>
      <Field label={`School subject 2${suffix}`}>
        <input name="subject_2" list="school-subjects" defaultValue={subject2 ?? ""} className="input" placeholder="e.g. Computer Science" />
      </Field>
      <datalist id="school-subjects">
        {SCHOOL_SUBJECTS.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
    </div>
  );
}

/** "Physics · Computer Science", or null when neither is set. */
export function subjectsText(m: { subject_1: string | null; subject_2: string | null }) {
  return [m.subject_1, m.subject_2].filter(Boolean).join(" · ") || null;
}
