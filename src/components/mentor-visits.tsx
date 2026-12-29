import {
  addMentorPeriod,
  addMentorSlot,
  addMentorVisit,
  changeMentorVisitDay,
  removeMentorChange,
  removeMentorPeriod,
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
import { EXTRA_TEAMS, SUBTEAMS } from "@/lib/members";
import {
  MEETING_CANCELLED,
  UNTIL_CLOSE_END,
  periodDaysLabel,
  rowTimes,
  visitDuring,
  visitTimes,
  type MentorPeriod,
  type MentorSlot,
  type PlanEntry,
} from "@/lib/mentors";
import { weekdayOf } from "@/lib/timeutil";

// A mentor's visits, marked and changed the same way in the Calendar and on a meeting's page. Captains and lead
// mentors use the same forms for another mentor (mentorId), on that mentor's page and in the Calendar's day view.

/** In a form that changes another mentor's visits: whose. Without one, they're the viewer's own. */
function ForMentor({ id }: { id: number | undefined }) {
  return id === undefined ? null : <input type="hidden" name="mentor_id" value={id} />;
}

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

/** Can't come / after all / edit / remove, for one of the viewer's own visits, or another mentor's (mentorId). */
export function EntryActions({ entry, date, mentorId }: { entry: PlanEntry; date: string; mentorId?: number }) {
  if (entry.kind === "extra" && entry.changeId) {
    return (
      <div className="flex flex-wrap items-center justify-end gap-3">
        <Reveal label="Edit" className="text-xs font-medium text-brand-700 hover:underline">
          <ActionForm action={updateMentorVisit.bind(null, entry.changeId)} className={EDIT_FORM}>
            <ForMentor id={mentorId} />
            <input name="date" type="date" defaultValue={date} required className="input w-auto py-1 text-xs" aria-label="Date" />
            <TimesRow entry={entry} />
          </ActionForm>
        </Reveal>
        <form action={removeMentorChange}>
          <ForMentor id={mentorId} />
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
        <ForMentor id={mentorId} />
        <input type="hidden" name="id" value={entry.changeId} />
        <SubmitButton className="text-xs font-medium text-brand-700 hover:underline">{mentorId === undefined ? "I can come after all" : "Coming after all"}</SubmitButton>
      </form>
    );
  }
  if (!entry.slotId && !entry.periodId) return null;
  return (
    <div className="flex flex-wrap items-center justify-end gap-3">
      <Reveal label="Change this day" className="text-xs font-medium text-brand-700 hover:underline">
        <ActionForm action={changeMentorVisitDay.bind(null, date, entry.slotId, entry.periodId)} className={EDIT_FORM}>
          <ForMentor id={mentorId} />
          <TimesRow entry={entry} />
        </ActionForm>
      </Reveal>
      <form action={entry.slotId ? skipMentorSlot : skipMentorPeriodDay}>
        <ForMentor id={mentorId} />
        <input type="hidden" name={entry.slotId ? "slot_id" : "period_id"} value={(entry.slotId ?? entry.periodId)!} />
        <input type="hidden" name="date" value={date} />
        <SubmitButton className="text-xs font-medium text-rose-600 hover:underline">Can&apos;t come</SubmitButton>
      </form>
    </div>
  );
}

/** Marks a visit on a date (fixed, or picked in the form), once or every week. */
export function AddVisitForm({
  date,
  minDate,
  start = "",
  button = "Add visit",
  mentorId,
  mentors,
}: {
  date?: string;
  minDate: string;
  start?: string;
  button?: string;
  /** For captains and lead mentors: whose visit it is, or a list to pick from. */
  mentorId?: number;
  mentors?: { id: number; name: string }[];
}) {
  return (
    <ActionForm action={addMentorVisit} className="grid grid-cols-2 gap-3">
      <ForMentor id={mentorId} />
      {mentors && (
        <Field label="Mentor" className="col-span-2">
          <select name="mentor_id" required defaultValue="" className="input">
            <option value="" disabled>
              Pick a mentor…
            </option>
            {mentors.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
      )}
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

/** A form to add something: open in the mentor's own Calendar, behind a button when planning for another mentor. */
function AddForm({ label, mentorId, children }: { label: string; mentorId: number | undefined; children: React.ReactNode }) {
  return mentorId === undefined ? children : <Reveal label={label}>{children}</Reveal>;
}

/** The viewer's weekly times (or another mentor's), each with Edit and Remove, and a form to add one. */
export function WeeklyTimes({ slots, mentorId }: { slots: MentorSlot[]; mentorId?: number }) {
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
                  <ForMentor id={mentorId} />
                  <input type="hidden" name="id" value={s.id} />
                  <ConfirmButton message="Remove this weekly time?" className="text-xs font-medium text-rose-600 hover:underline">
                    Remove
                  </ConfirmButton>
                </form>
              </div>
              <Reveal label="Edit" className="mt-1 text-xs font-medium text-brand-700 hover:underline">
                <ActionForm action={updateMentorSlot.bind(null, s.id)} className="mt-2 grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-3">
                  <ForMentor id={mentorId} />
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
      <AddForm label="Add a weekly time" mentorId={mentorId}>
        <ActionForm action={addMentorSlot} className="grid grid-cols-2 gap-3">
          <ForMentor id={mentorId} />
          <SlotFields />
          <div className="col-span-2">
            <SubmitButton pendingText="Saving…">Add weekly time</SubmitButton>
          </div>
        </ActionForm>
      </AddForm>
    </>
  );
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The viewer's visit periods (or another mentor's), each with Remove, and a form to add one. */
export function VisitPeriods({ periods, minDate, mentorId }: { periods: MentorPeriod[]; minDate: string; mentorId?: number }) {
  return (
    <>
      {periods.length > 0 && (
        <ul className="mb-4 divide-y divide-slate-100 rounded-xl border border-slate-200">
          {periods.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="min-w-0">
                <span className="font-medium">{p.start_date === p.end_date ? fmtDate(p.start_date) : `${fmtDate(p.start_date)} – ${fmtDate(p.end_date)}`}</span>
                <span className="block text-slate-500">
                  {periodDaysLabel(p.weekdays)} {rowTimes(p)} · Helping {p.team ?? "all subteams"}
                  {p.note && ` · ${p.note}`}
                </span>
              </span>
              <form action={removeMentorPeriod}>
                <ForMentor id={mentorId} />
                <input type="hidden" name="id" value={p.id} />
                <ConfirmButton
                  message={`Remove this visit period? ${mentorId === undefined ? "The captains are" : "The mentor is"} told.`}
                  className="btn btn-ghost btn-sm text-rose-600"
                >
                  Remove
                </ConfirmButton>
              </form>
            </li>
          ))}
        </ul>
      )}
      <AddForm label="Add a visit period" mentorId={mentorId}>
        <ActionForm action={addMentorPeriod} className="grid grid-cols-2 gap-3">
          <ForMentor id={mentorId} />
          <Field label="First day">
            <input
              name="start_date"
              type="date"
              min={minDate}
              defaultValue={minDate}
              required
              className="input"
            />
          </Field>
          <Field label="Last day">
            <input
              name="end_date"
              type="date"
              min={minDate}
              defaultValue={minDate}
              required
              className="input"
            />
          </Field>
          <fieldset className="col-span-2">
            <legend className="label">Days of the week</legend>
            <div className="flex flex-wrap gap-1.5">
              {DAY_NAMES.map((d, i) => (
                <label
                  key={d}
                  className="flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-sm has-checked:border-brand-500 has-checked:bg-brand-50"
                >
                  <input
                    type="checkbox"
                    name="weekday"
                    value={i}
                    className="accent-brand-600"
                  />
                  {d}
                </label>
              ))}
            </div>
          </fieldset>
          <Field label="Arrive">
            <TimeInput name="start_time" defaultValue="16:00" required />
          </Field>
          <LeaveInput defaultValue="19:00" />
          <Field label="Helping" className="col-span-2">
            <select name="team" className="input" defaultValue="">
              <option value="">All subteams</option>
              <optgroup label="Subteams">
                {SUBTEAMS.map((st) => (
                  <option key={st}>{st}</option>
                ))}
              </optgroup>
              <optgroup label="Other teams">
                {EXTRA_TEAMS.map((st) => (
                  <option key={st}>{st}</option>
                ))}
              </optgroup>
            </select>
          </Field>
          <Field label="Note (optional)" className="col-span-2">
            <input
              name="note"
              maxLength={200}
              placeholder="e.g. Build season, helping with the arm"
              className="input"
            />
          </Field>
          <div className="col-span-2">
            <SubmitButton pendingText="Saving…">
              Add visit period
            </SubmitButton>
          </div>
        </ActionForm>
      </AddForm>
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
