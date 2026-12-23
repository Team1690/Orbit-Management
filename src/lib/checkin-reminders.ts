import { computeAttendance } from "./attendance";
import { all, run } from "./db";
import { meetingWindow, meetingsOn, type Meeting } from "./meetings";
import { pushToUsers } from "./push";
import { getSettings } from "./settings";
import { localParts, zonedToUtc } from "./timeutil";

// Check-in reminders, for those who check in on their own schedule:
//   - mentors, at every meeting they're expected at (they check themselves in with "I'm here");
//   - anyone coming late to a weekly slot every time (standing-lates.ts).
// The first comes when they're due: the start, or later if they said they'd be late (the RSVP's "late
// by", or the standing late's arrival time). Then one every `checkin_remind_every_hours` (0 = only the
// first) until they check in or the meeting ends. Not for those who said they can't come.
// checkin_reminders counts the reminders sent per meeting and person. Called every minute.

const HOUR = 3_600_000;

export async function sendCheckinReminders(now = new Date()) {
  const { timezone, checkin_remind_every_hours } = await getSettings();
  const meetings = (await meetingsOn(localParts(now, timezone).date)).filter((m) => {
    const { start, end } = meetingWindow(m);
    return !m.cancelled && start <= now && now < end;
  });
  if (meetings.length === 0) return;
  const attendance = await computeAttendance(meetings);
  const standing = await all<{ user_id: number; schedule_id: number; arrive_time: string }>("SELECT user_id, schedule_id, arrive_time FROM standing_lates");
  const arriveAt = new Map(standing.map((s) => [`${s.user_id}:${s.schedule_id}`, s.arrive_time]));
  const roles = new Map((await all<{ id: number; role: string }>("SELECT id, role FROM users WHERE active = 1")).map((u) => [u.id, u.role]));
  const sent = new Map(
    (await all<{ meeting_id: number; user_id: number; sent: number }>(
      `SELECT meeting_id, user_id, sent FROM checkin_reminders WHERE meeting_id IN (${meetings.map(() => "?").join(",")})`,
      ...meetings.map((m) => m.id),
    )).map((r) => [`${r.meeting_id}:${r.user_id}`, r.sent]),
  );
  const everyMs = checkin_remind_every_hours * HOUR;

  for (const m of meetings) {
    const { start, end } = meetingWindow(m);
    for (const [userId, e] of attendance.get(m.id) ?? []) {
      if (e.firstIn || e.overridden || e.rsvp?.response === "no") continue;
      const standingArrive = m.schedule_id !== null ? arriveAt.get(`${userId}:${m.schedule_id}`) : undefined;
      if (!e.mentor && !standingArrive) continue;
      // When they're due: their standing arrival, the start plus how late they said they'd be, or the start.
      const due = standingArrive
        ? zonedToUtc(m.date, standingArrive, timezone).getTime()
        : start.getTime() + (e.rsvp?.response === "late" ? (e.rsvp.late_by_min ?? 0) * 60_000 : 0);
      if (now.getTime() < due || due >= end.getTime()) continue;
      // Reminders that should have gone out by now; a missed one isn't made up, only the latest is sent.
      const owed = everyMs > 0 ? Math.floor((now.getTime() - due) / everyMs) + 1 : 1;
      const already = sent.get(`${m.id}:${userId}`) ?? 0;
      if (already >= owed) continue;
      const claimed = already
        ? await run("UPDATE checkin_reminders SET sent = ?, last_at = ? WHERE meeting_id = ? AND user_id = ? AND sent = ?", owed, now.toISOString(), m.id, userId, already)
        : await run("INSERT INTO checkin_reminders (meeting_id, user_id, sent, last_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING", m.id, userId, owed, now.toISOString());
      if (claimed.changes === 0) continue;
      await remind(m, userId, roles.get(userId) === "mentor", already === 0);
    }
  }
  // Old rows only matter for today's meetings.
  await run("DELETE FROM checkin_reminders WHERE last_at < ?", new Date(now.getTime() - 7 * 24 * HOUR).toISOString());
}

async function remind(m: Meeting, userId: number, mentor: boolean, first: boolean) {
  const payload = mentor
    ? {
        title: first ? `Here for ${m.title}? Check in` : `Still not checked in for ${m.title}`,
        body: `Tap "I'm here" on Home when you arrive, so your time counts.`,
        url: "/",
      }
    : {
        title: first ? `Here for ${m.title}? Check in` : `Still not checked in for ${m.title}`,
        body: "Scan the workshop's QR code when you arrive, so your attendance counts.",
        url: "/scan",
      };
  const delivered = await pushToUsers([userId], { ...payload, tag: `checkin-${m.id}` }).catch((err) => {
    console.error("[orbit] check-in reminder push failed", err);
    return 0;
  });
  console.info(`[orbit] check-in reminder for meeting ${m.id} to user ${userId} (${mentor ? "mentor" : "standing late"}, ${first ? "first" : "again"}): sent to ${delivered} devices`);
}
