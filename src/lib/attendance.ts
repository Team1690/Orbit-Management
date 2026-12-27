import { inAudience, parseAudience } from "./audience";
import { all } from "./db";
import { isWeekly, meetingWindow, rsvpsFor, type Meeting, type Rsvp } from "./meetings";
import { meetingMentors, type PlannedVisit } from "./mentors";
import { getSettings } from "./settings";
import { zonedToUtc } from "./timeutil";
import { type Visit } from "./visits";

// Who is expected: the meeting's audience plus its volunteers (volunteers.ts). At one-off meetings
// mentors are expected like students (every one of their subteams counts). At weekly meetings a mentor
// is expected when they planned a visit during it (mentors.ts), whoever the meeting is for: they have no
// RSVP there, and are due when they said they'd arrive. Entries say who is a mentor, so pages and totals
// that are about students can leave them out; a mentor's own totals are in mentor-attendance.ts.
// Attendance is derived, not stored: check-ins decide present/late/absent, an RSVP of
// "late" or "no" sent before the start counts as advance notice, and a captain's
// override wins over both. Someone who always arrives late to a weekly slot (standing-lates.ts)
// and checks in by that time is late but "planned": it doesn't count toward their lates.

export type AttendanceStatus =
  | "present"
  | "late"
  | "absent"
  | "upcoming" // meeting hasn't started
  | "missing" // meeting in progress, not here yet
  | "not_required"; // optional meeting, didn't come

export type AttendanceEntry = {
  status: AttendanceStatus;
  notice: boolean;
  firstIn: string | null;
  rsvp: Rsvp | null;
  overridden: boolean;
  overrideNote: string | null;
  /** Their visit for this meeting was closed as "left without checking out". */
  missedCheckout: boolean;
  /** A mentor: left out of the students' numbers. */
  mentor: boolean;
  /** For mentors: their planned visit during the meeting. At weekly meetings it's what they're expected by. */
  visit: Pick<PlannedVisit, "start" | "end" | "untilClose"> | null;
  /** Late, but by their standing late arrival to this weekly slot: not counted as a late. */
  plannedLate: boolean;
};

type Override = { meeting_id: number; user_id: number; status: "present" | "late" | "absent"; notice: number; note: string | null };
type Member = { id: number; created_at: string; role: string; subteam: string | null; teams: string | null; mentor_subteams: string | null };

/** Who each person is, for working out which meetings they're expected at. */
const MEMBER_COLUMNS = `id, created_at, role, subteam, (SELECT string_agg(team, '|') FROM member_teams t WHERE t.user_id = users.id) AS teams,
  (SELECT string_agg(subteam, '|') FROM mentor_subteams ms WHERE ms.user_id = users.id) AS mentor_subteams`;

function inList(n: number) {
  return Array.from({ length: n }, () => "?").join(",");
}

/** Attendance for each meeting × active member or mentor the meeting is for, who had joined by then. */
export async function computeAttendance(meetings: Meeting[], memberIds?: number[]) {
  const result = new Map<number, Map<number, AttendanceEntry>>();
  if (meetings.length === 0) return result;

  const now = Date.now();
  const { late_grace_min, timezone, mentors_expected_from } = await getSettings();
  const graceMs = late_grace_min * 60_000;
  const windows = new Map(meetings.map((m) => [m.id, meetingWindow(m)]));
  const ids = meetings.map((m) => m.id);

  const members = memberIds?.length === 0 ? [] : memberIds
    ? await all<Member>(`SELECT ${MEMBER_COLUMNS} FROM users WHERE active = 1 AND role <> 'info' AND id IN (${inList(memberIds.length)})`, ...memberIds)
    : await all<Member>(`SELECT ${MEMBER_COLUMNS} FROM users WHERE active = 1 AND role <> 'info'`);
  // A mentor's main subteams count like a student's subteam.
  const memberTeams = new Map(
    members.map((u) => [u.id, [...(u.teams ? u.teams.split("|") : []), ...(u.mentor_subteams ? u.mentor_subteams.split("|") : [])]]),
  );

  // Mentors' planned visits during each meeting: "meetingId:userId" → the visit.
  const planned = new Map<string, PlannedVisit>();
  if (members.some((u) => u.role === "mentor")) {
    for (const [id, { coming }] of await meetingMentors(meetings)) for (const v of coming) planned.set(`${id}:${v.mentorId}`, v);
  }
  const localTime = (m: Meeting, time: string) => zonedToUtc(m.date, time, timezone).getTime();
  // A mentor's visit can start before the meeting or end after it.
  const byId = new Map(meetings.map((m) => [m.id, m]));
  const visitTimesOf = [...planned].map(([key, v]) => {
    const m = byId.get(Number(key.split(":")[0]))!;
    return { from: localTime(m, v.start), to: localTime(m, v.end) };
  });
  const minStart = Math.min(...[...windows.values()].map((w) => w.start.getTime()), ...visitTimesOf.map((v) => v.from));
  const maxEnd = Math.max(...[...windows.values()].map((w) => w.end.getTime()), ...visitTimesOf.map((v) => v.to));

  // Standing late arrivals for the weekly slots these meetings came from: "userId:scheduleId" → arrive_time.
  const scheduleIds = [...new Set(meetings.map((m) => m.schedule_id).filter((s): s is number => s !== null))];
  const standing = new Map(
    scheduleIds.length
      ? (
          await all<{ user_id: number; schedule_id: number; arrive_time: string }>(
            `SELECT l.user_id, l.schedule_id, l.arrive_time FROM standing_lates l JOIN users u ON u.id = l.user_id
              WHERE u.role <> 'mentor' AND l.schedule_id IN (${inList(scheduleIds.length)})`,
            ...scheduleIds,
          )
        ).map((s) => [`${s.user_id}:${s.schedule_id}`, s.arrive_time])
      : [],
  );

  const visitsByUser = new Map<number, Visit[]>();
  for (const v of await all<Visit>(
    "SELECT * FROM visits WHERE check_in < ? AND (check_out IS NULL OR check_out > ?)",
    new Date(maxEnd).toISOString(),
    new Date(minStart).toISOString(),
  )) {
    const list = visitsByUser.get(v.user_id) ?? [];
    list.push(v);
    visitsByUser.set(v.user_id, list);
  }

  const rsvps = new Map((await rsvpsFor(ids)).map((r) => [`${r.meeting_id}:${r.user_id}`, r]));
  const volunteered = new Set(
    (await all<{ meeting_id: number; user_id: number }>(`SELECT meeting_id, user_id FROM volunteers WHERE meeting_id IN (${inList(ids.length)})`, ...ids)).map(
      (v) => `${v.meeting_id}:${v.user_id}`,
    ),
  );
  const overrides = new Map(
    (await all<Override>(`SELECT * FROM attendance_overrides WHERE meeting_id IN (${inList(ids.length)})`, ...ids)).map((o) => [
      `${o.meeting_id}:${o.user_id}`,
      o,
    ]),
  );

  for (const m of meetings) {
    const { start, end } = windows.get(m.id)!;
    const audience = parseAudience(m.audience);
    const row = new Map<number, AttendanceEntry>();
    for (const member of members) {
      if (Date.parse(member.created_at) > end.getTime()) continue;
      const mentor = member.role === "mentor";
      // Mentors weren't expected at meetings before they joined the meeting flow.
      if (mentor && m.date < mentors_expected_from) continue;
      const key = `${m.id}:${member.id}`;
      const visit = mentor ? (planned.get(key) ?? null) : null;
      /** Expected by their planned visit: a mentor at a weekly meeting. */
      const byVisit = mentor && isWeekly(m);
      if (byVisit ? !visit : !volunteered.has(key) && !inAudience(audience, { id: member.id, subteam: member.subteam, teams: memberTeams.get(member.id)! })) continue;
      const rsvp = byVisit ? null : (rsvps.get(key) ?? null);
      // When they're due and when it's too late: the meeting's times, or their visit's.
      const dueAt = byVisit ? localTime(m, visit!.start) : start.getTime();
      const overAt = byVisit ? localTime(m, visit!.end) : end.getTime();
      const from = Math.min(start.getTime(), dueAt);
      const to = Math.max(end.getTime(), overAt);

      let firstIn: number | null = null;
      let missedCheckout = false;
      for (const v of visitsByUser.get(member.id) ?? []) {
        const vin = Date.parse(v.check_in);
        const vout = v.check_out ? Date.parse(v.check_out) : now;
        if (vin >= to || vout <= from) continue;
        if (firstIn === null || vin < firstIn) firstIn = vin;
        if (v.out_method === "missed") missedCheckout = true;
      }

      const override = overrides.get(key);
      let status: AttendanceStatus;
      let notice = !!rsvp && rsvp.response !== "yes" && rsvp.responded_at < start.toISOString();
      if (override) {
        status = override.status;
        notice = !!override.notice;
      } else if (firstIn !== null) {
        status = firstIn <= dueAt + graceMs ? "present" : "late";
      } else if (m.no_checkin && rsvp && rsvp.response !== "no" && now >= start.getTime()) {
        // A meeting without check-in: answering Coming or Late counts as being there.
        status = "present";
      } else if (now < dueAt) {
        status = "upcoming";
      } else if (now < overAt && !m.no_checkin) {
        status = "missing";
      } else {
        status = m.mandatory ? "absent" : "not_required";
      }
      if (status === "present") notice = false;
      // A standing late arrival to this weekly slot is notice (even where the meeting takes no RSVPs):
      // while they're not due yet, and when they come late. Late by no later than then is "planned".
      const arriveAt = m.schedule_id !== null ? standing.get(`${member.id}:${m.schedule_id}`) : undefined;
      const arriveMs = arriveAt ? zonedToUtc(m.date, arriveAt, timezone).getTime() + graceMs : null;
      if (!override && arriveMs !== null && ((status === "missing" && now <= arriveMs) || status === "late")) notice = true;
      const plannedLate = !override && status === "late" && arriveMs !== null && firstIn !== null && firstIn <= arriveMs;

      row.set(member.id, {
        status,
        notice,
        firstIn: firstIn === null ? null : new Date(firstIn).toISOString(),
        rsvp,
        overridden: !!override,
        missedCheckout,
        overrideNote: override?.note ?? null,
        mentor,
        visit: visit && { start: visit.start, end: visit.end, untilClose: visit.untilClose },
        plannedLate,
      });
    }
    result.set(m.id, row);
  }
  return result;
}

export type AttendanceSummary = {
  meetings: number;
  present: number;
  /** Late arrivals, not counting planned ones (see plannedLate). */
  late: number;
  lateNotice: number;
  /** Late by their standing late arrival: counted as attended, not as late. */
  plannedLate: number;
  absent: number;
  absentNotice: number;
  /** Said "coming" but didn't show and didn't update their RSVP. */
  noShows: number;
  /** (present + late) / meetings, or null when there were no meetings. */
  rate: number | null;
};

const emptySummary = (): AttendanceSummary => ({
  meetings: 0,
  present: 0,
  late: 0,
  lateNotice: 0,
  plannedLate: 0,
  absent: 0,
  absentNotice: 0,
  noShows: 0,
  rate: null,
});

/** Whether a meeting counts toward attendance totals: finished, mandatory and not cancelled. */
export function countsTowardTotals(m: Meeting, now = Date.now()) {
  return !!m.mandatory && !m.cancelled && meetingWindow(m).end.getTime() <= now;
}

/** Per-member totals over finished, mandatory, non-cancelled meetings. */
export async function summarize(meetings: Meeting[], memberIds?: number[]) {
  const now = Date.now();
  const attendance = await computeAttendance(
    meetings.filter((m) => countsTowardTotals(m, now)),
    memberIds,
  );
  return totalsFrom(attendance.values());
}

/** Per-member totals from computeAttendance rows; pass only meetings that count (countsTowardTotals). */
export function totalsFrom(rows: Iterable<Map<number, AttendanceEntry>>) {
  const totals = new Map<number, AttendanceSummary>();
  for (const row of rows) {
    for (const [userId, e] of row) {
      const s = totals.get(userId) ?? emptySummary();
      s.meetings += 1;
      if (e.status === "present") s.present += 1;
      if (e.status === "late" && e.plannedLate) s.plannedLate += 1;
      else if (e.status === "late") {
        s.late += 1;
        if (e.notice) s.lateNotice += 1;
      }
      if (e.status === "absent") {
        s.absent += 1;
        if (e.notice) s.absentNotice += 1;
        else if (e.rsvp?.response === "yes") s.noShows += 1;
      }
      totals.set(userId, s);
    }
  }
  for (const s of totals.values()) s.rate = s.meetings ? (s.present + s.late + s.plannedLate) / s.meetings : null;
  return totals;
}

export function summaryFor(totals: Map<number, AttendanceSummary>, userId: number) {
  return totals.get(userId) ?? emptySummary();
}
