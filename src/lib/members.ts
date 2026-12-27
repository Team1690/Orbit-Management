import { all, one, run } from "./db";
import { randomToken, sha256 } from "./password";
import type { Role } from "./auth";
import { EXTRA_TEAMS, SUBTEAMS } from "./teams";

export type Member = {
  id: number;
  name: string;
  email: string;
  role: Role;
  active: number;
  /** For mentors: a lead mentor sees every upcoming meeting, like a captain. */
  lead_mentor: number;
  /** For members: a subteam lead can view their own subteam's attendance (read-only). */
  subteam_lead: number;
  /** For lead mentors: whether they get the captains' alerts (1, the default) or only meeting reminders. */
  staff_alerts: number;
  /** For subteam leads: a notification when someone in their subteam can't come, will be late or leaves early (off by default). */
  subteam_alerts: number;
  phone: string | null;
  grade: string | null;
  subteam: string | null;
  birthday: string | null;
  joined_year: number | null;
  shirt_size: string | null;
  parent_name: string | null;
  parent_phone: string | null;
  medical_notes: string | null;
  /** The two subjects (majors) the student chose at school. */
  subject_1: string | null;
  subject_2: string | null;
  /** Teams on top of the main subteam, e.g. ["Strategy", "Drive team"]. */
  teams: string[];
  /** Main subteams: a mentor can have several; a student has at most one (their `subteam`). */
  subteams: string[];
  /** Machine tags, in MACHINES order: at most one level per machine. */
  machines: MachineTag[];
  has_password: number;
  invite_expires_at: string | null;
  created_at: string;
};

const MEMBER_COLUMNS = `id, name, email, role, active, lead_mentor, subteam_lead, staff_alerts, subteam_alerts, phone, grade, subteam, subject_1, subject_2, birthday, joined_year,
  shirt_size, parent_name, parent_phone, medical_notes, (password_hash IS NOT NULL)::int AS has_password, invite_expires_at, created_at,
  (SELECT string_agg(team, '|') FROM member_teams t WHERE t.user_id = users.id) AS teams,
  (SELECT string_agg(subteam, '|') FROM mentor_subteams ms WHERE ms.user_id = users.id) AS mentor_subteams,
  (SELECT string_agg(machine || ':' || level, '|') FROM member_machines mm WHERE mm.user_id = users.id) AS machines`;

export { EXTRA_TEAMS, SUBTEAMS };

/**
 * Workshop machines a member can be tagged on: "Capable" (can use it on their own) or "Guide" (can also teach
 * it). A guide counts as capable too: filtering by "CNC Capable" lists the CNC guides as well.
 */
export const MACHINES = ["CNC", "Lathe", "Wood Laser", "Metal Laser", "Bender", "G-Code"];
export const MACHINE_LEVELS = { capable: "Capable", guide: "Guide" } as const;
export type MachineLevel = keyof typeof MACHINE_LEVELS;
export type MachineTag = { machine: string; level: MachineLevel };
export const isMachineLevel = (v: string): v is MachineLevel => v in MACHINE_LEVELS;
/** "CNC Guide". */
export const machineTagLabel = (t: MachineTag) => `${t.machine} ${MACHINE_LEVELS[t.level]}`;
/** Whether the member has that tag; a guide also has the machine's "capable" tag. */
export const hasMachineTag = (m: Pick<Member, "machines">, machine: string, level: MachineLevel) =>
  m.machines.some((t) => t.machine === machine && (level === "capable" || t.level === "guide"));
export const GRADES = ["9", "10", "11", "12", "Alumni"];
export const SHIRT_SIZES = ["XS", "S", "M", "L", "XL", "XXL"];
/** A filter choice for members who left a field empty (no grade, subteam or shirt size). */
export const NOT_SET = "none";
/** Suggestions for the school-subject fields; any other text is allowed too. */
export const SCHOOL_SUBJECTS = [
  "Physics",
  "Computer Science",
  "Chemistry",
  "Biology",
  "Electronics",
  "Biotechnology",
  "Mechanical Engineering",
  "Economics",
  "Literature",
  "History",
  "Geography",
  "Social Sciences",
  "Psychology",
  "Communication",
  "Arts",
  "Music",
  "Theater",
  "Film",
  "Arabic",
  "French",
];

/** Whether someone is on a team: their main subteam (a mentor's every one) or an extra team like Strategy. */
export const onTeam = (m: Pick<Member, "subteams" | "teams">, team: string) => m.subteams.includes(team) || m.teams.includes(team);

export const ROLE_LABEL: Record<Role, string> = { member: "Member", captain: "Captain", mentor: "Mentor", info: "Info center" };

type RoleFlags = Pick<Member, "role" | "lead_mentor" | "subteam_lead">;

/** "Lead mentor" and "Subteam lead" for those flags, otherwise the role's label. */
export function roleLabel(m: RoleFlags) {
  if (m.role === "mentor" && m.lead_mentor) return "Lead mentor";
  if (m.role === "member" && m.subteam_lead) return "Subteam lead";
  return ROLE_LABEL[m.role];
}

/** The value of a member's Role dropdown: lead mentors are mentors with the flag set, subteam leads members with theirs. */
export function roleChoice(m: RoleFlags) {
  if (m.role === "mentor" && m.lead_mentor) return "lead_mentor";
  if (m.role === "member" && m.subteam_lead) return "subteam_lead";
  return m.role;
}

/** Whether to show a role badge: everyone but plain members. */
export function hasRoleBadge(m: RoleFlags) {
  return m.role !== "member" || !!m.subteam_lead;
}

type MemberRow = Omit<Member, "teams" | "subteams" | "machines"> & { teams: string | null; mentor_subteams: string | null; machines: string | null };

function parseMachines(value: string | null): MachineTag[] {
  return (value ?? "")
    .split("|")
    .map((pair) => {
      const [machine, level] = pair.split(":");
      return { machine, level } as MachineTag;
    })
    .filter((t) => MACHINES.includes(t.machine) && isMachineLevel(t.level))
    .sort((a, b) => MACHINES.indexOf(a.machine) - MACHINES.indexOf(b.machine));
}

function withTeams({ mentor_subteams, machines, ...row }: MemberRow): Member {
  const subteams =
    row.role === "mentor" && mentor_subteams
      ? mentor_subteams.split("|").sort((a, b) => SUBTEAMS.indexOf(a) - SUBTEAMS.indexOf(b))
      : row.subteam
        ? [row.subteam]
        : [];
  return {
    ...row,
    subteams,
    teams: row.teams ? row.teams.split("|").sort((a, b) => EXTRA_TEAMS.indexOf(a) - EXTRA_TEAMS.indexOf(b)) : [],
    machines: parseMachines(machines),
  };
}

/** Replaces a member's machine tags (machines not in the list are left out). */
export async function setMachineTags(userId: number, tags: MachineTag[]) {
  await run("DELETE FROM member_machines WHERE user_id = ?", userId);
  const seen = new Set<string>();
  for (const t of tags) {
    if (!MACHINES.includes(t.machine) || !isMachineLevel(t.level) || seen.has(t.machine)) continue;
    seen.add(t.machine);
    await run("INSERT INTO member_machines (user_id, machine, level) VALUES (?, ?, ?)", userId, t.machine, t.level);
  }
}

/** A mentor's main subteams (anyone else gets none here: students keep theirs in users.subteam). */
export async function setMentorSubteams(userId: number, subteams: string[]) {
  await run("DELETE FROM mentor_subteams WHERE user_id = ?", userId);
  for (const s of new Set(subteams.filter((t) => SUBTEAMS.includes(t)))) {
    await run("INSERT INTO mentor_subteams (user_id, subteam) VALUES (?, ?)", userId, s);
  }
}

/** Everyone on the team (not the Info center: that's a screen's account). */
export async function listMembers(opts: { includeInactive?: boolean } = {}) {
  return (
    await all<MemberRow>(`SELECT ${MEMBER_COLUMNS} FROM users WHERE role <> 'info' AND (? = 1 OR active = 1) ORDER BY lower(name)`, !!opts.includeInactive)
  ).map(withTeams);
}

/** The Info center accounts, inactive ones too: only for the Members page. */
export async function listInfoAccounts() {
  return (await all<MemberRow>(`SELECT ${MEMBER_COLUMNS} FROM users WHERE role = 'info' ORDER BY lower(name)`)).map(withTeams);
}

/** Active members who are students (captains and members, not mentors). */
export async function listStudents() {
  return (await listMembers()).filter((m) => m.role !== "mentor");
}

export async function getMember(id: number) {
  if (!Number.isSafeInteger(id)) return undefined; // e.g. /members/abc
  const row = await one<MemberRow>(`SELECT ${MEMBER_COLUMNS} FROM users WHERE id = ?`, id);
  return row ? withTeams(row) : undefined;
}

export async function setTeams(userId: number, teams: string[]) {
  await run("DELETE FROM member_teams WHERE user_id = ?", userId);
  for (const team of teams.filter((t) => EXTRA_TEAMS.includes(t))) {
    await run("INSERT INTO member_teams (user_id, team) VALUES (?, ?)", userId, team);
  }
}

/** Matches typed or imported text to a subteam name ("robot software" → "Robot software"). */
export function normalizeSubteam(value: string | null | undefined) {
  if (!value) return null;
  return SUBTEAMS.find((s) => s.toLowerCase() === value.trim().toLowerCase()) ?? undefined;
}

const INVITE_DAYS = 14;

/** Creates a fresh invite link token for a member (also used to reset a forgotten password). */
export async function createInvite(userId: number) {
  const token = randomToken(24);
  const expires = new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString();
  await run("UPDATE users SET invite_hash = ?, invite_expires_at = ? WHERE id = ?", sha256(token), expires, userId);
  return token;
}

export function findByInvite(token: string) {
  return one<{ id: number; name: string; email: string; role: Role }>(
    "SELECT id, name, email, role FROM users WHERE invite_hash = ? AND invite_expires_at > ? AND active = 1",
    sha256(token),
    new Date().toISOString(),
  );
}

export type CaptainNote = { id: number; body: string; created_at: string; author_name: string | null };

export function notesFor(memberId: number) {
  return all<CaptainNote>(
    `SELECT n.id, n.body, n.created_at, a.name AS author_name
       FROM captain_notes n LEFT JOIN users a ON a.id = n.author_id
      WHERE n.member_id = ? ORDER BY n.created_at DESC`,
    memberId,
  );
}
