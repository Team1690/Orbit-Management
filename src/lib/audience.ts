// Who a meeting is for: the whole team, or some teams (main subteams and extra teams like
// Strategy) and/or individual students. Only they get the RSVP, the reminders and an attendance
// entry; everyone else is left out of the lists, so they're never "absent".
// Stored as JSON text in meetings.audience and schedule.audience; NULL means the whole team, and
// {"none": true} means nobody (a one-off meeting only its volunteers come to; see volunteers.ts).
// {"week": true} is "Subteam(s) of the week": the main subteams of the season week (season-weeks.ts), plus the
// teams ticked besides them ("also"). A schedule slot has only those; each of its meetings has the subteams of
// its own week in "teams" as well (forWeek), so to everyone reading it it's a meeting for those teams.
// No local imports, so client components can use it too.

export type Audience = { teams: string[]; members: number[]; week?: boolean; also?: string[] };

const strings = (list: unknown) => (Array.isArray(list) ? list.filter((t): t is string => typeof t === "string") : []);

export function parseAudience(json: string | null | undefined): Audience | null {
  if (!json) return null;
  try {
    const a = JSON.parse(json) as Partial<Audience> & { none?: boolean };
    if (a.none) return { teams: [], members: [] };
    const teams = strings(a.teams);
    const members = Array.isArray(a.members) ? a.members.filter((m) => Number.isSafeInteger(m)) : [];
    if (a.week) return { teams, members, week: true, also: strings(a.also) };
    return teams.length || members.length ? { teams, members } : null;
  } catch {
    return null;
  }
}

/**
 * Reads the picker's checkboxes (aud_team, aud_member); null when nothing is ticked (the whole team).
 * `week`: "Subteam(s) of the week" (aud_week) can be picked.
 */
export function readAudience(fd: FormData, validTeams: string[], week = false): string | null {
  if (fd.get("aud_none")) return JSON.stringify({ teams: [], members: [], none: true });
  const teams = [...new Set(fd.getAll("aud_team").map(String))].filter((t) => validTeams.includes(t));
  const members = [...new Set(fd.getAll("aud_member").map(Number))].filter((id) => Number.isSafeInteger(id));
  if (week && fd.get("aud_week")) return JSON.stringify({ teams, members, week: true, also: teams });
  return teams.length || members.length ? JSON.stringify({ teams, members }) : null;
}

/**
 * A slot's audience for a meeting in a season week with these main subteams. Undefined when it's for the
 * subteams of the week and there are none: no meeting then. Also brings a meeting's own audience up to date.
 */
export function forWeek(json: string | null, weekTeams: string[]): string | null | undefined {
  const a = parseAudience(json);
  if (!a?.week) return json;
  if (weekTeams.length === 0) return undefined;
  return JSON.stringify({ teams: [...new Set([...a.also!, ...weekTeams])], members: a.members, week: true, also: a.also });
}

/** Whether a slot's meetings can expect this person: one for the subteams of the week can be anyone's. */
export function slotExpects(json: string | null, member: Parameters<typeof inAudience>[1]) {
  const a = parseAudience(json);
  return !!a?.week || inAudience(a, member);
}

/** Whether a student is expected: the whole team, one of their teams, or picked by name. */
export function inAudience(audience: Audience | null, member: { id: number; subteam: string | null; teams: string[] }) {
  if (!audience) return true;
  if (audience.members.includes(member.id)) return true;
  if (member.subteam && audience.teams.includes(member.subteam)) return true;
  return member.teams.some((t) => audience.teams.includes(t));
}

/** Someone as inAudience should see them: every main subteam of a mentor counts, not just the first. */
export function audienceMember(m: { id: number; subteam: string | null; teams: string[]; subteams: string[] }) {
  return { id: m.id, subteam: m.subteam, teams: [...m.teams, ...m.subteams] };
}

export const WEEK_SUBTEAMS = "Subteam(s) of the week";

/** The same for a schedule slot, which doesn't know its weeks' subteams. */
export function slotAudienceLabel(audience: Audience | null) {
  return audienceLabel(audience?.week ? { teams: [WEEK_SUBTEAMS, ...audience.also!], members: audience.members } : audience);
}

/** "CAD, Strategy + 2 people", or null for the whole team. */
export function audienceLabel(audience: Audience | null) {
  if (!audience) return null;
  if (!audience.teams.length && !audience.members.length) return "only volunteers";
  const people = audience.members.length ? `${audience.members.length} ${audience.members.length === 1 ? "person" : "people"}` : "";
  return [audience.teams.join(", "), people].filter(Boolean).join(" + ");
}
