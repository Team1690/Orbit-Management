import type { Metadata } from "next";
import Link from "next/link";
import { removeMentorPeriod } from "@/actions/mentors";
import { ConfirmButton } from "@/components/client";
import { AddVisitForm, EntryActions, EntryBadges, WeeklyTimes } from "@/components/mentor-visits";
import { Avatar, Card, Empty, PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { fmtDate, fmtTime, relativeDay } from "@/lib/format";
import { WEEKDAY_NAMES } from "@/lib/meetings";
import { listMentors, mentorPeriods, mentorPlan, mentorSlots, periodDaysLabel, rowTimes, visitTimes } from "@/lib/mentors";
import { today } from "@/lib/periods";
import { presentNow } from "@/lib/visits";

export const metadata: Metadata = { title: "Mentors" };

export default async function MentorsPage() {
  const me = await requireUser();
  const isMentor = me.role === "mentor";
  const t = today();
  const plan = (await mentorPlan(t, 14)).filter((d) => d.entries.length > 0);
  const mentors = await listMentors();
  const slots = await mentorSlots();
  const here = (await presentNow()).filter((p) => p.role === "mentor");
  const mySlots = slots.filter((s) => s.user_id === me.id);
  const myPeriods = isMentor ? await mentorPeriods(t, me.id) : [];

  return (
    <div>
      <PageHeader title="Mentors" subtitle="When our mentors are coming in, so you know who to ask for help." />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          {here.length > 0 && (
            <Card title={`At school now (${here.length})`}>
              <ul className="flex flex-wrap gap-3">
                {here.map((p) => (
                  <li key={p.user_id} className="flex items-center gap-2 rounded-xl bg-emerald-50 py-1.5 pr-3 pl-1.5">
                    <Avatar name={p.name} size={30} />
                    <span className="text-sm">
                      <span className="font-medium">{p.name}</span>
                      <span className="block text-xs text-emerald-700">since {fmtTime(p.check_in)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card title="Next two weeks" pad={false}>
            {plan.length === 0 ? (
              <Empty>{isMentor ? "Nothing planned yet. Add your weekly times on this page." : "No mentor visits planned in the next two weeks."}</Empty>
            ) : (
              <ul className="divide-y divide-slate-100">
                {plan.map((day) => (
                  <li key={day.date} className="px-4 py-3 sm:px-5">
                    <div className="mb-2 text-xs font-semibold tracking-wide text-brand-600 uppercase">{relativeDay(day.date)}</div>
                    <ul className="space-y-2">
                      {day.entries.map((e) => (
                        <li key={e.key} className={`flex flex-wrap items-center gap-3 ${e.skipped ? "opacity-60" : ""}`}>
                          <Avatar name={e.name} size={34} />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5 text-sm">
                              <span className={`font-medium ${e.skipped ? "line-through" : ""}`}>{e.name}</span>
                              {e.subteam && <span className="text-xs text-slate-500">{e.subteam}</span>}
                              <EntryBadges entry={e} />
                            </div>
                            <div className="text-xs text-slate-500">
                              <span className={`font-medium text-slate-700 tabular-nums ${e.skipped ? "line-through" : ""}`}>
                                {visitTimes(e)}
                              </span>
                              {e.note && ` · ${e.note}`}
                            </div>
                          </div>
                          {e.mentorId === me.id && <EntryActions entry={e} date={day.date} />}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="space-y-5">
          {isMentor && (
            <>
              <Card title="My weekly times">
                <p className="mb-3 text-sm text-slate-500">
                  When you usually come in. Weekly meetings go by these: your reminders, check-in and check-out follow them, and the team sees them.
                </p>
                <WeeklyTimes slots={mySlots} />
              </Card>

              <Card title="My visit periods">
                {myPeriods.length === 0 ? (
                  <p className="mb-3 text-sm text-slate-500">Coming in for a stretch of days, like build season? Add a period in the Calendar.</p>
                ) : (
                  <ul className="mb-3 divide-y divide-slate-100">
                    {myPeriods.map((p) => (
                      <li key={p.id} className="flex items-start justify-between gap-2 py-2 text-sm">
                        <span className="min-w-0">
                          <span className="font-medium">
                            {fmtDate(p.start_date)} – {fmtDate(p.end_date)}
                          </span>
                          <span className="block text-xs text-slate-500">
                            {periodDaysLabel(p.weekdays)} {rowTimes(p)} · Helping {p.team ?? "all subteams"}
                            {p.note && ` · ${p.note}`}
                          </span>
                        </span>
                        <form action={removeMentorPeriod}>
                          <input type="hidden" name="id" value={p.id} />
                          <ConfirmButton message="Remove this visit period? Everyone who follows your schedule is told." className="text-xs text-rose-600 hover:underline">
                            Remove
                          </ConfirmButton>
                        </form>
                      </li>
                    ))}
                  </ul>
                )}
                <Link href="/calendar#plan" className="btn btn-secondary btn-sm w-full">
                  Add a visit period in the Calendar
                </Link>
              </Card>

              <Card title="Extra visit">
                <AddVisitForm minDate={t} />
              </Card>
            </>
          )}

          <Card title="Regular weekly times">
            {mentors.length === 0 ? (
              <p className="text-sm text-slate-500">No mentors yet.</p>
            ) : (
              <ul className="space-y-3">
                {mentors.map((m) => {
                  const own = slots.filter((s) => s.user_id === m.id);
                  return (
                    <li key={m.id} className="flex gap-3">
                      <Avatar name={m.name} size={30} />
                      <div className="min-w-0 text-sm">
                        <div className="font-medium">{m.name}</div>
                        {own.length === 0 ? (
                          <div className="text-xs text-slate-400">No regular times</div>
                        ) : (
                          own.map((s) => (
                            <div key={s.id} className="text-xs text-slate-600">
                              {WEEKDAY_NAMES[s.weekday]} {rowTimes(s)}
                            </div>
                          ))
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
