import { addAbsence, deleteAbsence } from "@/actions/absences";
import { deleteStandingLate, saveStandingLate } from "@/actions/standing-lates";
import { ActionForm, ConfirmButton, SubmitButton } from "@/components/client";
import { AddVisitForm, VisitPeriods, WeeklyTimes } from "@/components/mentor-visits";
import { TimeInput } from "@/components/time-input";
import { Card, Field } from "@/components/ui";
import { upcomingAbsences } from "@/lib/absences";
import { audienceMember, slotExpects } from "@/lib/audience";
import { fmtDate } from "@/lib/format";
import { listSchedule, slotDays } from "@/lib/meetings";
import type { Member } from "@/lib/members";
import { mentorPeriods, mentorSlots } from "@/lib/mentors";
import { today } from "@/lib/periods";
import { standingLatesOf } from "@/lib/standing-lates";

// The Calendar's planning panel: one card per kind of plan, each listing yours with a Remove and a
// form to add one. Mentors plan their visits here (weekly times, visit periods, single visits), which
// is how they come to weekly meetings; students, coming late to a weekly meeting every time. Planned
// absences are for everyone.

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
  const slots = schedule.filter((s) => slotExpects(s.audience, who));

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
              week, your times and who you&apos;re helping. It shows in
              the Calendar, and the captains hear about it.
            </p>
            <VisitPeriods periods={periods} minDate={t} />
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
                  title={`Every ${slotDays(l)}: at ${l.arrive_time}`}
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
                      {`${s.weekday === null ? "Every " : ""}${slotDays(s)} ${s.start_time}–${s.end_time} · ${s.title}${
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
