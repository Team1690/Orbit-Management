import { addDays, localParts, zonedToUtc } from "./timeutil";
import { all, run } from "./db";
import { relativeDay } from "./format";
import { canSee } from "./meeting-access";
import { meetingsBetween } from "./meetings";
import { getMember } from "./members";
import { mentorPlan, plannedVisits, visitDuring, visitTimes } from "./mentors";
import { pushToUsers } from "./push";
import { getSettings } from "./settings";

// Mentors' announced visits (mentors.ts) reaching people:
//   notifyMentorScheduleChange  a mentor says they can't come on a date, can come after all, or adds,
//                               moves or cancels an extra visit: captains, lead mentors with captain alerts
//                               on, and the subteam leads of the mentor's subteams hear about it
//   sendMentorVisitReminders    each mentor, `mentor_reminder_hours` before each visit they announced
//                               (not 22:00–07:00; one due at night waits for the morning). Called every minute.

const HOUR = 3_600_000;
const QUIET_START = 22;
const QUIET_END = 7;

/** Captains, lead mentors with captain alerts on, and the leads of the mentor's subteams; not the mentor. */
async function scheduleAudience(mentorId: number) {
  const rows = await all<{ id: number }>(
    `SELECT id FROM users WHERE active = 1 AND id <> ? AND (
        role = 'captain'
        OR (role = 'mentor' AND lead_mentor = 1 AND staff_alerts = 1)
        OR (role = 'member' AND subteam_lead = 1 AND subteam IN (
              SELECT subteam FROM mentor_subteams WHERE user_id = ?
              UNION SELECT subteam FROM users WHERE id = ? AND subteam IS NOT NULL)))`,
    mentorId,
    mentorId,
    mentorId,
  );
  return rows.map((r) => r.id);
}

/** "Yossi Ben-Ami can't come Sunday", etc. `what` follows the name; `date` is the visit's day. */
export async function notifyMentorScheduleChange(mentor: { id: number; name: string }, what: string, date: string, body: string) {
  const to = await scheduleAudience(mentor.id);
  const title = `${mentor.name} ${what} ${relativeDay(date).replace(/^(Today|Tomorrow)$/, (d) => d.toLowerCase())}`;
  const sent = await pushToUsers(to, { title, body, url: `/calendar?view=day&date=${date}`, tag: `mentor-plan-${mentor.id}-${date}` }).catch((err) => {
    console.error("[orbit] mentor schedule push failed", err);
    return 0;
  });
  console.info(`[orbit] mentor schedule notice (${title}): ${to.length} people, sent to ${sent} devices`);
}

export async function sendMentorVisitReminders(now = new Date()) {
  const { mentor_reminder_hours: hours, timezone } = await getSettings();
  if (hours <= 0) return;
  const local = localParts(now, timezone);
  if (local.hour < QUIET_END || local.hour >= QUIET_START) return;

  const meetings = await meetingsBetween(local.date, addDays(local.date, 1), false);
  for (const day of await mentorPlan(local.date, 2)) {
    for (const e of plannedVisits(day.entries)) {
      const left = zonedToUtc(day.date, e.start, timezone).getTime() - now.getTime();
      if (left <= 0 || left > hours * HOUR) continue;
      // Claim it first so two ticks can't both send.
      const claimed = await run(
        "INSERT INTO mentor_visit_reminders (user_id, date, start_time, sent_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
        e.mentorId,
        day.date,
        e.start,
        now.toISOString(),
      );
      if (claimed.changes === 0) continue;
      // Already here (came early): nothing to remind.
      if ((await all("SELECT 1 FROM visits WHERE user_id = ? AND check_out IS NULL", e.mentorId)).length) continue;
      // Not the name of a closed meeting they aren't invited to.
      const mentor = await getMember(e.mentorId);
      const during = meetings.find((m) => m.date === day.date && visitDuring(e, m) && !!mentor && canSee(m, mentor));
      const sent = await pushToUsers([e.mentorId], {
        title: `${relativeDay(day.date)} at ${e.start}: you're coming in`,
        body: `${visitTimes(e)}${during ? `, ${during.title}` : ""}${e.note ? ` · ${e.note}` : ""}. Can't make it? Say so in the Calendar so the team knows.`,
        url: `/calendar?view=day&date=${day.date}`,
        tag: `mentor-visit-${day.date}`,
      }).catch((err) => {
        console.error("[orbit] mentor visit reminder push failed", err);
        return 0;
      });
      console.info(`[orbit] mentor visit reminder for ${e.name} (${day.date} ${e.start}): sent to ${sent} devices`);
    }
  }
  await run("DELETE FROM mentor_visit_reminders WHERE date < ?", addDays(local.date, -7));
}
