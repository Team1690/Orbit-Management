import { computeAttendance } from "./attendance";
import { all, run } from "./db";
import { canSee } from "./meeting-access";
import { isWeekly, meetingWindow, meetingsOn, type Meeting } from "./meetings";
import { getMember } from "./members";
import { mentorPlan, plannedVisits, visitDuring, type PlannedVisit } from "./mentors";
import { pushToUsers } from "./push";
import { getSettings } from "./settings";
import { localParts, zonedToUtc } from "./timeutil";

// Check-in reminders, for those who check in on their own schedule:
//   - mentors, for each visit they planned (mentors.ts), whatever the meeting (they check themselves in
//     with "I'm here"); without a planned visit they get none;
//   - students coming late to a weekly slot every time (standing-lates.ts).
// The first comes when they said they'd arrive. Then one every `checkin_remind_every_hours` (0 = only the
// first) until they check in, or until the mentor's visit or the meeting is over. Not for students who said
// they can't come. mentor_checkin_reminders counts the reminders sent per visit, checkin_reminders per
// meeting and student. Called every minute.

const HOUR = 3_600_000;

/** Reminders that should have gone out by now; a missed one isn't made up, only the latest is sent. */
const owedBy = (now: Date, due: number, everyHours: number) => (everyHours > 0 ? Math.floor((now.getTime() - due) / (everyHours * HOUR)) + 1 : 1);

export async function sendCheckinReminders(now = new Date()) {
  const { timezone, checkin_remind_every_hours: every } = await getSettings();
  const date = localParts(now, timezone).date;
  await remindMentors(date, every, timezone, now);
  await remindStandingLates(date, every, timezone, now);
  // Old rows only matter for today.
  const old = new Date(now.getTime() - 7 * 24 * HOUR).toISOString();
  await run("DELETE FROM checkin_reminders WHERE last_at < ?", old);
  await run("DELETE FROM mentor_checkin_reminders WHERE last_at < ?", old);
}

async function remindMentors(date: string, every: number, timezone: string, now: Date) {
  const at = (time: string) => zonedToUtc(date, time, timezone).getTime();
  const due = plannedVisits((await mentorPlan(date, 1))[0].entries).filter((v) => at(v.start) <= now.getTime() && now.getTime() < at(v.end));
  if (due.length === 0) return;
  const meetings = await meetingsOn(date);
  // Here now, or came during the visit and left again.
  const visits = await all<{ user_id: number; check_out: string | null }>(
    "SELECT user_id, check_out FROM visits WHERE check_out IS NULL OR check_out > ?",
    new Date(Math.min(...due.map((v) => at(v.start)))).toISOString(),
  );
  const sent = new Map(
    (await all<{ user_id: number; start_time: string; sent: number }>("SELECT user_id, start_time, sent FROM mentor_checkin_reminders WHERE date = ?", date)).map((r) => [
      `${r.user_id}:${r.start_time}`,
      r.sent,
    ]),
  );
  for (const v of due) {
    if (visits.some((x) => x.user_id === v.mentorId && (!x.check_out || Date.parse(x.check_out) > at(v.start)))) continue;
    const owed = owedBy(now, at(v.start), every);
    const already = sent.get(`${v.mentorId}:${v.start}`) ?? 0;
    if (already >= owed) continue;
    const claimed = already
      ? await run("UPDATE mentor_checkin_reminders SET sent = ?, last_at = ? WHERE user_id = ? AND date = ? AND start_time = ? AND sent = ?", owed, now.toISOString(), v.mentorId, date, v.start, already)
      : await run("INSERT INTO mentor_checkin_reminders (user_id, date, start_time, sent, last_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING", v.mentorId, date, v.start, owed, now.toISOString());
    if (claimed.changes === 0) continue;
    // Not the name of a closed meeting they aren't invited to.
    const mentor = await getMember(v.mentorId);
    await remindMentor(v, meetings.find((m) => visitDuring(v, m) && !!mentor && canSee(m, mentor)), already === 0);
  }
}

async function remindMentor(v: PlannedVisit, meeting: Meeting | undefined, first: boolean) {
  const what = meeting ? ` for ${meeting.title}` : "";
  await send(
    v.mentorId,
    {
      title: first ? `Here${what}? Check in` : `Still not checked in${what}`,
      body: `You planned to come at ${v.start}. Tap "I'm here" on Home when you arrive, so your time counts.`,
      url: "/",
      tag: `checkin-visit-${v.start}`,
    },
    `for the ${v.start} visit of ${v.name} (${first ? "first" : "again"})`,
  );
}

async function remindStandingLates(date: string, every: number, timezone: string, now: Date) {
  const meetings = (await meetingsOn(date)).filter((m) => {
    const { start, end } = meetingWindow(m);
    return isWeekly(m) && start <= now && now < end;
  });
  if (meetings.length === 0) return;
  const standing = await all<{ user_id: number; schedule_id: number; arrive_time: string }>(
    `SELECT l.user_id, l.schedule_id, l.arrive_time FROM standing_lates l JOIN users u ON u.id = l.user_id
      WHERE u.role <> 'mentor' AND l.schedule_id IN (${meetings.map(() => "?").join(",")})`,
    ...meetings.map((m) => m.schedule_id),
  );
  if (standing.length === 0) return;
  const arriveAt = new Map(standing.map((s) => [`${s.user_id}:${s.schedule_id}`, s.arrive_time]));
  const attendance = await computeAttendance(meetings, [...new Set(standing.map((s) => s.user_id))]);
  const sent = new Map(
    (await all<{ meeting_id: number; user_id: number; sent: number }>(
      `SELECT meeting_id, user_id, sent FROM checkin_reminders WHERE meeting_id IN (${meetings.map(() => "?").join(",")})`,
      ...meetings.map((m) => m.id),
    )).map((r) => [`${r.meeting_id}:${r.user_id}`, r.sent]),
  );

  for (const m of meetings) {
    const { end } = meetingWindow(m);
    for (const [userId, e] of attendance.get(m.id) ?? []) {
      const arrive = arriveAt.get(`${userId}:${m.schedule_id}`);
      if (!arrive || e.firstIn || e.overridden || e.rsvp?.response === "no") continue;
      const due = zonedToUtc(m.date, arrive, timezone).getTime();
      if (now.getTime() < due || due >= end.getTime()) continue;
      const owed = owedBy(now, due, every);
      const already = sent.get(`${m.id}:${userId}`) ?? 0;
      if (already >= owed) continue;
      const claimed = already
        ? await run("UPDATE checkin_reminders SET sent = ?, last_at = ? WHERE meeting_id = ? AND user_id = ? AND sent = ?", owed, now.toISOString(), m.id, userId, already)
        : await run("INSERT INTO checkin_reminders (meeting_id, user_id, sent, last_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING", m.id, userId, owed, now.toISOString());
      if (claimed.changes === 0) continue;
      const first = already === 0;
      await send(
        userId,
        {
          title: first ? `Here for ${m.title}? Check in` : `Still not checked in for ${m.title}`,
          body: "Scan the workshop's QR code when you arrive, so your attendance counts.",
          url: "/scan",
          tag: `checkin-${m.id}`,
        },
        `for meeting ${m.id} to user ${userId} (standing late, ${first ? "first" : "again"})`,
      );
    }
  }
}

async function send(userId: number, payload: Parameters<typeof pushToUsers>[1], log: string) {
  const delivered = await pushToUsers([userId], payload).catch((err) => {
    console.error("[orbit] check-in reminder push failed", err);
    return 0;
  });
  console.info(`[orbit] check-in reminder ${log}: sent to ${delivered} devices`);
}
