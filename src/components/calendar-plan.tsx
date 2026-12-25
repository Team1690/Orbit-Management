import { addAbsence, deleteAbsence } from "@/actions/absences";
import { addMentorPeriod, removeMentorPeriod } from "@/actions/mentors";
import { deleteStandingLate, saveStandingLate } from "@/actions/standing-lates";
import { ActionForm, ConfirmButton, SubmitButton } from "@/components/client";
import { AddVisitForm, WeeklyTimes } from "@/components/mentor-visits";
import { LeaveInput, TimeInput } from "@/components/time-input";
import { Card, Field } from "@/components/ui";
import { upcomingAbsences } from "@/lib/absences";
import { audienceMember, inAudience, parseAudience } from "@/lib/audience";
import { fmtDate } from "@/lib/format";
import { WEEKDAY_NAMES, listSchedule } from "@/lib/meetings";
import { EXTRA_TEAMS, SUBTEAMS, type Member } from "@/lib/members";
import {
  mentorPeriods,
  mentorSlots,
  periodDaysLabel,
  rowTimes,
} from "@/lib/mentors";
import { today } from "@/lib/periods";
import { standingLatesOf } from "@/lib/standing-lates";

// The Calendar's planning panel: one card per kind of plan, each listing yours with a Remove and a
// form to add one. Mentors plan their visits here (weekly times, visit periods, single visits), which
// is how they come to weekly meetings; students, coming late to a weekly meeting every time. Planned
// absences are for everyone.

const DAY_LETTERS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function RemoveButton({
  action,
  id,
  message,
}: {
  action: (fd: FormData) => Promise<void>;
  id: number;
  message: string;
}) {
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <ConfirmButton
        message={message}
        className="btn btn-ghost btn-sm text-rose-600"
      >
        Remove
      </ConfirmButton>
    </form>
  );
}

function PlanList({ children }: { children: React.ReactNode }) {
  return (
    <ul className="mb-4 divide-y divide-slate-100 rounded-xl border border-slate-200">
      {children}
    </ul>
  );
}

function PlanItem({
  title,
  detail,
  remove,
}: {
  title: React.ReactNode;
  detail: React.ReactNode;
  remove: React.ReactNode;
}) {
  return (
    <li className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
      <span className="min-w-0">
        <span className="font-medium">{title}</span>
        <span className="block text-slate-500">{detail}</span>
      </span>
      {remove}
    </li>
  );
}

const range = (start: string, end: string) =>
  start === end ? fmtDate(start) : `${fmtDate(start)} – ${fmtDate(end)}`;

export async function CalendarPlan({ me }: { me: Member }) {
  const t = today();
  const mentor = me.role === "mentor";
  const who = audienceMember(me);
  const [absences, lates, periods, schedule, weekly] = await Promise.all([
    upcomingAbsences(me.id),
    standingLatesOf(me.id),
    mentor ? mentorPeriods(t, me.id) : Promise.resolve([]),
    listSchedule(),
    mentor ? mentorSlots(me.id) : Promise.resolve([]),
  ]);
  const slots = schedule.filter(
    (s) => s.active && inAudience(parseAudience(s.audience), who),
  );

  return (
    <section id="plan" className="mt-6 scroll-mt-20" aria-label="Plan ahead">
      <h2 className="mb-3 text-lg font-semibold tracking-tight">Plan ahead</h2>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {mentor && (
          <Card title="My weekly times">
            <p className="mb-3 text-sm text-slate-600">
              When you come in every week. You&apos;re expected at the weekly
              meetings your visits fall on, from when you arrive until you
              leave, and your reminders follow those times.
            </p>
            <WeeklyTimes slots={weekly} />
          </Card>
        )}
        {mentor && (
          <Card title="One visit">
            <p className="mb-3 text-sm text-slate-600">
              Coming on a day you usually don&apos;t? Mark that visit. For a
              weekly meeting you can also open its day above and mark it there.
            </p>
            <AddVisitForm minDate={t} />
          </Card>
        )}
        {mentor && (
          <Card title="Visit period">
            <p className="mb-3 text-sm text-slate-600">
              Coming in for a stretch of days? Pick the dates, the days of the
              week, your times and who you&apos;re helping. It shows on the
              Mentors page and in the Calendar, and the captains hear about it.
            </p>
            {periods.length > 0 && (
              <PlanList>
                {periods.map((p) => (
                  <PlanItem
                    key={p.id}
                    title={range(p.start_date, p.end_date)}
                    detail={`${periodDaysLabel(p.weekdays)} ${rowTimes(p)} · Helping ${p.team ?? "all subteams"}${p.note ? ` · ${p.note}` : ""}`}
                    remove={
                      <RemoveButton
                        action={removeMentorPeriod}
                        id={p.id}
                        message="Remove this visit period? The captains are told."
                      />
                    }
                  />
                ))}
              </PlanList>
            )}
            <ActionForm
              action={addMentorPeriod}
              className="grid grid-cols-2 gap-3"
            >
              <Field label="First day">
                <input
                  name="start_date"
                  type="date"
                  min={t}
                  defaultValue={t}
                  required
                  className="input"
                />
              </Field>
              <Field label="Last day">
                <input
                  name="end_date"
                  type="date"
                  min={t}
                  defaultValue={t}
                  required
                  className="input"
                />
              </Field>
              <fieldset className="col-span-2">
                <legend className="label">Days of the week</legend>
                <div className="flex flex-wrap gap-1.5">
                  {DAY_LETTERS.map((d, i) => (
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
          </Card>
        )}

        <Card title="Planned absence">
          <p className="mb-3 text-sm text-slate-600">
            Away for a few days? Add the dates and a short reason. Every meeting
            in between is answered &ldquo;Can&apos;t come&rdquo; for you with
            that reason, including meetings added later
            {mentor && ", and your visits in those days are off"}. You can still{" "}
            {mentor
              ? "change a single answer, or add a visit"
              : "change a single answer"}{" "}
            yourself.
          </p>
          {absences.length > 0 && (
            <PlanList>
              {absences.map((a) => (
                <PlanItem
                  key={a.id}
                  title={range(a.start_date, a.end_date)}
                  detail={a.reason}
                  remove={
                    <RemoveButton
                      action={deleteAbsence}
                      id={a.id}
                      message="Remove this absence? Meetings it answered for you go back to no answer."
                    />
                  }
                />
              ))}
            </PlanList>
          )}
          <ActionForm action={addAbsence} className="grid grid-cols-2 gap-3">
            <Field label="First day">
              <input
                name="start_date"
                type="date"
                min={t}
                defaultValue={t}
                required
                className="input"
              />
            </Field>
            <Field label="Last day">
              <input
                name="end_date"
                type="date"
                min={t}
                defaultValue={t}
                required
                className="input"
              />
            </Field>
            <Field label="Reason" className="col-span-2">
              <input
                name="reason"
                maxLength={200}
                required
                placeholder="e.g. Class trip to the north"
                className="input"
              />
            </Field>
            <div className="col-span-2">
              <SubmitButton pendingText="Saving…">Add absence</SubmitButton>
            </div>
          </ActionForm>
        </Card>

        {!mentor && (
        <Card title="Late to a weekly meeting">
          <p className="mb-3 text-sm text-slate-600">
            Always late to one of the weekly meetings, say because of a class?
            Its meetings are answered &ldquo;Late&rdquo; for you, you get a
            check-in reminder at the time you said, and arriving by then
            isn&apos;t counted as late.
          </p>
          {lates.length > 0 && (
            <PlanList>
              {lates.map((l) => (
                <PlanItem
                  key={l.id}
                  title={`Every ${WEEKDAY_NAMES[l.weekday]}: at ${l.arrive_time}`}
                  detail={`${l.title} ${l.start_time}–${l.end_time} · ${l.reason}`}
                  remove={
                    <RemoveButton
                      action={deleteStandingLate}
                      id={l.id}
                      message="Remove this? Meetings it answered for you go back to no answer."
                    />
                  }
                />
              ))}
            </PlanList>
          )}
          {slots.length === 0 ? (
            <p className="text-sm text-slate-400">
              There are no weekly meetings you&apos;re expected at.
            </p>
          ) : (
            <ActionForm
              action={saveStandingLate}
              className="grid grid-cols-2 gap-3"
            >
              <Field label="Weekly meeting" className="col-span-2">
                <select name="schedule_id" className="input" required>
                  {slots.map((s) => (
                    <option key={s.id} value={s.id}>
                      {`${WEEKDAY_NAMES[s.weekday]} ${s.start_time}–${s.end_time} · ${s.title}${
                        s.applies === "in_season" ? " (build season)" : s.applies === "off_season" ? " (off-season)" : ""
                      }`}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="I get there at">
                <TimeInput name="arrive_time" defaultValue="" required />
              </Field>
              <Field label="Reason">
                <input
                  name="reason"
                  maxLength={200}
                  required
                  placeholder="e.g. Physics class"
                  className="input"
                />
              </Field>
              <div className="col-span-2">
                <SubmitButton pendingText="Saving…">Save</SubmitButton>
              </div>
            </ActionForm>
          )}
        </Card>
        )}
      </div>
    </section>
  );
}
