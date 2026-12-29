import type { Metadata } from "next";
import Link from "next/link";
import { setMeetingsOnly } from "@/actions/calendar";
import { CalendarPlan } from "@/components/calendar-plan";
import { AutoRefresh, Reveal, SubmitButton } from "@/components/client";
import {
  AddVisitForm,
  EntryActions,
  EntryBadges,
  MyVisitAt,
} from "@/components/mentor-visits";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  PlusIcon,
} from "@/components/icons";
import { PersonAvatar } from "@/components/person-avatar";
import {
  SeasonWeekBanner,
  SeasonWeekBars,
  SeasonWeeksCard,
  inWeek,
} from "@/components/season-weeks";
import { Badge, Card, Empty, RsvpBadge } from "@/components/ui";
import { audienceLabel, parseAudience } from "@/lib/audience";
import { requireViewer } from "@/lib/auth";
import { showsMeetingsOnly } from "@/lib/calendar-view";
import { all } from "@/lib/db";
import { fmtDate } from "@/lib/format";
import { meetingAccess } from "@/lib/meeting-access";
import {
  isClosed,
  showsOpen,
  isWeekly,
  meetingsBetween,
  rsvpsFor,
  type Meeting,
  type Rsvp,
} from "@/lib/meetings";
import { SUBTEAMS, listMembers } from "@/lib/members";
import {
  mentorPlan,
  visitDuring,
  visitTimes,
  withoutClosingMentor,
  type PlanEntry,
} from "@/lib/mentors";
import { today } from "@/lib/periods";
import { seasonWeeksBetween } from "@/lib/season-weeks";
import { addDays, weekdayOf } from "@/lib/timeutil";

export const metadata: Metadata = { title: "Calendar" };

// Everyone's calendar of meetings, by day, week or month (weeks start on Sunday, one row per week).
// Captains and lead mentors see every meeting; everyone else sees the meetings they, or one of their
// teams, are invited to, the ones they volunteered for, and every open meeting. Same rule as Home
// (meeting-access.ts).
// On top of the meetings: mentors' planned visits and people's planned absences. Captains and lead
// mentors see everyone's. In the week and month views everyone else sees the mentors visiting their own
// teams; the day view lists every mentor coming that day, so anyone knows who to ask for help. Absences:
// mentors and subteam leads their subteams'; everyone their own. Below, the
// "Plan ahead" panel (calendar-plan.tsx) adds absences, standing lates and mentors' visits.
// Mentors mark their visits to weekly meetings here: the day view has the form on each one. Captains, lead
// mentors and mentors see the weekly meetings where no mentor stays until close in red.
// The Info center only looks: the meetings that aren't closed, and every mentor who's coming.
// "Meetings only" hides what's on top of the meetings: mentors coming, absences and standing lates. The red of a
// meeting without a mentor until close stays: it's about the meeting.
// Season weeks ("Prototype week") are a bar across their days for everyone; captains and lead mentors add them
// in the card below the calendar (season-weeks.tsx).

type Away = {
  id: number;
  user_id: number;
  start_date: string;
  end_date: string;
  reason: string;
};
type LateArrival = {
  user_id: number;
  schedule_id: number;
  arrive_time: string;
  reason: string;
};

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
/** The week view's columns on wide screens, placed by hand so a season week's bar can lie over them. */
const WEEK_COLUMNS = [
  "md:col-start-1",
  "md:col-start-2",
  "md:col-start-3",
  "md:col-start-4",
  "md:col-start-5",
  "md:col-start-6",
  "md:col-start-7",
];
/** The end of the dates shown in the list of season weeks: every one to come. */
const FAR = "9999-12-31";

/** A meeting's title in a month cell. One named after its season week is cut before its number, not after. */
function ChipTitle({ m }: { m: Meeting }) {
  const cut = m.base_title === null ? m.title.length : m.title.lastIndexOf(" ");
  return (
    <span className="hidden min-w-0 gap-[0.25em] sm:flex" dir="auto">
      <span className="truncate">{m.title.slice(0, cut)}</span>
      {cut < m.title.length && <span>{m.title.slice(cut + 1)}</span>}
    </span>
  );
}

const startOfWeek = (date: string) => addDays(date, -weekdayOf(date));

/** The first day of the month `months` away from `date`'s month. */
function monthStart(date: string, months = 0) {
  const [y, m] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + months, 1)).toISOString().slice(0, 10);
}

function monthTitle(date: string) {
  const [y, m] = date.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, 1)));
}

function href(view: View, date: string) {
  return `/calendar?view=${view}&date=${date}`;
}

/** The Meetings page's one-off meeting form, with this date filled in (captains and lead mentors). */
function addMeetingHref(date: string) {
  return `/meetings?date=${date}#new-meeting`;
}

/** Chip colours: cancelled struck through, no mentor until close red, open meetings green, optional gray, the rest blue. */
function tone(m: Meeting, uncovered: boolean) {
  if (m.cancelled) return "bg-slate-100 text-slate-400 line-through";
  if (uncovered) return "bg-rose-100 text-rose-800";
  if (showsOpen(m)) return "bg-emerald-50 text-emerald-800";
  if (!m.mandatory) return "bg-slate-100 text-slate-700";
  return "bg-brand-50 text-brand-800";
}

export default async function CalendarPage({
  searchParams,
}: PageProps<"/calendar">) {
  const user = await requireViewer();
  const sp = await searchParams;
  const view: View = VIEWS.some((v) => v.value === sp.view)
    ? (sp.view as View)
    : "month";
  const meetingsOnly = await showsMeetingsOnly();
  const t = today();
  const date =
    typeof sp.date === "string" && DATE_RE.test(sp.date) ? sp.date : t;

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

  const [{ me, volunteered, seesAll, invited, sees }, inRange, allWeeks] =
    await Promise.all([
      meetingAccess(user.id),
      meetingsBetween(from, to),
      seasonWeeksBetween(from < t ? from : t, FAR),
    ]);
  const seasonWeeks = allWeeks.filter(
    (w) => w.start_date <= to && w.end_date >= from,
  );
  // The form for a new one starts with the week on screen, or the first one after it without a name.
  let suggest =
    view === "month" && date.slice(0, 7) !== t.slice(0, 7)
      ? startOfWeek(addDays(monthStart(date), 6))
      : startOfWeek(date);
  for (const w of allWeeks)
    if (w.start_date <= addDays(suggest, 6) && w.end_date >= suggest)
      suggest = startOfWeek(addDays(w.end_date, 7));
  const mentor = user.role === "mentor";
  const info = user.role === "info";
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  const plan = await mentorPlan(from, days);
  const myEntries = new Map(
    plan.map((d) => [d.date, d.entries.filter((e) => e.mentorId === user.id)]),
  );
  const meetings = inRange.filter((m) => (info ? !isClosed(m) : sees(m)));
  const seesUncovered = seesAll || mentor;
  const uncovered = seesUncovered
    ? await withoutClosingMentor(meetings)
    : new Set<number>();
  const mine = new Map(
    (await rsvpsFor(meetings.map((m) => m.id)))
      .filter((r) => r.user_id === user.id)
      .map((r) => [r.meeting_id, r] as const),
  );
  const byDate = new Map<string, Meeting[]>();
  for (const m of meetings)
    byDate.set(m.date, [...(byDate.get(m.date) ?? []), m]);

  // Who sees whose absences: staff everyone's, mentors and subteam leads their teams', everyone their own.
  const people = new Map((await listMembers()).map((p) => [p.id, p]));
  const myTeams = new Set(
    user.role === "mentor"
      ? [...(me?.subteams ?? []), ...(me?.teams ?? [])]
      : user.role === "member" && me?.subteam_lead && me.subteam
        ? [me.subteam]
        : [],
  );
  const teamsOf = (id: number) => {
    const p = people.get(id);
    return !p
      ? []
      : p.role === "mentor"
        ? [...p.subteams, ...p.teams]
        : p.subteam
          ? [p.subteam]
          : [];
  };
  const canSee = (ownerId: number, teams: string[]) =>
    ownerId === user.id || seesAll || teams.some((x) => myTeams.has(x));
  const nameOf = (id: number) =>
    id === user.id ? "You" : (people.get(id)?.name ?? "?");
  /** The teams a visit is for: a period's team (or every subteam), otherwise the mentor's own. */
  const visitTeams = (e: PlanEntry) =>
    e.kind === "period" ? (e.team ? [e.team] : SUBTEAMS) : teamsOf(e.mentorId);

  const helpsMe = new Set([...(me?.subteams ?? []), ...(me?.teams ?? [])]);
  /** The day view has every mentor; the others the ones for the viewer's teams (all, without a team). */
  const showsVisit = (e: PlanEntry) =>
    view === "day" ||
    seesAll ||
    helpsMe.size === 0 ||
    e.mentorId === user.id ||
    visitTeams(e).some((x) => helpsMe.has(x));

  const visitsOn = new Map<string, PlanEntry[]>();
  for (const day of meetingsOnly ? [] : plan) {
    const list = day.entries.filter((e) => showsVisit(e) && !(info && e.skipped));
    if (list.length) visitsOn.set(day.date, list);
  }
  const away = (
    await all<Away>(
      "SELECT a.id, a.user_id, a.start_date, a.end_date, a.reason FROM absences a JOIN users u ON u.id = a.user_id WHERE u.active = 1 AND a.start_date <= ? AND a.end_date >= ? ORDER BY lower(u.name)",
      to,
      from,
    )
  ).filter((a) => !meetingsOnly && canSee(a.user_id, teamsOf(a.user_id)));
  const awayOn = (d: string) =>
    away.filter((a) => a.start_date <= d && d <= a.end_date);
  const coming = (d: string) =>
    (visitsOn.get(d) ?? []).filter((e) => !e.skipped);

  // The day view also lists who comes late to that day's weekly meetings every time.
  const dayMeetings = (byDate.get(date) ?? []).filter(
    (m) => m.schedule_id !== null && !m.cancelled,
  );
  const lates =
    view === "day" && dayMeetings.length && !meetingsOnly
      ? (
          await all<LateArrival>(
            `SELECT l.user_id, l.schedule_id, l.arrive_time, l.reason FROM standing_lates l JOIN users u ON u.id = l.user_id
              WHERE u.active = 1 AND u.role <> 'mentor' AND l.schedule_id IN (${dayMeetings.map(() => "?").join(",")}) ORDER BY l.arrive_time`,
            ...dayMeetings.map((m) => m.schedule_id!),
          )
        ).filter((l) => canSee(l.user_id, teamsOf(l.user_id)))
      : [];
  const showOverlays = seesAll || myTeams.size > 0 || user.role === "mentor";

  // Captains and lead mentors open the meeting's page; everyone else the day, which has the details.
  const meetingHref = (m: Meeting) =>
    seesAll ? `/meetings/${m.id}` : href("day", m.date);
  const weeks =
    Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000 + 1) / 7;

  return (
    <div>
      {info && <AutoRefresh seconds={60} />}
      <div className="mb-4 space-y-3">
        <div className="flex items-center gap-2">
          <div
            role="tablist"
            aria-label="Calendar view"
            className="grid grow grid-cols-3 rounded-xl bg-slate-100 p-1 sm:w-72 sm:grow-0"
          >
            {VIEWS.map((v) => (
              <Link
                key={v.value}
                role="tab"
                aria-selected={view === v.value}
                href={href(v.value, date)}
                className={`rounded-lg py-1.5 text-center text-sm font-medium ${
                  view === v.value
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {v.label}
              </Link>
            ))}
          </div>
          <form action={setMeetingsOnly}>
            <input type="hidden" name="on" value={meetingsOnly ? "0" : "1"} />
            <SubmitButton
              className={`btn btn-sm whitespace-nowrap ${meetingsOnly ? "btn-primary border border-brand-600" : "btn-secondary"}`}
              pressed={meetingsOnly}
              title={meetingsOnly ? "Show mentors and absences again" : "Hide mentors and absences"}
            >
              {meetingsOnly && <CheckIcon width={14} height={14} />}
              Meetings only
            </SubmitButton>
          </form>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="mr-auto text-xl font-bold tracking-tight sm:text-2xl">
            {title}
          </h1>
          {view !== "day" && seesAll && (
            <Link
              href={`${href(view, date)}#season-weeks`}
              className="btn btn-secondary btn-sm max-sm:hidden"
              title="Give a week a name, like Prototype week"
            >
              <PlusIcon width={16} height={16} /> Season week
            </Link>
          )}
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
          <Link
            href={href(view, prev)}
            className="btn btn-secondary btn-sm"
            aria-label="Previous"
          >
            <ChevronLeftIcon width={16} height={16} />
          </Link>
          <Link href={href(view, t)} className="btn btn-secondary btn-sm">
            Today
          </Link>
          <Link
            href={href(view, next)}
            className="btn btn-secondary btn-sm"
            aria-label="Next"
          >
            <ChevronRightIcon width={16} height={16} />
          </Link>
        </div>
      </div>

      {view === "month" && (
        <section className="card overflow-hidden" aria-label={title}>
          <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50">
            {WEEKDAYS.map((d) => (
              <div
                key={d}
                className="py-2 text-center text-[11px] font-semibold tracking-wide text-slate-500 uppercase"
              >
                {d}
              </div>
            ))}
          </div>
          {/* One row per week, Sunday to Saturday. */}
          {Array.from({ length: weeks }, (_, w) => {
            const weekStart = addDays(from, w * 7);
            return (
              <div
                key={weekStart}
                className="grid grid-cols-7 border-b border-slate-200 last:border-b-0"
              >
                <SeasonWeekBars
                  weeks={seasonWeeks}
                  from={weekStart}
                  className="mt-7.5 h-4.5 text-[11px] leading-4.5 sm:mt-8 sm:h-5 sm:text-xs sm:leading-5"
                />
                {Array.from({ length: 7 }, (_, i) => {
                  const d = addDays(weekStart, i);
                  const inMonth = d.slice(0, 7) === date.slice(0, 7);
                  const list = byDate.get(d) ?? [];
                  return (
                    <div
                      key={d}
                      style={{ gridRow: 1, gridColumn: i + 1 }}
                      className={`min-h-20 min-w-0 border-r border-slate-200 p-1 last:border-r-0 sm:min-h-28 sm:p-1.5 ${inMonth ? "" : "bg-slate-50"}`}
                    >
                      <Link
                        href={href("day", d)}
                        className={`flex size-6 items-center justify-center rounded-full text-xs tabular-nums ${
                          d === t
                            ? "bg-brand-600 font-bold text-white"
                            : inMonth
                              ? "text-slate-700 hover:bg-slate-100"
                              : "text-slate-400"
                        }`}
                        aria-label={fmtDate(d, true)}
                      >
                        {Number(d.slice(8))}
                      </Link>
                      {inWeek(seasonWeeks, d) && (
                        <div className="mt-0.5 h-4.5 sm:h-5" />
                      )}
                      <ul className="mt-0.5 space-y-0.5">
                        {list.slice(0, MONTH_CELL_MAX).map((m) => (
                          <li key={m.id}>
                            <Link
                              href={meetingHref(m)}
                              title={`${m.start_time}–${m.end_time} ${m.title}${m.cancelled ? " (cancelled)" : ""}${uncovered.has(m.id) ? " (no mentor until close)" : ""}`}
                              className={`flex gap-[0.25em] rounded px-1 py-0.5 text-[10px] leading-tight font-medium sm:text-xs ${tone(m, uncovered.has(m.id))}`}
                            >
                              <span className="tabular-nums">
                                {m.start_time}
                              </span>
                              <ChipTitle m={m} />
                            </Link>
                          </li>
                        ))}
                        {list.length > MONTH_CELL_MAX && (
                          <li>
                            <Link
                              href={href("day", d)}
                              className="block px-1 text-[10px] font-medium text-slate-500 hover:underline sm:text-xs"
                            >
                              +{list.length - MONTH_CELL_MAX} more
                            </Link>
                          </li>
                        )}
                        <MonthChips
                          date={d}
                          visits={coming(d)}
                          away={awayOn(d)}
                          nameOf={nameOf}
                        />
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
        <section
          className="card grid grid-cols-1 divide-y divide-slate-200 overflow-hidden md:grid-cols-7 md:divide-x md:divide-y-0"
          aria-label={title}
        >
          {seasonWeeks.map((w) => (
            <div key={w.id} className="p-2 md:hidden">
              <SeasonWeekBanner week={w} />
            </div>
          ))}
          <SeasonWeekBars
            weeks={seasonWeeks}
            from={from}
            className="hidden h-6 text-xs leading-6 md:mt-10 md:block"
          />
          {Array.from({ length: 7 }, (_, i) => {
            const d = addDays(from, i);
            const list = byDate.get(d) ?? [];
            return (
              <div
                key={d}
                className={`min-w-0 p-2 md:row-start-1 md:min-h-64 ${WEEK_COLUMNS[i]}`}
              >
                <Link
                  href={href("day", d)}
                  className={`mb-2 flex items-baseline gap-1.5 rounded-lg px-1 py-0.5 text-sm hover:bg-slate-50 ${d === t ? "text-brand-700" : "text-slate-700"}`}
                >
                  <span className="text-xs font-semibold tracking-wide uppercase">
                    {WEEKDAYS[i]}
                  </span>
                  <span
                    className={`tabular-nums ${d === t ? "font-bold" : ""}`}
                  >
                    {Number(d.slice(8))}
                  </span>
                  {d === t && (
                    <span className="text-xs font-medium">· Today</span>
                  )}
                </Link>
                {inWeek(seasonWeeks, d) && (
                  <div className="mb-2 hidden h-6 md:block" />
                )}
                {list.length === 0 &&
                coming(d).length === 0 &&
                awayOn(d).length === 0 ? (
                  <p className="px-1 text-xs text-slate-400 md:hidden">
                    Nothing
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {list.map((m) => (
                      <li key={m.id}>
                        <Link
                          href={meetingHref(m)}
                          className={`block rounded-lg px-2 py-1.5 text-xs ${tone(m, uncovered.has(m.id))}`}
                        >
                          <span className="block font-semibold tabular-nums">
                            {m.start_time}–{m.end_time}
                          </span>
                          <span className="block break-words">{m.title}</span>
                          {m.cancelled ? (
                            <span className="block no-underline">
                              Cancelled
                            </span>
                          ) : null}
                          {uncovered.has(m.id) && (
                            <span className="block font-semibold">
                              No mentor until close
                            </span>
                          )}
                        </Link>
                      </li>
                    ))}
                    {coming(d).map((e) => (
                      <li key={`v-${e.key}`}>
                        <Link
                          href={href("day", d)}
                          className="block rounded-lg bg-violet-50 px-2 py-1 text-xs text-violet-700"
                        >
                          <span className="font-semibold tabular-nums">
                            {visitTimes(e)}
                          </span>{" "}
                          <span className="break-words">
                            {nameOf(e.mentorId)}
                          </span>
                          {e.kind === "period" && (
                            <span className="block text-violet-600">
                              Helping {e.team ?? "all subteams"}
                            </span>
                          )}
                        </Link>
                      </li>
                    ))}
                    {awayOn(d).map((a) => (
                      <li key={`a-${a.id}`}>
                        <Link
                          href={href("day", d)}
                          className="block rounded-lg bg-amber-50 px-2 py-1 text-xs text-amber-800"
                        >
                          Away: {nameOf(a.user_id)}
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

      {view === "day" && (
        <div className="space-y-3">
          {seasonWeeks.map((w) => (
            <SeasonWeekBanner key={w.id} week={w} />
          ))}
          {(byDate.get(date) ?? []).length === 0 ? (
            <Card>
              <Empty>
                No {info && "open "}meetings{seesAll || info ? "" : " for you"} on
                this day.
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
                    expected={!info && invited(m)}
                    volunteered={volunteered.has(m.id)}
                    uncovered={uncovered.has(m.id)}
                    myVisits={
                      mentor && isWeekly(m) && !m.cancelled
                        ? (myEntries.get(m.date) ?? [])
                        : null
                    }
                    today={t}
                  />
                </li>
              ))}
            </ul>
          )}
          {mentor && !meetingsOnly && date >= t && dayMeetings.length === 0 && (
            <Card title="My visit">
              {(myEntries.get(date) ?? []).length === 0 && (
                <p className="mb-3 text-sm text-slate-600">
                  Coming in on this day? Mark when, so the team knows.
                </p>
              )}
              <Reveal
                label={
                  (myEntries.get(date) ?? []).length
                    ? "Mark another visit"
                    : "Mark my visit"
                }
              >
                <AddVisitForm date={date} minDate={t} button="Mark my visit" />
              </Reveal>
            </Card>
          )}
          <DayPlans
            visits={visitsOn.get(date) ?? []}
            date={date}
            editable={date >= t}
            away={awayOn(date)}
            lates={lates.filter((l) => !awayOn(date).some((a) => a.user_id === l.user_id))}
            meetings={dayMeetings}
            nameOf={nameOf}
            subteamOf={(id) => teamsOf(id).join(", ")}
            mentors={
              seesAll && !meetingsOnly && date >= t
                ? [...people.values()].filter((p) => p.role === "mentor" && p.id !== user.id)
                : []
            }
            reasons={seesAll || myTeams.size > 0}
            me={user.id}
          />
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-brand-100" /> Meeting
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-emerald-100" /> Open to
          everyone
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-slate-200" /> Optional or
          cancelled
        </span>
        {seesUncovered && (
          <span className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-rose-200" /> No mentor
            until close
          </span>
        )}
        {!meetingsOnly && (
          <span className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-violet-200" /> Mentors coming
            {!seesAll && view !== "day" && helpsMe.size > 0 && " to your teams"}
          </span>
        )}
        {!info && !meetingsOnly && (
          <span className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-amber-100" />{" "}
            {showOverlays ? "Away" : "You're away"}
          </span>
        )}
      </div>

      {seesAll && (
        <SeasonWeeksCard
          key={`${view}-${date}`}
          weeks={allWeeks}
          suggest={suggest}
        />
      )}
      {me && !info && <CalendarPlan me={me} />}
    </div>
  );
}

/** A month cell's summary of visits and absences: one chip each, with the names on hover. */
function MonthChips({
  date,
  visits,
  away,
  nameOf,
}: {
  date: string;
  visits: PlanEntry[];
  away: Away[];
  nameOf: (id: number) => string;
}) {
  if (visits.length === 0 && away.length === 0) return null;
  const onlyMe = (ids: number[]) =>
    ids.length === 1 && nameOf(ids[0]) === "You";
  return (
    <li className="flex flex-wrap gap-0.5 pt-0.5">
      {visits.length > 0 && (
        <Link
          href={href("day", date)}
          title={visits
            .map((e) => `${nameOf(e.mentorId)} ${visitTimes(e)}`)
            .join("\n")}
          className="rounded bg-violet-50 px-1 py-0.5 text-[10px] leading-tight font-medium text-violet-700 sm:text-xs"
        >
          {onlyMe(visits.map((e) => e.mentorId)) ? (
            "You"
          ) : (
            <>
              {visits.length}
              <span className="hidden sm:inline">
                {" "}
                mentor{visits.length === 1 ? "" : "s"}
              </span>
            </>
          )}
        </Link>
      )}
      {away.length > 0 && (
        <Link
          href={href("day", date)}
          title={away.map((a) => nameOf(a.user_id)).join("\n")}
          className="rounded bg-amber-50 px-1 py-0.5 text-[10px] leading-tight font-medium text-amber-800 sm:text-xs"
        >
          {onlyMe(away.map((a) => a.user_id)) ? (
            "Away"
          ) : (
            <>
              {away.length}
              <span className="hidden sm:inline"> away</span>
            </>
          )}
        </Link>
      )}
    </li>
  );
}

/** The day view's plans: mentors coming (and who can't after all), who's away, and who comes late every week. */
function DayPlans({
  visits,
  date,
  editable,
  away,
  lates,
  meetings,
  nameOf,
  subteamOf,
  mentors,
  reasons,
  me,
}: {
  visits: PlanEntry[];
  date: string;
  /** Today or later: your own visits can still be changed (the ones during a weekly meeting, on its card above). */
  editable: boolean;
  away: Away[];
  lates: LateArrival[];
  meetings: Meeting[];
  nameOf: (id: number) => string;
  subteamOf: (id: number) => string;
  /** For captains and lead mentors, today or later: the mentors whose visits they can mark and change. */
  mentors: { id: number; name: string }[];
  /** Captains, lead mentors, mentors and subteam leads see others' reasons; everyone sees their own. */
  reasons: boolean;
  me: number;
}) {
  const coming = visits.filter((e) => !e.skipped).length;
  return (
    <>
      {(visits.length > 0 || mentors.length > 0) && (
        <Card title={`Mentors coming (${coming})`}>
          <div id="mentors" />
          <ul className="space-y-2.5">
            {visits.map((e) => (
              <li
                key={e.key}
                className={`flex flex-wrap items-center gap-3 ${e.skipped ? "opacity-60" : ""}`}
              >
                <PersonAvatar id={e.mentorId} name={e.name} size={32} />
                <div className="min-w-0 flex-1 text-sm">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`font-medium ${e.skipped ? "line-through" : ""}`}
                    >
                      {nameOf(e.mentorId)}
                    </span>
                    <span className="text-xs text-slate-500">{e.subteam}</span>
                    <EntryBadges entry={e} />
                  </div>
                  <div className="text-xs text-slate-500">
                    <span className="font-medium text-slate-700 tabular-nums">
                      {visitTimes(e)}
                    </span>
                    {e.note && ` · ${e.note}`}
                  </div>
                </div>
                {editable &&
                  e.mentorId === me &&
                  !meetings.some((m) => visitDuring(e, m)) && (
                  <EntryActions entry={e} date={date} />
                )}
                {mentors.some((p) => p.id === e.mentorId) && (
                  <EntryActions entry={e} date={date} mentorId={e.mentorId} />
                )}
              </li>
            ))}
          </ul>
          {mentors.length > 0 && (
            <div className={visits.length ? "mt-4" : ""}>
              <Reveal label="Mark a visit for a mentor">
                <AddVisitForm date={date} minDate={date} mentors={mentors} button="Mark the visit" />
              </Reveal>
            </div>
          )}
        </Card>
      )}
      {away.length > 0 && (
        <Card title={`Away (${away.length})`}>
          <ul className="space-y-2.5">
            {away.map((a) => (
              <li key={a.id} className="flex items-center gap-3 text-sm">
                <PersonAvatar id={a.user_id} name={nameOf(a.user_id)} size={32} />
                <div className="min-w-0">
                  <div>
                    <span className="font-medium">{nameOf(a.user_id)}</span>{" "}
                    <span className="text-xs text-slate-500">
                      {subteamOf(a.user_id)}
                    </span>
                  </div>
                  <div className="text-xs text-slate-500">
                    {a.start_date === a.end_date
                      ? "This day"
                      : `${fmtDate(a.start_date)} – ${fmtDate(a.end_date)}`}
                    {(reasons || a.user_id === me) && ` · ${a.reason}`}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {lates.length > 0 && (
        <Card title={`Coming late (${lates.length})`}>
          <ul className="space-y-2 text-sm">
            {lates.map((l) => {
              const m = meetings.find((x) => x.schedule_id === l.schedule_id);
              return (
                <li key={`${l.user_id}-${l.schedule_id}`}>
                  <span className="font-medium">{nameOf(l.user_id)}</span>{" "}
                  <span className="text-xs text-slate-500">
                    {subteamOf(l.user_id)}
                  </span>
                  <div className="text-xs text-slate-500">
                    At {l.arrive_time} to {m?.base_title ?? m?.title} ({m?.start_time}), every
                    time{(reasons || l.user_id === me) && ` · ${l.reason}`}
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </>
  );
}

function DayMeeting({
  meeting: m,
  rsvp,
  staff,
  expected,
  volunteered,
  uncovered,
  myVisits,
  today: t,
}: {
  meeting: Meeting;
  rsvp: Rsvp | undefined;
  staff: boolean;
  /** Expected at this meeting: shows their own answer. */
  expected: boolean;
  volunteered: boolean;
  /** No mentor stays until close (shown to captains, lead mentors and mentors). */
  uncovered: boolean;
  /** For mentors at a weekly meeting: their visits that day, instead of an answer. */
  myVisits: PlanEntry[] | null;
  today: string;
}) {
  const audience = audienceLabel(parseAudience(m.audience));
  return (
    <section
      className={`card card-pad ${m.cancelled ? "opacity-70" : ""} ${uncovered ? "border-rose-300" : ""}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-brand-700 tabular-nums">
            {m.start_time}–{m.end_time}
          </div>
          <h2
            className={`text-lg font-semibold ${m.cancelled ? "text-slate-500 line-through" : "text-slate-900"}`}
          >
            {m.title}
          </h2>
        </div>
        {expected && m.rsvp && !m.cancelled && !myVisits ? (
          <RsvpBadge
            response={rsvp?.response}
            lateByMin={rsvp?.late_by_min}
            leavingEarly={rsvp?.leaving_early}
          />
        ) : null}
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {m.cancelled ? <Badge tone="red">Cancelled</Badge> : null}
        {uncovered ? <Badge tone="red">No mentor until close</Badge> : null}
        {showsOpen(m) ? <Badge tone="green">Open to everyone</Badge> : null}
        {!m.mandatory ? <Badge>Optional</Badge> : null}
        {volunteered ? <Badge tone="purple">You volunteered</Badge> : null}
        <Badge tone="blue">For {audience ?? "the whole team"}</Badge>
      </div>
      {m.notes && (
        <p className="mt-3 text-sm whitespace-pre-line text-slate-600">
          {m.notes}
        </p>
      )}
      {myVisits && <MyVisitAt meeting={m} entries={myVisits} today={t} />}
      {uncovered && myVisits?.some((e) => !e.skipped && visitDuring(e, m) && e.end >= m.end_time) && (
        <p className="mt-2 text-xs text-rose-700">
          Closing this meeting? Change your visit to &quot;Until close&quot;, or to leave more than an hour after it ends.
        </p>
      )}
      {staff && (
        <Link
          href={`/meetings/${m.id}`}
          className="link mt-3 inline-block text-sm"
        >
          Open the meeting page
        </Link>
      )}
    </section>
  );
}
