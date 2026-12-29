import { run } from "./db";
import { fmtTime, relativeDay } from "./format";
import { isWeekly, meetingWindow, meetingsBetween } from "./meetings";
import { meetingMentors, needsClosingMentor, visitTimes } from "./mentors";
import { pushToCaptains } from "./push";
import { getSettings } from "./settings";
import { addDays, localParts } from "./timeutil";

// A weekly meeting needs a mentor whose visit is marked "until close" or goes on for more than an hour after it ends
// (staysUntilClose in mentors.ts), unless it ends before 16:00 on a Sunday to Thursday (needsClosingMentor). One
// without is flagged red for
// captains and lead mentors wherever they see it, and `closing_alert_hours` before the start they get an
// alert: in the app, and as a notification (lead mentors, if their captain alerts are on). If the last
// mentor staying until close cancels after that, they get it right away; if one is found and cancels again,
// they get it again. meetings.closing_alert_at marks a meeting that's been alerted. Called every minute.

const HOUR = 3_600_000;
/** No alerts between these local hours (22:00–07:00); one due at night waits for the morning. */
const QUIET_START = 22;
const QUIET_END = 7;

export async function checkClosingMentors(now = new Date()) {
  const { closing_alert_hours: hours, timezone } = await getSettings();
  if (hours <= 0) return;
  const local = localParts(now, timezone);
  const soon = (await meetingsBetween(local.date, addDays(local.date, Math.ceil(hours / 24) + 1), false)).filter((m) => {
    const { start, end } = meetingWindow(m);
    return isWeekly(m) && end > now && start.getTime() - now.getTime() <= hours * HOUR;
  });
  const mentors = await meetingMentors(soon);
  const quiet = local.hour < QUIET_END || local.hour >= QUIET_START;

  for (const m of soon) {
    const { coming, closing } = mentors.get(m.id)!;
    if (closing || !needsClosingMentor(m)) {
      if (m.closing_alert_at) await run("UPDATE meetings SET closing_alert_at = NULL WHERE id = ?", m.id);
      continue;
    }
    if (m.closing_alert_at || quiet) continue;
    // Claim the meeting first so two ticks can't both send.
    const claimed = await run("UPDATE meetings SET closing_alert_at = ? WHERE id = ? AND closing_alert_at IS NULL", now.toISOString(), m.id);
    if (claimed.changes === 0) continue;

    const { start, end } = meetingWindow(m);
    const title = `No mentor until close: ${m.title}, ${relativeDay(m.date)} ${fmtTime(start)}`;
    const body = coming.length
      ? `Nobody stays until close (${fmtTime(end)}). Coming: ${coming.map((v) => `${v.name} (${visitTimes(v)})`).join(", ")}.`
      : `No mentor has a visit planned for it (${fmtTime(start)}–${fmtTime(end)}).`;
    await run("INSERT INTO alerts (kind, meeting_id, title, body, created_at) VALUES ('no_closing_mentor', ?, ?, ?, ?)", m.id, title, body, now.toISOString());
    const sent = await pushToCaptains({ title, body, url: `/meetings/${m.id}`, tag: `closing-${m.id}` }).catch((err) => {
      console.error("[orbit] closing mentor push failed", err);
      return 0;
    });
    console.info(`[orbit] no mentor until close at meeting ${m.id}: sent to ${sent} devices`);
  }
}
