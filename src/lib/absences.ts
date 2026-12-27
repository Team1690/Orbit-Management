import { computeAttendance } from "./attendance";
import { all, run } from "./db";
import { meetingWindow, meetingsBetween, setRsvp, type Meeting } from "./meetings";
import { today } from "./periods";

// Planned absences: a student says in advance they'll be away from one date to another, with a
// short reason. Every meeting with RSVPs in that range that they're expected at is answered
// "Can't come" with that reason (rsvps.absence_id links the answer to the absence). Saving an
// absence answers all of them, replacing earlier answers; meetings added later are answered on the
// next tick, but only if the student hasn't answered them. Deleting the absence removes the answers it
// gave to meetings that haven't started. The student can still change any single answer by hand.

export type Absence = { id: number; user_id: number; start_date: string; end_date: string; reason: string; created_at: string };

/** A student's absences that haven't ended, soonest first. */
export function upcomingAbsences(userId: number) {
  return all<Absence>("SELECT * FROM absences WHERE user_id = ? AND end_date >= ? ORDER BY start_date", userId, today());
}

/** Meetings in the absence's range that haven't started, take RSVPs and expect this student. */
async function meetingsFor(a: Absence, skip: Set<number>, now: Date) {
  const meetings = (await meetingsBetween(a.start_date, a.end_date, false)).filter((m) => m.rsvp && !skip.has(m.id) && meetingWindow(m).start > now);
  if (meetings.length === 0) return [];
  const expected = await computeAttendance(meetings, [a.user_id]);
  return meetings.filter((m) => expected.get(m.id)?.has(a.user_id));
}

/** Answers "Can't come" for the absence's meetings; `replace` also overwrites answers already given. Returns the meetings answered. */
export async function applyAbsence(a: Absence, replace: boolean, now = new Date()) {
  const answered: Meeting[] = [];
  const mine = replace ? [] : await all<{ meeting_id: number }>("SELECT meeting_id FROM rsvps WHERE user_id = ?", a.user_id);
  for (const m of await meetingsFor(a, new Set(mine.map((r) => r.meeting_id)), now)) {
    await setRsvp(m.id, a.user_id, "no", a.reason, null, null, a.id);
    answered.push(m);
  }
  return answered;
}

/** Answers meetings created since the absences were saved (weekly meetings, new one-offs). Called every minute. */
export async function applyAbsencesToNewMeetings(now = new Date()) {
  for (const a of await all<Absence>("SELECT * FROM absences WHERE end_date >= ?", today())) await applyAbsence(a, false, now);
}

/** Deletes an absence and the answers it gave to meetings that haven't started. */
export async function removeAbsence(a: Absence, now = new Date()) {
  const linked = await all<Meeting>(
    "SELECT m.* FROM rsvps r JOIN meetings m ON m.id = r.meeting_id WHERE r.absence_id = ?",
    a.id,
  );
  for (const m of linked.filter((m) => meetingWindow(m).start > now)) {
    await run("DELETE FROM rsvps WHERE meeting_id = ? AND user_id = ? AND absence_id = ?", m.id, a.user_id, a.id);
  }
  await run("DELETE FROM absences WHERE id = ?", a.id);
}
