"use client";

import { useRef } from "react";
import { addSeasonWeek, updateSeasonWeek } from "@/actions/season-weeks";
import { ActionForm, SubmitButton } from "@/components/client";
import { CHIP_CLASS, Field } from "@/components/ui";
import type { SeasonWeek } from "@/lib/season-weeks";
import { EXTRA_TEAMS, SUBTEAMS } from "@/lib/teams";
import { addDays } from "@/lib/timeutil";

const DAY = 86_400_000;

/** Adds a season week, or changes one. Moving the first day moves the last one with it, so a week stays a week. */
export function SeasonWeekForm({ week, start, end }: { week?: SeasonWeek; start: string; end: string }) {
  const first = useRef<HTMLInputElement>(null);
  const last = useRef<HTMLInputElement>(null);
  /** Days between the two, from before the first one moved. */
  const length = useRef<number | null>(null);
  const measure = () => {
    const days = (Date.parse(last.current!.value) - Date.parse(first.current!.value)) / DAY;
    length.current = days >= 0 ? days : 6;
  };
  return (
    <ActionForm action={week ? updateSeasonWeek.bind(null, week.id) : addSeasonWeek} className="grid grid-cols-2 gap-3">
      <Field label="Name" className="col-span-2">
        <input name="name" defaultValue={week?.name ?? ""} maxLength={40} required placeholder="e.g. Prototype week" dir="auto" className="input" />
      </Field>
      <Field label="First day">
        <input
          ref={first}
          name="start_date"
          type="date"
          defaultValue={start}
          required
          className="input"
          onFocus={measure}
          onChange={(e) => {
            // While a date is being typed the field is empty or has a year like 0002: only follow real dates.
            if (e.target.value > "2000") last.current!.value = addDays(e.target.value, length.current ?? 6);
          }}
        />
      </Field>
      <Field label="Last day">
        <input ref={last} name="end_date" type="date" defaultValue={end} required className="input" />
      </Field>
      <fieldset className="col-span-2">
        <legend className="label">Main subteam(s) of the week</legend>
        <div className="flex flex-wrap gap-2">
          {[...SUBTEAMS, ...EXTRA_TEAMS].map((team) => (
            <label key={team} className={CHIP_CLASS}>
              <input type="checkbox" name="team" value={team} defaultChecked={week?.teams.includes(team)} className="size-4 accent-brand-600" />
              {team}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="col-span-2">
        <SubmitButton className="btn btn-primary w-full" pendingText="Saving…">
          {week ? "Save" : "Add season week"}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
