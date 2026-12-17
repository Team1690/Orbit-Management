import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeftIcon, ChevronRightIcon, PlusIcon } from "@/components/icons";
import { Badge, Card, Empty, RsvpBadge } from "@/components/ui";
import { audienceLabel, inAudience, parseAudience } from "@/lib/audience";
import { isStaff, requireUser } from "@/lib/auth";
import { fmtDate } from "@/lib/format";
import { meetingsBetween, rsvpsFor, type Meeting, type Rsvp } from "@/lib/meetings";
import { getMember } from "@/lib/members";
import { today } from "@/lib/periods";
import { addDays, weekdayOf } from "@/lib/timeutil";
import { volunteeredMeetingIds } from "@/lib/volunteers";

export const metadata: Metadata = { title: "Calendar" };

// Everyone's calendar of meetings, by day, week or month (weeks start on Sunday, one row per week).
// Captains and lead mentors see every meeting; everyone else sees the meetings they, or one of their
// teams, are invited to, the ones they volunteered for, and every open meeting. Same rule as Home.

type View = "day" | "week" | "month";
const VIEWS: { value: View; label: string }[] = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Meetings listed in a month-view day before "+N more". */
const MONTH_CELL_MAX = 3;

const startOfWeek = (date: string) => addDays(date, -weekdayOf(date));

/** The first day of the month `months` away from `date`'s month. */
function monthStart(date: string, months = 0) {
  const [y, m] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + months, 1)).toISOString().slice(0, 10);
}

function monthTitle(date: string) {
  const [y, m] = date.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 1)));
}

function href(view: View, date: string) {
  return `/calendar?view=${view}&date=${date}`;
}

/** The Meetings page's one-off meeting form, with this date filled in (captains and lead mentors). */
function addMeetingHref(date: string) {
  return `/meetings?date=${date}#new-meeting`;
}

/** Chip colours: cancelled struck through, open meetings green, optional gray, the rest blue. */
function tone(m: Meeting) {
  if (m.cancelled) return "bg-slate-100 text-slate-400 line-through";
  if (m.open_to_all) return "bg-emerald-50 text-emerald-800";
  if (!m.mandatory) return "bg-slate-100 text-slate-700";
  return "bg-brand-50 text-brand-800";
}

export default async function CalendarPage({ searchParams }: PageProps<"/calendar">) {
  const user = await requireUser();
  const sp = await searchParams;
  const view: View = VIEWS.some((v) => v.value === sp.view) ? (sp.view as View) : "month";
  const t = today();
  const date = typeof sp.date === "string" && DATE_RE.test(sp.date) ? sp.date : t;

  // The dates shown, and where the arrows go.
  let from: string, to: string, title: string, prev: string, next: string;
  if (view === "day") {
    [from, to, prev, next] = [date, date, addDays(date, -1), addDays(date, 1)];
    title = fmtDate(date, true);
  } else if (view === "week") {
    from = startOfWeek(date);
    to = addDays(from, 6);
    [prev, next] = [addDays(from, -7), addDays(from, 7)];
    title = `${fmtDate(from)} – ${fmtDate(to, true)}`;
  } else {
    const first = monthStart(date);
    const last = addDays(monthStart(date, 1), -1);
    from = startOfWeek(first);
    to = addDays(startOfWeek(last), 6);
    [prev, next] = [monthStart(date, -1), monthStart(date, 1)];
    title = monthTitle(first);
  }

  const [me, volunteered, all] = await Promise.all([getMember(user.id), volunteeredMeetingIds(user.id), meetingsBetween(from, to)]);
  const seesAll = isStaff(user);
  // A mentor can be in several main subteams; any of them counts.
  const who = me && { id: me.id, subteam: me.subteam, teams: [...me.teams, ...me.subteams] };
  /** Meetings the viewer is expected at: invited (themselves or a team of theirs) or volunteered. */
  const forMe = (m: Meeting) => volunteered.has(m.id) || (!!who && inAudience(parseAudience(m.audience), who));
  const meetings = all.filter((m) => seesAll || !!m.open_to_all || forMe(m));
  const mine = new Map(
    (await rsvpsFor(meetings.map((m) => m.id))).filter((r) => r.user_id === user.id).map((r) => [r.meeting_id, r] as const),
  );
  const byDate = new Map<string, Meeting[]>();
  for (const m of meetings) byDate.set(m.date, [...(byDate.get(m.date) ?? []), m]);

  // Captains and lead mentors open the meeting's page; everyone else the day, which has the details.
  const meetingHref = (m: Meeting) => (seesAll ? `/meetings/${m.id}` : href("day", m.date));
  const student = user.role !== "mentor";
  const weeks = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000 + 1) / 7;

  return (
    <div>
      <div className="mb-4 space-y-3">
        <div role="tablist" aria-label="Calendar view" className="grid grid-cols-3 rounded-xl bg-slate-100 p-1 sm:inline-grid sm:w-72">
          {VIEWS.map((v) => (
            <Link
              key={v.value}
              role="tab"
              aria-selected={view === v.value}
              href={href(v.value, date)}
              className={`rounded-lg py-1.5 text-center text-sm font-medium ${
                view === v.value ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {v.label}
            </Link>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="mr-auto text-xl font-bold tracking-tight sm:text-2xl">{title}</h1>
          {view === "day" && seesAll && (
            <Link
              href={addMeetingHref(date)}
              className="btn btn-primary btn-sm"
              aria-label={`Add a one-off meeting on ${fmtDate(date)}`}
              title="Add a one-off meeting on this day"
            >
              <PlusIcon width={16} height={16} />
            </Link>
          )}
          <Link href={href(view, prev)} className="btn btn-secondary btn-sm" aria-label="Previous">
            <ChevronLeftIcon width={16} height={16} />
          </Link>
          <Link href={href(view, t)} className="btn btn-secondary btn-sm">
            Today
          </Link>
          <Link href={href(view, next)} className="btn btn-secondary btn-sm" aria-label="Next">
            <ChevronRightIcon width={16} height={16} />
          </Link>
        </div>
      </div>

      {view === "month" && (
        <section className="card overflow-hidden" aria-label={title}>
          <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50">
            {WEEKDAYS.map((d) => (
              <div key={d} className="py-2 text-center text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
                {d}
              </div>
            ))}
          </div>
          {/* One row per week, Sunday to Saturday. */}
          {Array.from({ length: weeks }, (_, w) => {
            const weekStart = addDays(from, w * 7);
            return (
              <div key={weekStart} className="grid grid-cols-7 border-b border-slate-200 last:border-b-0">
                {Array.from({ length: 7 }, (_, i) => {
                  const d = addDays(weekStart, i);
                  const inMonth = d.slice(0, 7) === date.slice(0, 7);
                  const list = byDate.get(d) ?? [];
                  return (
                    <div
                      key={d}
                      className={`min-h-20 min-w-0 border-r border-slate-200 p-1 last:border-r-0 sm:min-h-28 sm:p-1.5 ${inMonth ? "" : "bg-slate-50"}`}
                    >
                      <Link
                        href={href("day", d)}
                        className={`inline-flex size-6 items-center justify-center rounded-full text-xs tabular-nums ${
                          d === t ? "bg-brand-600 font-bold text-white" : inMonth ? "text-slate-700 hover:bg-slate-100" : "text-slate-400"
                        }`}
                        aria-label={fmtDate(d, true)}
                      >
                        {Number(d.slice(8))}
                      </Link>
                      <ul className="mt-0.5 space-y-0.5">
                        {list.slice(0, MONTH_CELL_MAX).map((m) => (
                          <li key={m.id}>
                            <Link
                              href={meetingHref(m)}
                              title={`${m.start_time}–${m.end_time} ${m.title}${m.cancelled ? " (cancelled)" : ""}`}
                              className={`block truncate rounded px-1 py-0.5 text-[10px] leading-tight font-medium sm:text-xs ${tone(m)}`}
                            >
                              <span className="tabular-nums">{m.start_time}</span>
                              <span className="hidden sm:inline"> {m.title}</span>
                            </Link>
                          </li>
                        ))}
                        {list.length > MONTH_CELL_MAX && (
                          <li>
                            <Link href={href("day", d)} className="block px-1 text-[10px] font-medium text-slate-500 hover:underline sm:text-xs">
                              +{list.length - MONTH_CELL_MAX} more
                            </Link>
                          </li>
                        )}
                      </ul>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </section>
      )}

      {view === "week" && (
        <section className="card grid grid-cols-1 divide-y divide-slate-200 overflow-hidden md:grid-cols-7 md:divide-x md:divide-y-0" aria-label={title}>
          {Array.from({ length: 7 }, (_, i) => {
            const d = addDays(from, i);
            const list = byDate.get(d) ?? [];
            return (
              <div key={d} className="min-w-0 p-2 md:min-h-64">
                <Link
                  href={href("day", d)}
                  className={`mb-2 flex items-baseline gap-1.5 rounded-lg px-1 py-0.5 text-sm hover:bg-slate-50 ${d === t ? "text-brand-700" : "text-slate-700"}`}
                >
                  <span className="text-xs font-semibold tracking-wide uppercase">{WEEKDAYS[i]}</span>
                  <span className={`tabular-nums ${d === t ? "font-bold" : ""}`}>{Number(d.slice(8))}</span>
                  {d === t && <span className="text-xs font-medium">· Today</span>}
                </Link>
                {list.length === 0 ? (
                  <p className="px-1 text-xs text-slate-400 md:hidden">Nothing</p>
                ) : (
                  <ul className="space-y-1.5">
                    {list.map((m) => (
                      <li key={m.id}>
                        <Link href={meetingHref(m)} className={`block rounded-lg px-2 py-1.5 text-xs ${tone(m)}`}>
                          <span className="block font-semibold tabular-nums">
                            {m.start_time}–{m.end_time}
                          </span>
                          <span className="block break-words">{m.title}</span>
                          {m.cancelled ? <span className="block no-underline">Cancelled</span> : null}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </section>
      )}

      {view === "day" &&
        ((byDate.get(date) ?? []).length === 0 ? (
          <Card>
            <Empty>
              No meetings{seesAll ? "" : " for you"} on this day.
              {seesAll && (
                <>
                  {" "}
                  <Link href={addMeetingHref(date)} className="link">
                    Add a one-off meeting
                  </Link>
                </>
              )}
            </Empty>
          </Card>
        ) : (
          <ul className="space-y-3">
            {(byDate.get(date) ?? []).map((m) => (
              <li key={m.id}>
                <DayMeeting
                  meeting={m}
                  rsvp={mine.get(m.id)}
                  staff={seesAll}
                  expected={student && forMe(m)}
                  volunteered={volunteered.has(m.id)}
                />
              </li>
            ))}
          </ul>
        ))}

      <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-brand-100" /> Meeting
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-emerald-100" /> Open to everyone
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-slate-200" /> Optional or cancelled
        </span>
      </div>
    </div>
  );
}

function DayMeeting({
  meeting: m,
  rsvp,
  staff,
  expected,
  volunteered,
}: {
  meeting: Meeting;
  rsvp: Rsvp | undefined;
  staff: boolean;
  /** A student expected at this meeting: shows their own answer. */
  expected: boolean;
  volunteered: boolean;
}) {
  const audience = audienceLabel(parseAudience(m.audience));
  return (
    <section className={`card card-pad ${m.cancelled ? "opacity-70" : ""}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-brand-700 tabular-nums">
            {m.start_time}–{m.end_time}
          </div>
          <h2 className={`text-lg font-semibold ${m.cancelled ? "text-slate-500 line-through" : "text-slate-900"}`}>{m.title}</h2>
        </div>
        {expected && m.rsvp && !m.cancelled ? <RsvpBadge response={rsvp?.response} lateByMin={rsvp?.late_by_min} leavingEarly={rsvp?.leaving_early} /> : null}
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {m.cancelled ? <Badge tone="red">Cancelled</Badge> : null}
        {m.open_to_all ? <Badge tone="green">Open to everyone</Badge> : null}
        {!m.mandatory ? <Badge>Optional</Badge> : null}
        {volunteered ? <Badge tone="purple">You volunteered</Badge> : null}
        <Badge tone="blue">For {audience ?? "the whole team"}</Badge>
      </div>
      {m.notes && <p className="mt-3 text-sm whitespace-pre-line text-slate-600">{m.notes}</p>}
      {staff && (
        <Link href={`/meetings/${m.id}`} className="link mt-3 inline-block text-sm">
          Open the meeting page
        </Link>
      )}
    </section>
  );
}
