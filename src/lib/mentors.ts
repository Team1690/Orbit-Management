import { all } from "./db";
import { addDays, weekdayOf } from "./timeutil";

// Mentors announce when they'll come: regular weekly slots, visit periods (a range of dates, on
// some weekdays, helping one subteam or all of them), plus exceptions for a single date ("can't come
// this Tuesday", or an extra one-off visit).

/** A mentor's subteams as one label ("CAD, Mechanical"); `subteam` in the rows below. */
const MENTOR_SUBTEAMS = `COALESCE((SELECT string_agg(ms.subteam, ', ' ORDER BY ms.subteam) FROM mentor_subteams ms WHERE ms.user_id = u.id), u.subteam) AS subteam`;

export type MentorSlot = {
  id: number;
  user_id: number;
  name: string;
  subteam: string | null;
  weekday: number;
  start_time: string;
  end_time: string;
  note: string | null;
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
  note: string | null;
};

export type PlanEntry = {
  mentorId: number;
  name: string;
  subteam: string | null;
  start: string;
  end: string;
  note: string | null;
  kind: "weekly" | "extra" | "period";
  /** For weekly slots and periods: the mentor said they can't come on this date. */
  skipped: boolean;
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
  /** The team they're helping; null = all subteams. */
  team: string | null;
  note: string | null;
};

/** "Sun, Tue, Thu", or "Every day". */
export function periodDaysLabel(weekdays: string) {
  const days = weekdays.split(",").map(Number);
  return days.length === 7 ? "Every day" : days.map((d) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d]).join(", ");
}

/** Visit periods that haven't ended by `fromDate` (one mentor's, or everyone's), soonest first. */
export function mentorPeriods(fromDate: string, userId?: number) {
  return all<MentorPeriod>(
    `SELECT p.id, p.user_id, u.name, ${MENTOR_SUBTEAMS}, p.start_date, p.end_date, p.weekdays, p.start_time, p.end_time, p.team, p.note
       FROM mentor_periods p JOIN users u ON u.id = p.user_id
      WHERE u.role = 'mentor' AND u.active = 1 AND p.end_date >= ? AND (?::int IS NULL OR p.user_id = ?)
      ORDER BY p.start_date, p.start_time, u.name`,
    fromDate,
    userId ?? null,
    userId ?? null,
  );
}

export function listMentors() {
  return all<{ id: number; name: string; subteam: string | null }>(
    `SELECT id, name, ${MENTOR_SUBTEAMS} FROM users u WHERE role = 'mentor' AND active = 1 ORDER BY lower(name)`,
  );
}

export function mentorSlots(userId?: number) {
  return all<MentorSlot>(
    `SELECT s.id, s.user_id, u.name, ${MENTOR_SUBTEAMS}, s.weekday, s.start_time, s.end_time, s.note
       FROM mentor_slots s JOIN users u ON u.id = s.user_id
      WHERE u.role = 'mentor' AND u.active = 1 AND (?::int IS NULL OR s.user_id = ?)
      ORDER BY s.weekday, s.start_time, u.name`,
    userId ?? null,
    userId ?? null,
  );
}

/** Who is expected on each day from `fromDate` for `days` days, earliest first. */
export async function mentorPlan(fromDate: string, days: number) {
  const toDate = addDays(fromDate, days - 1);
  const slots = await mentorSlots();
  const periods = (await mentorPeriods(fromDate)).filter((p) => p.start_date <= toDate);
  const changes = await all<MentorChange>(
    `SELECT c.id, c.user_id, u.name, ${MENTOR_SUBTEAMS}, c.date, c.kind, c.slot_id, c.period_id, c.start_time, c.end_time, c.note
       FROM mentor_changes c JOIN users u ON u.id = c.user_id
      WHERE u.role = 'mentor' AND u.active = 1 AND c.date BETWEEN ? AND ?`,
    fromDate,
    toDate,
  );

  const plan: { date: string; entries: PlanEntry[] }[] = [];
  for (let d = fromDate; d <= toDate; d = addDays(d, 1)) {
    const entries: PlanEntry[] = [];
    for (const s of slots.filter((s) => s.weekday === weekdayOf(d))) {
      const skip = changes.find((c) => c.kind === "skip" && c.slot_id === s.id && c.date === d);
      entries.push({
        mentorId: s.user_id,
        name: s.name,
        subteam: s.subteam,
        start: s.start_time,
        end: s.end_time,
        note: skip?.note ?? s.note,
        kind: "weekly",
        skipped: !!skip,
        slotId: s.id,
        periodId: null,
        team: null,
        changeId: skip?.id ?? null,
      });
    }
    for (const p of periods.filter((p) => p.start_date <= d && d <= p.end_date && p.weekdays.split(",").map(Number).includes(weekdayOf(d)))) {
      const skip = changes.find((c) => c.kind === "skip" && c.period_id === p.id && c.date === d);
      entries.push({
        mentorId: p.user_id,
        name: p.name,
        subteam: p.subteam,
        start: p.start_time,
        end: p.end_time,
        note: skip?.note ?? p.note,
        kind: "period",
        skipped: !!skip,
        slotId: null,
        periodId: p.id,
        team: p.team,
        changeId: skip?.id ?? null,
      });
    }
    for (const c of changes.filter((c) => c.kind === "extra" && c.date === d)) {
      entries.push({
        mentorId: c.user_id,
        name: c.name,
        subteam: c.subteam,
        start: c.start_time ?? "",
        end: c.end_time ?? "",
        note: c.note,
        kind: "extra",
        skipped: false,
        slotId: null,
        periodId: null,
        team: null,
        changeId: c.id,
      });
    }
    entries.sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name));
    plan.push({ date: d, entries });
  }
  return plan;
}
