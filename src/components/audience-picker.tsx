import { WEEK_SUBTEAMS, type Audience } from "@/lib/audience";
import type { Member } from "@/lib/members";
import { EXTRA_TEAMS, SUBTEAMS } from "@/lib/teams";
import { CHIP_CLASS as chip } from "./ui";

/**
 * "Who needs to come": teams and/or specific people; nothing ticked means the whole team.
 * One-off meetings pass `mentors`: each team shows how many mentors come with it, and they can be picked
 * by name. Weekly ones don't: mentors come to those by the visits they plan (mentors.ts).
 * `allowNone` (one-off meetings) adds "Only volunteers": nobody is expected but the volunteers.
 * `week` (in-season and daily slots, and their meetings) adds "Subteam(s) of the week".
 */
export function AudiencePicker({
  students,
  mentors,
  selected,
  allowNone = false,
  week = false,
  className = "",
}: {
  students: { id: number; name: string }[];
  mentors?: Pick<Member, "id" | "name" | "subteams" | "teams">[];
  selected: Audience | null;
  allowNone?: boolean;
  week?: boolean;
  className?: string;
}) {
  const people = selected?.members.length ?? 0;
  // The week's subteams are in `teams` too, but weren't ticked themselves.
  const teams = selected?.week ? selected.also! : (selected?.teams ?? []);
  const none = !!selected && !selected.week && !selected.teams.length && !selected.members.length;
  const mentorsOf = (team: string) => (mentors ?? []).filter((m) => m.subteams.includes(team) || m.teams.includes(team));
  const person = (p: { id: number; name: string }, detail = "") => (
    <label key={p.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-sm hover:bg-slate-50">
      <input type="checkbox" name="aud_member" value={p.id} defaultChecked={selected?.members.includes(p.id)} className="size-4 shrink-0 accent-brand-600" />
      <span>
        {p.name}
        {detail && <span className="block text-xs text-slate-500">{detail}</span>}
      </span>
    </label>
  );
  return (
    <fieldset className={className}>
      <legend className="label">Who needs to come</legend>
      <p className="mb-2 text-xs text-slate-500">
        {mentors
          ? "Leave everything unticked for the whole team, mentors included. A team's mentors are invited with it. Only the people picked get the RSVP and count for attendance."
          : "Leave everything unticked for the whole team. Only the people picked get the RSVP and count for attendance. Mentors come by the visits they plan in the Calendar."}
      </p>
      <div className="flex flex-wrap gap-2">
        {week && (
          <label className={chip}>
            <input type="checkbox" name="aud_week" defaultChecked={selected?.week} className="size-4 accent-brand-600" />
            {WEEK_SUBTEAMS}
          </label>
        )}
        {[...SUBTEAMS, ...EXTRA_TEAMS].map((team) => {
          const its = mentorsOf(team);
          return (
            <label key={team} className={chip} title={its.length ? `With ${its.map((m) => m.name).join(", ")}` : undefined}>
              <input type="checkbox" name="aud_team" value={team} defaultChecked={teams.includes(team)} className="size-4 accent-brand-600" />
              {team}
              {its.length > 0 && (
                <span className="text-xs text-violet-700">
                  +{its.length} mentor{its.length === 1 ? "" : "s"}
                </span>
              )}
            </label>
          );
        })}
        {allowNone && (
          <label className={chip} title="Nobody is expected except the people who volunteer.">
            <input type="checkbox" name="aud_none" defaultChecked={none} className="size-4 accent-brand-600" />
            Only volunteers
          </label>
        )}
      </div>
      {week && (
        <p className="mt-2 text-xs text-slate-500">
          <strong>{WEEK_SUBTEAMS}</strong>: the main subteams of the season week the meeting is in (set in the Calendar), students and mentors. There&apos;s no
          meeting on days without one.
        </p>
      )}
      <details className="mt-2" open={people > 0}>
        <summary className="cursor-pointer text-sm font-medium text-brand-700">Specific people{people ? ` (${people})` : ""}</summary>
        <div className="mt-2 max-h-72 overflow-y-auto rounded-xl border border-slate-200 p-2">
          {!!mentors?.length && (
            <>
              <p className="px-2 pt-1 text-xs font-semibold text-violet-700">Mentors</p>
              <div className="mb-2 grid gap-1 sm:grid-cols-2">{mentors.map((m) => person(m, [...m.subteams, ...m.teams].join(", ")))}</div>
              <p className="px-2 pt-1 text-xs font-semibold text-slate-500">Students</p>
            </>
          )}
          <div className="grid gap-1 sm:grid-cols-2">{students.map((s) => person(s))}</div>
        </div>
      </details>
    </fieldset>
  );
}
