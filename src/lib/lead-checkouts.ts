import { isStaff } from "./auth";
import { all, run } from "./db";
import { fmtTime } from "./format";
import { isInvited } from "./meeting-access";
import { meetingWindow, meetingsOn, type Meeting } from "./meetings";
import { listMembers, onTeam, type Member } from "./members";
import { pushToUsers } from "./push";
import { getSettings } from "./settings";
import { teamsViewed } from "./subteam-view";
import { localParts } from "./timeutil";
import { presentNow } from "./visits";

// Members can't check themselves out when a meeting ends, and forget to ask. So `lead_checkout_reminder_min`
// before every meeting with check-in ends, the captains, lead mentors and subteam leads who are there get which
// members of their own subteams are still checked in. Captains and lead mentors can check out anyone: without a
// subteam they get everyone, and they also get the members nobody else there is reminded about. Lead mentors who
// turned captain alerts off don't get it. Once per meeting (meetings.checkout_reminder_at); called every minute.
// After the meeting, checkout-reminders.ts follows up on who is still checked in.

const MINUTE = 60_000;

const names = (list: Member[]) => [...list].sort((a, b) => a.name.localeCompare(b.name)).map((p) => p.name);

export async function remindLeadsToCheckOut(now = new Date()) {
  const { lead_checkout_reminder_min: before, timezone } = await getSettings();
  if (before <= 0) return;
  const meetings = await meetingsOn(localParts(now, timezone).date);
  const due = meetings.filter((m) => {
    const { start, end } = meetingWindow(m);
    return !m.no_checkin && !m.checkout_reminder_at && now >= start && now < end && now.getTime() >= end.getTime() - before * MINUTE;
  });
  if (due.length === 0) return;

  const volunteered = new Map<number, Set<number>>();
  for (const v of await all<{ meeting_id: number; user_id: number }>(
    "SELECT v.meeting_id, v.user_id FROM volunteers v JOIN meetings m ON m.id = v.meeting_id WHERE m.date = ?",
    due[0].date,
  )) {
    volunteered.set(v.user_id, (volunteered.get(v.user_id) ?? new Set()).add(v.meeting_id));
  }
  const invited = (m: Meeting, p: Member) => isInvited(m, p, volunteered.get(p.id));
  const present = new Set((await presentNow()).map((p) => p.user_id));
  const here = (await listMembers()).filter((p) => present.has(p.id));

  for (const m of due) {
    const claimed = await run("UPDATE meetings SET checkout_reminder_at = ? WHERE id = ? AND checkout_reminder_at IS NULL", now.toISOString(), m.id);
    if (claimed.changes === 0) continue;
    const there = here.filter((p) => !!m.open_to_all || invited(m, p));
    // Someone expected at another meeting that goes on after this one isn't leaving yet.
    const next = meetings.filter((x) => x.id !== m.id && x.start_time <= m.end_time && x.end_time > m.end_time);
    const leaving = there.filter((p) => p.role === "member" && !p.subteam_lead && !next.some((x) => invited(x, p)));
    if (leaving.length === 0) continue;

    const leads = there.filter((p) => (p.role === "member" && !!p.subteam_lead) || p.role === "captain" || (isStaff(p) && !!p.staff_alerts));
    const covered = leads.flatMap(teamsViewed);
    const nobodys = leaving.filter((p) => !covered.some((team) => onTeam(p, team)));
    let sent = 0;
    for (const lead of leads) {
      const teams = teamsViewed(lead);
      const theirs = isStaff(lead) && teams.length === 0 ? leaving : leaving.filter((p) => teams.some((team) => onTeam(p, team)));
      const others = isStaff(lead) ? nobodys.filter((p) => !theirs.includes(p)) : [];
      if (theirs.length + others.length === 0) continue;
      const whose = theirs.length === 0 || teams.length === 0 ? "the" : teams.length === 1 ? `your ${teams[0]}` : "your subteams'";
      const body = [
        `${m.title} ends at ${fmtTime(meetingWindow(m).end)}. Check them out before they leave.`,
        theirs.length > 0 && `Still checked in: ${names(theirs).join(", ")}.`,
        others.length > 0 && `With no lead here: ${names(others).join(", ")}.`,
      ];
      sent += await pushToUsers([lead.id], {
        title: `Check out ${whose} members (${theirs.length + others.length})`,
        body: body.filter(Boolean).join(" "),
        url: isStaff(lead) ? "/dashboard" : "/subteam",
        tag: `lead-checkout-${m.id}`,
      }).catch((err) => {
        console.error("[orbit] lead check-out push failed", err);
        return 0;
      });
    }
    console.info(`[orbit] check-out reminder before the end of meeting ${m.id}: ${leads.length} leads there, ${leaving.length} members, sent to ${sent} devices`);
  }
}
