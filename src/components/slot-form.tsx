"use client";

import { useRef, useState } from "react";
import { addScheduleRule } from "@/actions/meetings";
import { AudiencePicker } from "@/components/audience-picker";
import { ActionForm, SubmitButton } from "@/components/client";
import { ClosedField } from "@/components/closed-field";
import { TimeInput, useFormReset } from "@/components/time-input";
import { Field } from "@/components/ui";
import { DEFAULT_TITLE } from "@/lib/meeting-title";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type When = "all" | "in_season" | "off_season" | "daily";

/** Adds a slot to the schedule: weekly, or every day between two dates. `date`: the first day to start with. */
export function SlotForm({ students, daily = false, date, today }: { students: { id: number; name: string }[]; daily?: boolean; date: string; today: string }) {
  const initial: When = daily ? "daily" : "all";
  const [when, setWhen] = useState<When>(initial);
  const { ref, version } = useFormReset<HTMLDivElement>(() => setWhen(initial));
  const last = useRef<HTMLInputElement>(null);
  return (
    <ActionForm action={addScheduleRule} className="grid grid-cols-2 gap-3">
      <div ref={ref} className="col-span-2">
        <Field
          label="Repeats"
          hint={
            when === "daily"
              ? "One meeting every day, from the first day to the last. They work like weekly meetings, and you can delete or change single days afterwards."
              : "In-season dates come from Settings → Seasons. Any date outside an in-season period counts as off-season."
          }
        >
          <select key={version} name="applies" className="input" value={when} onChange={(e) => setWhen(e.target.value as When)}>
            <option value="all">Every week</option>
            <option value="in_season">Every week, in-season only</option>
            <option value="off_season">Every week, off-season only</option>
            <option value="daily">Every day between two dates</option>
          </select>
        </Field>
      </div>
      {when === "daily" ? (
        <>
          <Field label="First day">
            <input
              name="start_date"
              type="date"
              min={today}
              defaultValue={date}
              required
              className="input"
              onChange={(e) => {
                // The last day can't be before it. Half-typed years (0002) don't count.
                if (last.current && e.target.value > "2000" && last.current.value && last.current.value < e.target.value) last.current.value = e.target.value;
              }}
            />
          </Field>
          <Field label="Last day">
            <input ref={last} name="end_date" type="date" min={today} required className="input" />
          </Field>
        </>
      ) : (
        <Field label="Day" className="col-span-2">
          <select name="weekday" className="input" defaultValue="0">
            {DAYS.map((d, i) => (
              <option key={d} value={i}>
                {d}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label="Start">
        <TimeInput name="start_time" defaultValue="16:00" required />
      </Field>
      <Field label="End">
        <TimeInput name="end_time" defaultValue="20:00" required />
      </Field>
      <Field label="Title" className="col-span-2" hint={`Leave it as "${DEFAULT_TITLE}" to name open meetings after their season week. Any other title stays.`}>
        <input name="title" defaultValue={DEFAULT_TITLE} className="input" />
      </Field>
      <Field label="Reminder (hours before)" className="col-span-2" hint="Notifies everyone invited, except those who said they can't come. Leave empty for no reminder.">
        <input name="reminder_hours" type="number" min={1} max={168} placeholder="e.g. 2" className="input" />
      </Field>
      <ClosedField kind="slot" className="col-span-2" />
      <label className="col-span-2 flex items-start gap-2 text-sm">
        <input type="checkbox" name="rides" className="mt-0.5 size-4" />
        <span>
          Rides home
          <span className="block text-xs text-slate-500">
            Students sign up in the Rides tab for how they&apos;re getting home: driving, a seat in someone&apos;s car, a bus or the waiting list for their area.
          </span>
        </span>
      </label>
      <AudiencePicker students={students} selected={null} week={when === "in_season" || when === "daily"} className="col-span-2" />
      <div className="col-span-2">
        <SubmitButton className="btn btn-secondary w-full" pendingText="Adding…">
          {when === "daily" ? "Add daily meeting" : "Add weekly slot"}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
