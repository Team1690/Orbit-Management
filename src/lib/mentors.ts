import { all, one, run, tx } from "./db";
import { isWeekly, meetingWindow, type Meeting } from "./meetings";
import { getSettings, tz } from "./settings";
import { addDays, localParts, minutesOf, weekdayOf, zonedToUtc } from "./timeutil";

// Mentors announce when they'll come: regular weekly slots, visit periods (a range of dates, on
// some weekdays, helping one subteam or all of them), plus exceptions for a single date ("can't come
// this Tuesday", or an extra one-off visit). A planned absence (absences.ts) also cancels the visits
// in its dates, and a cancelled meeting the weekly and period visits that fall on it.
//
// Weekly meetings follow these visits: a mentor is expected at one when a visit of theirs falls during
// it, from when they said they'd arrive until they said they'd leave (attendance.ts, checkin-reminders.ts,
// checkout-reminders.ts, rides.ts). A visit can last "until close": the end of that day's last meeting.
//
// The plan of a day that's over is saved (saveMentorPlans), so later changes to weekly times and periods
// don't change the past. mentorPlan reads the saved plan for those days and works out the others.

/** A mentor's subteams as one label ("CAD, Mechanical"); `subteam` in the rows below. */
const MENTOR_SUBTEAMS = `COALESCE((SELECT string_agg(ms.subteam, ', ' ORDER BY ms.subteam) FROM mentor_subteams ms WHERE ms.user_id = u.id), u.subteam) AS subteam`;

/** When "close" is on a day with no meeting to close. */
const CLOSE_WITHOUT_MEETING = "22:00";
/** Why a weekly or period visit is off when the only meeting during it is cancelled (PlanEntry.away). */
export const MEETING_CANCELLED = "Meeting cancelled";
/** What end_time holds for an "until close" visit. */
export const UNTIL_CLOSE_END = "23:59";

export type MentorSlot = {
  id: number;
  user_id: number;
  name: string;
  subteam: string | null;
  weekday: number;
  start_time: string;
  end_time: string;
  until_close: number;
  note: string | null;
  created_at: string;
};

type MentorChange = {
  id: number;
  user_id: number;
  name: string;
  subteam: string | null;
  date: string;
  kind: "skip" | "extra";
  slot_id: number | null;
  period_id: number | null;
  start_time: string | null;
  end_time: string | null;
  until_close: number;
  note: string | null;
  created_at: string;
};

export type PlanEntry = {
  /** Unique within its day. */
  key: string;
  mentorId: number;
  name: string;
  subteam: string | null;
  start: string;
  /** When they leave; for "until close", the end of that day's last meeting. */
  end: string;
  untilClose: boolean;
  note: string | null;
  kind: "weekly" | "extra" | "period";
  /** The mentor said they can't come on this date. */
  skipped: boolean;
  /** Skipped because of a planned absence (its reason) or a cancelled meeting (MEETING_CANCELLED). */
  away: string | null;
  slotId: number | null;
  periodId: number | null;
  /** For periods: the team they're helping, or null for all subteams. */
  team: string | null;
  /** The skip or extra-visit record, so it can be undone. */
  changeId: number | null;
};

export type MentorPeriod = {
  id: number;
  user_id: number;
  name: string;
  subteam: string | null;
  start_date: string;
  end_date: string;
  /** The weekdays they come on, "0,2,4" (Sunday = 0). */
  weekdays: string;
  start_time: string;
  end_time: string;
  until_close: number;
  /** The team they're helping; null = all subteams. */
  team: string | null;
  note: string | null;
  created_at: string;
};

type VisitTimes = { start: string; end: string; untilClose: boolean };

/** "16:00–19:30", or "16:00 until close". */
export function visitTimes(v: VisitTimes) {
  return v.untilClose ? `${v.start} until close` : `${v.start}–${v.end}`;
}

/** The same for a saved weekly time, period or extra visit. */
export function rowTimes(r: { start_time: string | null; end_time: string | null; until_close: number }) {
  return visitTimes({ start: r.start_time ?? "", end: r.end_time ?? "", untilClose: !!r.until_close });
}

/** "Sun, Tue, Thu", or "Every day". */
export function periodDaysLabel(weekdays: string) {
  const days = weekdays.split(",").map(Number);
  return days.length === 7 ? "Every day" : days.map((d) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d]).join(", ");
}

/** Visit periods that haven't ended by `fromDate` (one mentor's, or everyone's), soonest first. */
export function mentorPeriods(fromDate: string, userId?: number) {
  return all<MentorPeriod>(
    `SELECT p.id, p.user_id, u.name, ${MENTOR_SUBTEAMS}, p.start_date, p.end_date, p.weekdays, p.start_time, p.end_time, p.until_close, p.team, p.note, p.created_at
       FROM mentor_periods p JOIN users u ON u.id = p.user_id
      WHERE u.role = 'mentor' AND u.active = 1 AND p.end_date >= ? AND (?::int IS NULL OR p.user_id = ?)
      ORDER BY p.start_date, p.start_time, u.name`,
    fromDate,
    userId ?? null,
    userId ?? null,
  );
}

export function mentorSlots(userId?: number) {
  return all<MentorSlot>(
    `SELECT s.id, s.user_id, u.name, ${MENTOR_SUBTEAMS}, s.weekday, s.start_time, s.end_time, s.until_close, s.note, s.created_at
       FROM mentor_slots s JOIN users u ON u.id = s.user_id
      WHERE u.role = 'mentor' AND u.active = 1 AND (?::int IS NULL OR s.user_id = ?)
      ORDER BY s.weekday, s.start_time, u.name`,
    userId ?? null,
    userId ?? null,
  );
}

type LogRow = {
  id: number;
  user_id: number;
  name: string;
  subteam: string | null;
  date: string;
  kind: PlanEntry["kind"];
  start_time: string;
  end_time: string;
  until_close: number;
  team: string | null;
  note: string | null;
  skipped: number;
  away: string | null;
};

type AwayRow = { user_id: number; start_date: string; end_date: string; reason: string; created_at: string };

/** Who is expected on each day from `fromDate` for `days` days, earliest first. */
export async function mentorPlan(fromDate: string, days: number) {
  const toDate = addDays(fromDate, days - 1);
  const [savedDays, log, slots, allPeriods, changes, absences, meetings] = await Promise.all([
    all<{ date: string }>("SELECT date FROM mentor_plan_days WHERE date BETWEEN ? AND ?", fromDate, toDate),
    all<LogRow>(
      `SELECT l.id, l.user_id, u.name, ${MENTOR_SUBTEAMS}, l.date, l.kind, l.start_time, l.end_time, l.until_close, l.team, l.note, l.skipped, l.away
         FROM mentor_visit_log l JOIN users u ON u.id = l.user_id
        WHERE u.role = 'mentor' AND u.active = 1 AND l.date BETWEEN ? AND ?`,
      fromDate,
      toDate,
    ),
    mentorSlots(),
    mentorPeriods(fromDate),
    all<MentorChange>(
      `SELECT c.id, c.user_id, u.name, ${MENTOR_SUBTEAMS}, c.date, c.kind, c.slot_id, c.period_id, c.start_time, c.end_time, c.until_close, c.note, c.created_at
         FROM mentor_changes c JOIN users u ON u.id = c.user_id
        WHERE u.role = 'mentor' AND u.active = 1 AND c.date BETWEEN ? AND ?`,
      fromDate,
      toDate,
    ),
    all<AwayRow>(
      `SELECT a.user_id, a.start_date, a.end_date, a.reason, a.created_at FROM absences a JOIN users u ON u.id = a.user_id
        WHERE u.role = 'mentor' AND a.start_date <= ? AND a.end_date >= ?`,
      toDate,
      fromDate,
    ),
    all<Pick<Meeting, "date" | "start_time" | "end_time" | "cancelled">>(
      "SELECT date, start_time, end_time, cancelled FROM meetings WHERE date BETWEEN ? AND ? ORDER BY end_time",
      fromDate,
      toDate,
    ),
  ]);
  const saved = new Set(savedDays.map((d) => d.date));
  // Ordered by end time, so the last meeting of each day wins.
  const closeOn = new Map(meetings.filter((m) => !m.cancelled).map((m) => [m.date, m.end_time]));
  const periods = allPeriods.filter((p) => p.start_date <= toDate);
  /** When a visit ends: its leaving time, or for "until close" when the day's last meeting ends. */
  const endOf = (date: string, r: { start_time: string | null; end_time: string | null; until_close: number }) => {
    if (!r.until_close) return r.end_time ?? "";
    const start = r.start_time ?? "";
    return [closeOn.get(date), CLOSE_WITHOUT_MEETING].find((t) => t && t > start) ?? UNTIL_CLOSE_END;
  };

  /** Whether a weekly time or period was there before its visit on this day was over. Added later, it starts the next time. */
  const inTime = (date: string, r: MentorSlot | MentorPeriod) => Date.parse(r.created_at) < zonedToUtc(date, endOf(date, r), tz()).getTime();

  /** Whether the only meetings during a visit are cancelled ones. */
  const cancelledOn = (date: string, r: MentorSlot | MentorPeriod) => {
    const during = meetings.filter((m) => m.date === date && visitDuring({ start: r.start_time, end: endOf(date, r) }, m));
    return during.length > 0 && during.every((m) => m.cancelled);
  };

  const plan: { date: string; entries: PlanEntry[] }[] = [];
  for (let d = fromDate; d <= toDate; d = addDays(d, 1)) {
    const entries: PlanEntry[] = [];
    if (saved.has(d)) {
      for (const l of log.filter((l) => l.date === d)) {
        entries.push({
          key: `log-${l.id}`,
          mentorId: l.user_id,
          name: l.name,
          subteam: l.subteam,
          start: l.start_time,
          end: l.end_time,
          untilClose: !!l.until_close,
          note: l.note,
          kind: l.kind,
          skipped: !!l.skipped,
          away: l.away,
          slotId: null,
          periodId: null,
          team: l.team,
          changeId: null,
        });
      }
    } else {
      const awayOf = (userId: number, plannedAt?: string) =>
        absences.find((a) => a.user_id === userId && a.start_date <= d && d <= a.end_date && (!plannedAt || a.created_at > plannedAt))?.reason ?? null;
      for (const s of slots.filter((s) => s.weekday === weekdayOf(d) && inTime(d, s))) {
        const skip = changes.find((c) => c.kind === "skip" && c.slot_id === s.id && c.date === d);
        const away = awayOf(s.user_id) ?? (cancelledOn(d, s) ? MEETING_CANCELLED : null);
        entries.push({
          key: `weekly-${s.id}`,
          mentorId: s.user_id,
          name: s.name,
          subteam: s.subteam,
          start: s.start_time,
          end: endOf(d, s),
          untilClose: !!s.until_close,
          note: skip?.note ?? s.note,
          kind: "weekly",
          skipped: !!skip || away !== null,
          away,
          slotId: s.id,
          periodId: null,
          team: null,
          changeId: skip?.id ?? null,
        });
      }
      for (const p of periods.filter((p) => p.start_date <= d && d <= p.end_date && p.weekdays.split(",").map(Number).includes(weekdayOf(d)) && inTime(d, p))) {
        const skip = changes.find((c) => c.kind === "skip" && c.period_id === p.id && c.date === d);
        const away = awayOf(p.user_id) ?? (cancelledOn(d, p) ? MEETING_CANCELLED : null);
        entries.push({
          key: `period-${p.id}`,
          mentorId: p.user_id,
          name: p.name,
          subteam: p.subteam,
          start: p.start_time,
          end: endOf(d, p),
          untilClose: !!p.until_close,
          note: skip?.note ?? p.note,
          kind: "period",
          skipped: !!skip || away !== null,
          away,
          slotId: null,
          periodId: p.id,
          team: p.team,
          changeId: skip?.id ?? null,
        });
      }
      for (const c of changes.filter((c) => c.kind === "extra" && c.date === d)) {
        // A visit added for this date after the absence was planned still counts.
        const away = awayOf(c.user_id, c.created_at);
        entries.push({
          key: `extra-${c.id}`,
          mentorId: c.user_id,
          name: c.name,
          subteam: c.subteam,
          start: c.start_time ?? "",
          end: endOf(d, c),
          untilClose: !!c.until_close,
          note: c.note,
          kind: "extra",
          skipped: away !== null,
          away,
          slotId: null,
          periodId: null,
          team: null,
          changeId: c.id,
        });
      }
    }
    // A usual visit they changed for this day (skipped, with another one over it) isn't a "can't come".
    const replaced = (e: PlanEntry) =>
      e.skipped && e.away === null && entries.some((x) => !x.skipped && x.mentorId === e.mentorId && x.start < e.end && x.end > e.start);
    const kept = entries.filter((e) => !replaced(e));
    kept.sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name));
    plan.push({ date: d, entries: kept });
  }
  return plan;
}

/** Days saved at most this far back, for the first run or after a long stop. */
const SAVE_BACK_DAYS = 60;

/** Saves the plan of every day that's over and isn't saved yet. Called every minute; does nothing most of the time. */
export async function saveMentorPlans(now = new Date()) {
  const { timezone, mentors_expected_from } = await getSettings();
  const yesterday = addDays(localParts(now, timezone).date, -1);
  const last = (await one<{ date: string | null }>("SELECT max(date) AS date FROM mentor_plan_days"))?.date;
  const earliest = addDays(yesterday, 1 - SAVE_BACK_DAYS);
  // Before mentors_expected_from nobody counted on the mentors' plans, so there's nothing to keep.
  let from = last ? addDays(last, 1) : mentors_expected_from || earliest;
  if (from < earliest) from = earliest;
  if (from > yesterday) return;
  const days = Math.round((Date.parse(yesterday) - Date.parse(from)) / 86_400_000) + 1;
  const plan = await mentorPlan(from, days);
  await tx(async () => {
    for (const day of plan) {
      // Another tick may have saved this day already.
      if ((await run("INSERT INTO mentor_plan_days (date) VALUES (?) ON CONFLICT DO NOTHING", day.date)).changes === 0) continue;
      for (const e of day.entries) {
        await run(
          `INSERT INTO mentor_visit_log (user_id, date, kind, start_time, end_time, until_close, team, note, skipped, away)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          e.mentorId,
          day.date,
          e.kind,
          e.start,
          e.end,
          e.untilClose,
          e.team,
          e.note,
          e.skipped,
          e.away,
        );
      }
    }
  });
}

/** One stretch at school a mentor planned: their overlapping plan entries of a day (a weekly time inside a period) as one. */
export type PlannedVisit = { mentorId: number; name: string; subteam: string | null; note: string | null } & VisitTimes;

/** A day's visits that are on (not skipped), earliest first. */
export function plannedVisits(entries: PlanEntry[]): PlannedVisit[] {
  const visits: PlannedVisit[] = [];
  for (const e of entries) {
    if (e.skipped) continue;
    const v = visits.find((v) => v.mentorId === e.mentorId && e.start <= v.end && e.end >= v.start);
    if (!v) {
      visits.push({ mentorId: e.mentorId, name: e.name, subteam: e.subteam, note: e.note, start: e.start, end: e.end, untilClose: e.untilClose });
      continue;
    }
    if (e.start < v.start) v.start = e.start;
    if (e.end > v.end) v.end = e.end;
    v.untilClose ||= e.untilClose;
    v.note ??= e.note;
  }
  return visits;
}

type Times = Pick<Meeting, "start_time" | "end_time">;
/** Whether a visit (or plan entry) falls during a meeting on the same day. */
export const visitDuring = (v: { start: string; end: string }, m: Times) => v.start < m.end_time && v.end > m.start_time;
/** A mentor who leaves more than this many minutes after a meeting ends is there until it closes. */
const CLOSING_MARGIN = 60;
/** Whether the mentor closes the meeting: their visit is marked "until close", or goes on for more than an hour after it ends. */
export const staysUntilClose = (v: VisitTimes, m: Times) =>
  visitDuring(v, m) && (v.untilClose || minutesOf(v.end) - minutesOf(m.end_time) > CLOSING_MARGIN);

/** Sunday to Thursday, a weekly meeting that ends before this needs no mentor until close. */
const CLOSING_NEEDED_FROM = "16:00";
/** Whether a mentor should stay until this meeting closes: at weekly meetings, except those that end early on a Sunday to Thursday. */
export const needsClosingMentor = (m: Pick<Meeting, "schedule_id" | "date" | "end_time">) =>
  isWeekly(m) && (weekdayOf(m.date) > 4 || m.end_time >= CLOSING_NEEDED_FROM);

export type MeetingMentors = {
  /** The mentors with a visit during the meeting, one entry each, by arrival. */
  coming: PlannedVisit[];
  /** The mentors who usually come then but said they can't. */
  cant: PlanEntry[];
  /** At least one mentor is there until close. */
  closing: boolean;
};

/** For each meeting: the mentors whose planned visits fall during it. */
export async function meetingMentors(meetings: Pick<Meeting, "id" | "date" | "start_time" | "end_time">[]) {
  const out = new Map<number, MeetingMentors>();
  if (meetings.length === 0) return out;
  const dates = meetings.map((m) => m.date).sort();
  const days = Math.round((Date.parse(dates.at(-1)!) - Date.parse(dates[0])) / 86_400_000) + 1;
  const plan = new Map((await mentorPlan(dates[0], days)).map((d) => [d.date, d.entries]));
  for (const m of meetings) {
    const entries = plan.get(m.date) ?? [];
    const coming: PlannedVisit[] = [];
    for (const v of plannedVisits(entries).filter((v) => visitDuring(v, m))) {
      // Two visits during one meeting (out in the middle): from the first arrival to the last departure.
      const earlier = coming.find((c) => c.mentorId === v.mentorId);
      if (earlier) Object.assign(earlier, { end: v.end, untilClose: v.untilClose });
      else coming.push({ ...v });
    }
    const cant = entries.filter(
      (e, i) =>
        e.skipped &&
        visitDuring(e, m) &&
        !coming.some((c) => c.mentorId === e.mentorId) &&
        entries.findIndex((x) => x.skipped && x.mentorId === e.mentorId && visitDuring(x, m)) === i,
    );
    out.set(m.id, { coming, cant, closing: coming.some((c) => staysUntilClose(c, m)) });
  }
  return out;
}

/** The weekly meetings among these that this mentor has a visit for, with the visit. */
export async function visitsOfMentor(userId: number, meetings: Meeting[]) {
  const visits = new Map<number, PlannedVisit>();
  for (const [id, { coming }] of await meetingMentors(meetings.filter(isWeekly))) {
    const mine = coming.find((c) => c.mentorId === userId);
    if (mine) visits.set(id, mine);
  }
  return visits;
}

/** The weekly meetings among these that aren't over and need a mentor until close, but have none. Flagged red for captains and lead mentors, and for mentors in the Calendar. */
export async function withoutClosingMentor(meetings: Meeting[], now = new Date()) {
  const upcoming = meetings.filter((m) => needsClosingMentor(m) && !m.cancelled && meetingWindow(m).end > now);
  const mentors = await meetingMentors(upcoming);
  return new Set(upcoming.filter((m) => !mentors.get(m.id)!.closing).map((m) => m.id));
}
