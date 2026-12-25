import { computeAttendance, countsTowardTotals, summarize, totalsFrom, type AttendanceEntry } from "./attendance";
import { all } from "./db";
import { isWeekly, meetingWindow, meetingsBetween, type Meeting } from "./meetings";
import { mentorPlan, plannedVisits, visitDuring, type PlanEntry } from "./mentors";
import { getSettings } from "./settings";
import { zonedToUtc } from "./timeutil";
import { visitsBetween } from "./visits";

// A mentor's own attendance: only what they planned to come to counts, on their page, their home screen
// and the members list. That's each planned visit (a weekly time, a visit period, an extra visit), also on
// a day without a meeting, and each one-off meeting they answered Coming or Late. Meetings they had no
// visit for, and one-off meetings they didn't answer or can't come to, don't count for or against them.
// A visit during a weekly meeting takes that meeting's entry, so a captain's correction there counts. Not
// coming when the meeting was cancelled isn't held against them either.

export type VisitRecord = {
  key: string;
  date: string;
  start: string;
  end: string;
  untilClose: boolean;
  /** The meeting it's for: the weekly (or else one-off) meeting during it. */
  meeting: Meeting | null;
  /** They answered this one-off meeting's RSVP rather than planning a visit. */
  fromRsvp: boolean;
  note: string | null;
  /** They said they can't come: shown, but not counted. */
  skipped: boolean;
  away: string | null;
  entry: AttendanceEntry;
  lastOut: string | null;
  over: boolean;
};

const emptyEntry = { notice: false, firstIn: null, rsvp: null, overridden: false, overrideNote: null, missedCheckout: false, mentor: true, plannedLate: false };

/** Each mentor's planned visits (and one-off meetings they said they'd come to) from one date to another, earliest first. */
export async function mentorRecords(fromDate: string, toDate: string, userIds?: number[], now = Date.now()) {
  const { mentors_expected_from, late_grace_min, timezone } = await getSettings();
  const out = new Map<number, VisitRecord[]>();
  const from = mentors_expected_from > fromDate ? mentors_expected_from : fromDate;
  if (from > toDate) return out;
  const mentors = new Set(
    (await all<{ id: number }>("SELECT id FROM users WHERE role = 'mentor' AND active = 1")).map((u) => u.id).filter((id) => !userIds || userIds.includes(id)),
  );
  if (mentors.size === 0) return out;

  const days = Math.round((Date.parse(toDate) - Date.parse(from)) / 86_400_000) + 1;
  const [plan, allMeetings, checkIns] = await Promise.all([
    mentorPlan(from, days),
    meetingsBetween(from, toDate),
    visitsBetween(zonedToUtc(from, "00:00", timezone), zonedToUtc(toDate, "23:59", timezone)),
  ]);
  const meetings = allMeetings.filter((m) => !m.cancelled);
  const attendance = await computeAttendance(meetings, [...mentors]);
  const add = (userId: number, r: VisitRecord) => out.set(userId, [...(out.get(userId) ?? []), r]);

  for (const day of plan) {
    const today = meetings.filter((m) => m.date === day.date);
    const covered = new Set<string>();
    const visits = plannedVisits(day.entries).filter((v) => mentors.has(v.mentorId));
    for (const [i, v] of visits.entries()) {
      const during = today.filter((m) => visitDuring(v, m));
      const entryAt = (m: Meeting) => attendance.get(m.id)?.get(v.mentorId);
      const weekly = during.find((m) => isWeekly(m) && entryAt(m));
      // A one-off meeting they're invited to during the visit: its RSVP shows, and a captain's correction there counts.
      const oneOff = during.find((m) => !isWeekly(m) && entryAt(m));
      const meeting = weekly ?? oneOff ?? null;
      for (const m of during) covered.add(`${m.id}:${v.mentorId}`);

      const start = zonedToUtc(day.date, v.start, timezone).getTime();
      const end = zonedToUtc(day.date, v.end, timezone).getTime();
      const mine = checkIns.filter(
        (c) => c.user_id === v.mentorId && Date.parse(c.check_in) < end && (c.check_out ? Date.parse(c.check_out) : now) > start,
      );
      const firstIn = mine[0]?.check_in ?? null;
      const own: AttendanceEntry = {
        ...emptyEntry,
        status:
          firstIn !== null
            ? Date.parse(firstIn) <= start + late_grace_min * 60_000
              ? "present"
              : "late"
            : now < start
              ? "upcoming"
              : now < end
                ? "missing"
                : "absent",
        firstIn,
        rsvp: oneOff ? (entryAt(oneOff)?.rsvp ?? null) : null,
        missedCheckout: mine.some((c) => c.out_method === "missed"),
        visit: { start: v.start, end: v.end, untilClose: v.untilClose },
      };
      if (own.status === "absent" && during.length === 0 && allMeetings.some((m) => m.cancelled && m.date === day.date && visitDuring(v, m))) continue;
      const fromMeeting = weekly ? entryAt(weekly) : oneOff && entryAt(oneOff)?.overridden ? entryAt(oneOff) : undefined;
      add(v.mentorId, {
        key: `${day.date}-${v.mentorId}-${i}`,
        date: day.date,
        start: v.start,
        end: v.end,
        untilClose: v.untilClose,
        meeting,
        fromRsvp: false,
        note: v.note,
        skipped: false,
        away: null,
        entry: fromMeeting ?? own,
        lastOut: mine.at(-1)?.check_out ?? null,
        over: end <= now,
      });
    }

    const skippedOnce = (e: PlanEntry) => e.skipped && mentors.has(e.mentorId) && !visits.some((v) => v.mentorId === e.mentorId && v.start < e.end && v.end > e.start);
    for (const e of day.entries.filter(skippedOnce)) {
      add(e.mentorId, {
        key: `${day.date}-${e.key}`,
        date: day.date,
        start: e.start,
        end: e.end,
        untilClose: e.untilClose,
        meeting: today.find((m) => isWeekly(m) && visitDuring(e, m)) ?? null,
        fromRsvp: false,
        note: e.note,
        skipped: true,
        away: e.away,
        entry: { ...emptyEntry, status: "not_required", visit: null },
        lastOut: null,
        over: zonedToUtc(day.date, e.end, timezone).getTime() <= now,
      });
    }

    for (const m of today.filter((m) => !isWeekly(m))) {
      for (const [userId, entry] of attendance.get(m.id) ?? []) {
        if (covered.has(`${m.id}:${userId}`) || !entry.rsvp || entry.rsvp.response === "no") continue;
        const { start, end } = meetingWindow(m);
        const mine = checkIns.filter(
          (c) => c.user_id === userId && Date.parse(c.check_in) < end.getTime() && (c.check_out ? Date.parse(c.check_out) : now) > start.getTime(),
        );
        add(userId, {
          key: `${day.date}-rsvp-${m.id}`,
          date: day.date,
          start: m.start_time,
          end: m.end_time,
          untilClose: false,
          meeting: m,
          fromRsvp: true,
          note: null,
          skipped: false,
          away: null,
          entry,
          lastOut: mine.at(-1)?.check_out ?? null,
          over: end.getTime() <= now,
        });
      }
    }
  }
  for (const list of out.values()) list.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
  return out;
}

/** Totals over a mentor's records: visits that are over, without the ones they said they can't make. */
export function recordTotals(records: VisitRecord[], userId: number) {
  const counted = records.filter((r) => r.over && !r.skipped && r.entry.status !== "not_required" && (!r.meeting || !r.fromRsvp || countsTowardTotals(r.meeting)));
  return totalsFrom(counted.map((r) => new Map([[userId, r.entry]])));
}

/** Attendance totals from one date to another: students over the meetings they're expected at, mentors over what they planned to come to. */
export async function periodTotals(fromDate: string, toDate: string, userIds?: number[]) {
  const totals = await summarize(await meetingsBetween(fromDate, toDate, false), userIds);
  const mentors = await all<{ id: number }>("SELECT id FROM users WHERE role = 'mentor'");
  if (!mentors.some((m) => !userIds || userIds.includes(m.id))) return totals;
  for (const m of mentors) totals.delete(m.id);
  for (const [userId, records] of await mentorRecords(fromDate, toDate, userIds)) {
    for (const [id, summary] of recordTotals(records, userId)) totals.set(id, summary);
  }
  return totals;
}
