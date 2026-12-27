import { parseAudience } from "./audience";
import { all } from "./db";
import { fmtDate, relativeDay } from "./format";
import { lateByLabel } from "./late-by";
import type { Meeting, RsvpResponse } from "./meetings";
import { pushToUsers, type PushPayload } from "./push";

// A subteam's students' Can't come, Late and Leaving early answers, for a meeting the whole team or
// their subteam is invited to, go to whoever turned these notifications on in Profile:
//   - subteam leads, for their subteam (they open the Subteam page);
//   - mentors, for every subteam they mentor, with one switch;
//   - lead mentors, for each main subteam they pick (subteam_alert_choices).
// Mentors open the day in the Calendar. Only news is sent: saving the same answer again, or going
// from Late to Coming, sends nothing.

type Answer = { response: RsvpResponse; note: string | null; late_by_min: number | null; leaving_early: string | null };
type Student = { id: number; name: string; subteam: string | null };

/** Whether the whole team or this subteam is invited (not just picked people or other teams). */
export function subteamInvited(meeting: Pick<Meeting, "audience">, subteam: string) {
  const audience = parseAudience(meeting.audience);
  return !audience || audience.teams.includes(subteam);
}

/** Who wants this subteam's notifications, apart from the student themself: leads, and mentors (lead mentors by choice). */
async function followersOf(subteam: string, exceptId: number) {
  const rows = await all<{ id: number; role: string }>(
    `SELECT id, role FROM users u WHERE active = 1 AND id <> ? AND (
       (role = 'member' AND subteam_lead = 1 AND subteam_alerts = 1 AND subteam = ?)
       OR (role = 'mentor' AND lead_mentor = 0 AND subteam_alerts = 1
           AND EXISTS (SELECT 1 FROM mentor_subteams ms WHERE ms.user_id = u.id AND ms.subteam = ?))
       OR (role = 'mentor' AND lead_mentor = 1
           AND EXISTS (SELECT 1 FROM subteam_alert_choices c WHERE c.user_id = u.id AND c.subteam = ?)))`,
    exceptId,
    subteam,
    subteam,
    subteam,
  );
  return { leads: rows.filter((r) => r.role === "member").map((r) => r.id), mentors: rows.filter((r) => r.role === "mentor").map((r) => r.id) };
}

/** Sends to the leads (to the Subteam page) and the mentors (to `mentorUrl`); returns how many people. */
async function send(subteam: string, exceptId: number, payload: Omit<PushPayload, "url">, mentorUrl: string, log: string) {
  const { leads, mentors } = await followersOf(subteam, exceptId);
  if (leads.length + mentors.length === 0) return;
  const fail = (err: unknown) => {
    console.error("[orbit] subteam alert push failed", err);
    return 0;
  };
  const sent =
    (leads.length ? await pushToUsers(leads, { ...payload, url: "/subteam" }).catch(fail) : 0) +
    (mentors.length ? await pushToUsers(mentors, { ...payload, url: mentorUrl }).catch(fail) : 0);
  console.info(`[orbit] subteam alert ${log}: ${leads.length} leads, ${mentors.length} mentors, sent to ${sent} devices`);
}

const dayUrl = (date: string) => `/calendar?view=day&date=${date}`;

/** Tells the student's subteam followers about a new Can't come, Late or Leaving early answer. */
export async function notifySubteamLeads(meeting: Meeting, student: Student, before: Answer | null, after: Answer) {
  if (!student.subteam || !subteamInvited(meeting, student.subteam)) return;
  const cantCome = after.response === "no" && before?.response !== "no";
  const late = after.response === "late" && (before?.response !== "late" || before.late_by_min !== after.late_by_min);
  const leaving = after.response !== "no" && !!after.leaving_early && after.leaving_early !== before?.leaving_early;
  if (!cantCome && !late && !leaving) return;

  const what = cantCome
    ? "can't come"
    : late && leaving
      ? `will be late (${lateByLabel(after.late_by_min ?? 10).toLowerCase()}) and leave early`
      : late
        ? `will be late (${lateByLabel(after.late_by_min ?? 10).toLowerCase()})`
        : "is leaving early";
  const reason = cantCome || (late && !leaving) ? after.note : after.leaving_early;
  const when = `${meeting.title}, ${relativeDay(meeting.date)} ${meeting.start_time}`;
  await send(
    student.subteam,
    student.id,
    { title: `${student.name} ${what}`, body: reason ? `${when}: "${reason}"` : when, tag: `subteam-${meeting.id}-${student.id}` },
    dayUrl(meeting.date),
    `for meeting ${meeting.id} (${student.name} ${what})`,
  );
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
  const dates =
    absence.start_date === absence.end_date ? fmtDate(absence.start_date) : `${fmtDate(absence.start_date)} – ${fmtDate(absence.end_date)}`;
  await send(
    student.subteam,
    student.id,
    {
      title: `${student.name} will be away ${dates}`,
      body: `Can't come to ${relevant.length} meeting${relevant.length === 1 ? "" : "s"}: "${absence.reason}"`,
      tag: `subteam-absence-${student.id}-${absence.start_date}`,
    },
    `/calendar?view=month&date=${absence.start_date}`,
    `(${student.name} away ${dates})`,
  );
}

/** One notification for a standing late arrival to a weekly slot the subteam is invited to. */
export async function notifySubteamLeadsOfStandingLate(
  slot: Pick<Meeting, "audience" | "title" | "start_time"> & { days: string },
  student: Student,
  late: { arrive_time: string; reason: string; next_date: string | null },
) {
  // A slot for the subteams of the week can be any subteam's.
  if (!student.subteam || !(parseAudience(slot.audience)?.week || subteamInvited(slot, student.subteam))) return;
  await send(
    student.subteam,
    student.id,
    {
      title: `${student.name} will come at ${late.arrive_time} every ${slot.days}`,
      body: `${slot.title} at ${slot.start_time}: "${late.reason}"`,
      tag: `subteam-standing-late-${student.id}`,
    },
    late.next_date ? dayUrl(late.next_date) : "/calendar",
    `(${student.name} late every ${slot.days})`,
  );
}
