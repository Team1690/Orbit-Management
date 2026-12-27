import { computeAttendance } from "./attendance";
import { all, one, run } from "./db";
import { LATE_BY_OPTIONS } from "./late-by";
import { meetingWindow, setRsvp, type Meeting, type ScheduleRule } from "./meetings";
import { today } from "./periods";

// Standing late arrivals: someone always comes late to one weekly slot (say, an hour late to the
// Monday 16:00 meeting, because of a class). They pick the slot, the time they arrive and a reason.
// Every upcoming meeting of that slot that takes RSVPs is answered "Late" with that reason, unless
// they already answered "Can't come" (rsvps.standing_late_id links the answer); meetings added later
// are answered on the next tick, if they haven't answered them. Their check-in reminder comes at the
// arrival time (checkin-reminders.ts), and arriving by then isn't counted as a late (attendance.ts).
// Deleting it removes the answers it gave to meetings that haven't started. Mentors don't use these:
// at weekly meetings they're due when their planned visit starts (mentors.ts).

export type StandingLate = { id: number; user_id: number; schedule_id: number; arrive_time: string; reason: string; created_at: string };
export type StandingLateWithSlot = StandingLate & Pick<ScheduleRule, "weekday" | "start_date" | "end_date" | "start_time" | "end_time" | "title">;

const SLOT_COLUMNS = "l.*, s.weekday, s.start_date, s.end_date, s.start_time, s.end_time, s.title";

/** Someone's standing lates with their weekly slot, in week order; not those of slots that were removed or are over. */
export function standingLatesOf(userId: number) {
  return all<StandingLateWithSlot>(
    `SELECT ${SLOT_COLUMNS} FROM standing_lates l JOIN schedule s ON s.id = l.schedule_id JOIN users u ON u.id = l.user_id
      WHERE l.user_id = ? AND u.role <> 'mentor' AND s.active = 1 AND (s.end_date IS NULL OR s.end_date >= ?) ORDER BY s.weekday, s.start_date, s.start_time`,
    userId,
    today(),
  );
}

export function getStandingLate(id: number) {
  return one<StandingLate>("SELECT * FROM standing_lates WHERE id = ?", id);
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** The RSVP "late by" for arriving at `arrive` to a meeting starting at `start`: the next option up (see late-by.ts). */
export function lateByFor(start: string, arrive: string) {
  const late = minutes(arrive) - minutes(start);
  return LATE_BY_OPTIONS.find((o) => o >= late) ?? LATE_BY_OPTIONS[LATE_BY_OPTIONS.length - 1];
}

/** Upcoming meetings of the slot that take RSVPs and expect this person. */
async function meetingsFor(s: StandingLate, skip: Set<number>, now: Date) {
  const meetings = (
    await all<Meeting>("SELECT * FROM meetings WHERE schedule_id = ? AND date >= ? AND cancelled = 0 AND rsvp = 1 ORDER BY date", s.schedule_id, today())
  ).filter((m) => !skip.has(m.id) && meetingWindow(m).start > now);
  if (meetings.length === 0) return [];
  const expected = await computeAttendance(meetings, [s.user_id]);
  return meetings.filter((m) => expected.get(m.id)?.has(s.user_id));
}

/** Answers "Late" for the slot's meetings; `replace` also overwrites Coming and Late answers already given. Returns the meetings answered. */
export async function applyStandingLate(s: StandingLate, replace: boolean, now = new Date()) {
  const answered: Meeting[] = [];
  const mine = await all<{ meeting_id: number; response: string }>("SELECT meeting_id, response FROM rsvps WHERE user_id = ?", s.user_id);
  const keep = new Set(mine.filter((r) => r.response === "no" || !replace).map((r) => r.meeting_id));
  for (const m of await meetingsFor(s, keep, now)) {
    await setRsvp(m.id, s.user_id, "late", s.reason, lateByFor(m.start_time, s.arrive_time), null, null, undefined, s.id);
    answered.push(m);
  }
  return answered;
}

/** Answers meetings created since the standing lates were saved (the weekly slots run ahead). Called every minute. */
export async function applyStandingLatesToNewMeetings(now = new Date()) {
  const lates = await all<StandingLate>("SELECT l.* FROM standing_lates l JOIN users u ON u.id = l.user_id WHERE u.role <> 'mentor'");
  for (const s of lates) await applyStandingLate(s, false, now);
}

/** Deletes a standing late and the answers it gave to meetings that haven't started. */
export async function removeStandingLate(s: StandingLate, now = new Date()) {
  const linked = await all<Meeting>("SELECT m.* FROM rsvps r JOIN meetings m ON m.id = r.meeting_id WHERE r.standing_late_id = ?", s.id);
  for (const m of linked.filter((m) => meetingWindow(m).start > now)) {
    await run("DELETE FROM rsvps WHERE meeting_id = ? AND user_id = ? AND standing_late_id = ?", m.id, s.user_id, s.id);
  }
  await run("DELETE FROM standing_lates WHERE id = ?", s.id);
}
