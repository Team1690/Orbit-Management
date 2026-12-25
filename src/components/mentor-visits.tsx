import {
  addMentorSlot,
  addMentorVisit,
  changeMentorVisitDay,
  removeMentorChange,
  removeMentorSlot,
  skipMentorPeriodDay,
  skipMentorSlot,
  updateMentorSlot,
  updateMentorVisit,
} from "@/actions/mentors";
import { ActionForm, ConfirmButton, Reveal, SubmitButton } from "@/components/client";
import { LeaveInput, TimeInput } from "@/components/time-input";
import { Badge, Field } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { WEEKDAY_NAMES, type Meeting } from "@/lib/meetings";
import { MEETING_CANCELLED, UNTIL_CLOSE_END, rowTimes, staysUntilClose, visitDuring, visitTimes, type MentorSlot, type PlanEntry } from "@/lib/mentors";
import { weekdayOf } from "@/lib/timeutil";

// A mentor's own visits, marked and changed the same way in the Calendar, on the Mentors page and on a
// meeting's page.

/** Why a visit is off. */
export function skipLabel(e: Pick<PlanEntry, "away">) {
  return e.away === MEETING_CANCELLED ? MEETING_CANCELLED : e.away ? "Away" : "Can't come";
}

/** What kind of visit it is, and whether they can come. */
export function EntryBadges({ entry: e }: { entry: PlanEntry }) {
  return (
    <>
      {e.kind === "extra" && <Badge tone="blue">Extra visit</Badge>}
      {e.kind === "period" && <Badge tone="purple">Helping {e.team ?? "all subteams"}</Badge>}
      {e.skipped && <Badge tone="red">{skipLabel(e)}</Badge>}
    </>
  );
}

/** A visit's times and note in a tight row. */
function TimesRow({ entry }: { entry: PlanEntry }) {
  return (
    <>
      <TimeInput name="start_time" defaultValue={entry.start} required compact aria-label="Arrive" />
      <LeaveInput defaultValue={entry.end} defaultUntilClose={entry.untilClose} compact />
      <input name="note" defaultValue={entry.note ?? ""} maxLength={200} placeholder="Note" className="input w-36 py-1 text-xs" aria-label="Note" />
      <SubmitButton className="btn btn-secondary btn-sm">Save</SubmitButton>
    </>
  );
}

const EDIT_FORM = "flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-2";

/** Can't come / after all / edit / remove, for one of the viewer's own visits. */
export function EntryActions({ entry, date }: { entry: PlanEntry; date: string }) {
  if (entry.kind === "extra" && entry.changeId) {
    return (
      <div className="flex flex-wrap items-center justify-end gap-3">
        <Reveal label="Edit" className="text-xs font-medium text-brand-700 hover:underline">
          <ActionForm action={updateMentorVisit.bind(null, entry.changeId)} className={EDIT_FORM}>
            <input name="date" type="date" defaultValue={date} required className="input w-auto py-1 text-xs" aria-label="Date" />
            <TimesRow entry={entry} />
          </ActionForm>
        </Reveal>
        <form action={removeMentorChange}>
          <input type="hidden" name="id" value={entry.changeId} />
          <ConfirmButton message="Remove this visit?" className="text-xs font-medium text-rose-600 hover:underline">
            Remove
          </ConfirmButton>
        </form>
      </div>
    );
  }
  if (entry.skipped) {
    // Away, or the meeting's cancelled: removing the absence or restoring the meeting brings it back.
    if (entry.away !== null || !entry.changeId) return null;
    return (
      <form action={removeMentorChange}>
        <input type="hidden" name="id" value={entry.changeId} />
        <SubmitButton className="text-xs font-medium text-brand-700 hover:underline">I can come after all</SubmitButton>
      </form>
    );
  }
  if (!entry.slotId && !entry.periodId) return null;
  return (
    <div className="flex flex-wrap items-center justify-end gap-3">
      <Reveal label="Change this day" className="text-xs font-medium text-brand-700 hover:underline">
        <ActionForm action={changeMentorVisitDay.bind(null, date, entry.slotId, entry.periodId)} className={EDIT_FORM}>
          <TimesRow entry={entry} />
        </ActionForm>
      </Reveal>
      <form action={entry.slotId ? skipMentorSlot : skipMentorPeriodDay}>
        <input type="hidden" name={entry.slotId ? "slot_id" : "period_id"} value={(entry.slotId ?? entry.periodId)!} />
        <input type="hidden" name="date" value={date} />
        <SubmitButton className="text-xs font-medium text-rose-600 hover:underline">Can&apos;t come</SubmitButton>
      </form>
    </div>
  );
}

/** Marks a visit on a date (fixed, or picked in the form), once or every week. */
export function AddVisitForm({ date, minDate, start = "", button = "Add visit" }: { date?: string; minDate: string; start?: string; button?: string }) {
  return (
    <ActionForm action={addMentorVisit} className="grid grid-cols-2 gap-3">
      {date ? (
        <input type="hidden" name="date" value={date} />
      ) : (
        <Field label="Date" className="col-span-2">
          <input name="date" type="date" defaultValue={minDate} min={minDate} required className="input" />
        </Field>
      )}
      <Field label="Arrive">
        <TimeInput name="start_time" defaultValue={start} required />
      </Field>
      <LeaveInput />
      <Field label="Note (optional)" className="col-span-2">
        <input name="note" maxLength={200} placeholder="e.g. Helping with the swerve modules" className="input" />
      </Field>
      {date && (
        <label className="col-span-2 flex items-center gap-2 text-sm">
          <input type="checkbox" name="every_week" className="size-4 accent-brand-600" /> Every {WEEKDAY_NAMES[weekdayOf(date)]}, not just this one
        </label>
      )}
      <div className="col-span-2">
        <SubmitButton className="btn btn-primary w-full" pendingText="Saving…">
          {button}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

function SlotFields({ slot }: { slot?: MentorSlot }) {
  return (
    <>
      <Field label="Day" className="col-span-2">
        <select name="weekday" defaultValue={slot?.weekday ?? 0} className="input">
          {WEEKDAY_NAMES.map((d, i) => (
            <option key={d} value={i}>
              {d}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Arrive">
        <TimeInput name="start_time" defaultValue={slot?.start_time ?? ""} required />
      </Field>
      <LeaveInput defaultValue={slot?.end_time === UNTIL_CLOSE_END ? "" : slot?.end_time} defaultUntilClose={!!slot?.until_close} />
      <Field label="Note (optional)" className="col-span-2">
        <input name="note" defaultValue={slot?.note ?? ""} maxLength={200} placeholder="e.g. Helping with the swerve modules" className="input" />
      </Field>
    </>
  );
}

/** The viewer's weekly times, each with Edit and Remove, and a form to add one. */
export function WeeklyTimes({ slots }: { slots: MentorSlot[] }) {
  return (
    <>
      {slots.length > 0 && (
        <ul className="mb-4 divide-y divide-slate-100 rounded-xl border border-slate-200">
          {slots.map((s) => (
            <li key={s.id} className="px-3 py-2 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0">
                  <span className="font-medium">{WEEKDAY_NAMES[s.weekday]}</span> {rowTimes(s)}
                  {s.note && <span className="block text-xs text-slate-500">{s.note}</span>}
                </span>
                <form action={removeMentorSlot}>
                  <input type="hidden" name="id" value={s.id} />
                  <ConfirmButton message="Remove this weekly time?" className="text-xs font-medium text-rose-600 hover:underline">
                    Remove
                  </ConfirmButton>
                </form>
              </div>
              <Reveal label="Edit" className="mt-1 text-xs font-medium text-brand-700 hover:underline">
                <ActionForm action={updateMentorSlot.bind(null, s.id)} className="mt-2 grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-3">
                  <SlotFields slot={s} />
                  <div className="col-span-2">
                    <SubmitButton className="btn btn-secondary btn-sm">Save</SubmitButton>
                  </div>
                </ActionForm>
              </Reveal>
            </li>
          ))}
        </ul>
      )}
      <ActionForm action={addMentorSlot} className="grid grid-cols-2 gap-3">
        <SlotFields />
        <div className="col-span-2">
          <SubmitButton pendingText="Saving…">Add weekly time</SubmitButton>
        </div>
      </ActionForm>
    </>
  );
}

/** A weekly meeting, as a mentor sees it: their visit during it, or the form to mark one. */
export function MyVisitAt({ meeting: m, entries, today }: { meeting: Meeting; entries: PlanEntry[]; today: string }) {
  const during = entries.filter((e) => visitDuring(e, m));
  const coming = during.some((e) => !e.skipped);
  const past = m.date < today;
  return (
    <div className="mt-3 rounded-xl border border-violet-200 bg-violet-50/50 p-3">
      <div className="mb-1.5 text-xs font-semibold tracking-wide text-violet-700 uppercase">My visit</div>
      {during.length > 0 && (
        <ul className="space-y-2">
          {during.map((e) => (
            <li key={e.key} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="flex flex-wrap items-center gap-1.5">
                <span className={`font-medium tabular-nums ${e.skipped ? "text-slate-400 line-through" : ""}`}>{visitTimes(e)}</span>
                <EntryBadges entry={e} />
                {!e.skipped && staysUntilClose(e, m) && !e.untilClose && <Badge tone="green">Until close</Badge>}
                {e.note && <span className="text-xs text-slate-500">{e.note}</span>}
              </span>
              {!past && <EntryActions entry={e} date={m.date} />}
            </li>
          ))}
        </ul>
      )}
      {!coming && past && during.length === 0 && <p className="text-sm text-slate-500">You had no visit planned.</p>}
      {!coming && !past && (
        <div className={during.length ? "mt-3" : ""}>
          <p className="mb-2 text-sm text-slate-600">
            {during.length ? "Coming at another time?" : `Coming on ${fmtDate(m.date)}? Mark when, so the team counts on you.`}
          </p>
          <Reveal label="Mark my visit" className="btn btn-primary btn-sm">
            <AddVisitForm date={m.date} minDate={today} start={m.start_time} button="Mark my visit" />
          </Reveal>
        </div>
      )}
    </div>
  );
}
