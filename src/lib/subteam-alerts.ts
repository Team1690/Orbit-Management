import { parseAudience } from "./audience";
import { all } from "./db";
import { fmtDate, relativeDay } from "./format";
import { lateByLabel } from "./late-by";
import type { Meeting, RsvpResponse } from "./meetings";
import { pushToUsers } from "./push";

// Subteam leads who turned it on in Profile get a notification when someone in their subteam answers
// Can't come, Late or Leaving early, for a meeting the whole team or their subteam is invited to.
// Only news is sent: saving the same answer again, or going from Late to Coming, sends nothing.

type Answer = { response: RsvpResponse; note: string | null; late_by_min: number | null; leaving_early: string | null };
type Student = { id: number; name: string; subteam: string | null };

/** Whether the whole team or this subteam is invited (not just picked people or other teams). */
export function subteamInvited(meeting: Pick<Meeting, "audience">, subteam: string) {
  const audience = parseAudience(meeting.audience);
  return !audience || audience.teams.includes(subteam);
}

/** Leads of this subteam who want these notifications, apart from the student themself. */
function leadsOf(subteam: string, exceptId: number) {
  return all<{ id: number }>(
    `SELECT id FROM users WHERE active = 1 AND role = 'member' AND subteam_lead = 1 AND subteam_alerts = 1
       AND subteam = ? AND id <> ?`,
    subteam,
    exceptId,
  );
}

/** Tells the student's subteam leads about a new Can't come, Late or Leaving early answer. */
export async function notifySubteamLeads(meeting: Meeting, student: Student, before: Answer | null, after: Answer) {
  if (!student.subteam || !subteamInvited(meeting, student.subteam)) return;
  const cantCome = after.response === "no" && before?.response !== "no";
  const late = after.response === "late" && (before?.response !== "late" || before.late_by_min !== after.late_by_min);
  const leaving = after.response !== "no" && !!after.leaving_early && after.leaving_early !== before?.leaving_early;
  if (!cantCome && !late && !leaving) return;

  const leads = await leadsOf(student.subteam, student.id);
  if (leads.length === 0) return;

  const what = cantCome
    ? "can't come"
    : late && leaving
      ? `will be late (${lateByLabel(after.late_by_min ?? 10).toLowerCase()}) and leave early`
      : late
        ? `will be late (${lateByLabel(after.late_by_min ?? 10).toLowerCase()})`
        : "is leaving early";
  const reason = cantCome || (late && !leaving) ? after.note : after.leaving_early;
  const when = `${meeting.title}, ${relativeDay(meeting.date)} ${meeting.start_time}`;
  const sent = await pushToUsers(
    leads.map((l) => l.id),
    {
      title: `${student.name} ${what}`,
      body: reason ? `${when}: "${reason}"` : when,
      url: "/subteam",
      tag: `subteam-${meeting.id}-${student.id}`,
    },
  ).catch((err) => {
    console.error("[orbit] subteam lead push failed", err);
    return 0;
  });
  console.info(`[orbit] subteam alert for meeting ${meeting.id} (${student.name} ${what}): ${leads.length} leads, sent to ${sent} devices`);
}

/** One notification for a planned absence, listing how many of the subteam's meetings it answers "Can't come". */
export async function notifySubteamLeadsOfAbsence(
  meetings: Meeting[],
  student: Student,
  absence: { start_date: string; end_date: string; reason: string },
) {
  if (!student.subteam) return;
  const relevant = meetings.filter((m) => subteamInvited(m, student.subteam!));
  if (relevant.length === 0) return;
  const leads = await leadsOf(student.subteam, student.id);
  if (leads.length === 0) return;
  const dates =
    absence.start_date === absence.end_date ? fmtDate(absence.start_date) : `${fmtDate(absence.start_date)} – ${fmtDate(absence.end_date)}`;
  await pushToUsers(
    leads.map((l) => l.id),
    {
      title: `${student.name} will be away ${dates}`,
      body: `Can't come to ${relevant.length} meeting${relevant.length === 1 ? "" : "s"}: "${absence.reason}"`,
      url: "/subteam",
      tag: `subteam-absence-${student.id}-${absence.start_date}`,
    },
  ).catch((err) => console.error("[orbit] subteam lead push failed", err));
}
