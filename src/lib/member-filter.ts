import { MACHINES, hasMachineTag, isMachineLevel, type Member } from "./members";

// The filters of a list of members, from the page's address: the Members tab and a meeting's attendance
// sheet. The controls are in components/member-filter.tsx.

export type MemberFilter = {
  /** Part of a name, email or phone number, lower case. */
  q: string;
  /** A main subteam or another team. */
  subteam: string;
  /** A machine tag, "CNC:guide". "…:capable" also lists that machine's guides. */
  tag: string;
  /** Who: "captains", "mentors", "here"… (each page offers its own list). */
  filter: string;
};

type Params = Record<string, string | string[] | undefined>;

export function param(sp: Params, name: string) {
  const v = sp[name];
  return typeof v === "string" ? v : "";
}

export function readMemberFilter(sp: Params): MemberFilter {
  const [machine = "", level = ""] = param(sp, "tag").split(":");
  return {
    q: param(sp, "q").trim().toLowerCase(),
    subteam: param(sp, "subteam"),
    tag: MACHINES.includes(machine) && isMachineLevel(level) ? `${machine}:${level}` : "",
    filter: param(sp, "filter"),
  };
}

/** Whether a member passes the filter; `here` holds who is at school now. */
export function matchesFilter(m: Member, f: MemberFilter, here: Set<number>) {
  // Info center accounts aren't people: only their own filter lists them.
  if ((f.filter === "info") !== (m.role === "info")) return false;
  if (f.filter === "inactive" && m.active) return false;
  if (f.filter === "captains" && m.role !== "captain") return false;
  if (f.filter === "students" && m.role === "mentor") return false;
  if (f.filter === "mentors" && m.role !== "mentor") return false;
  if (f.filter === "here" && !here.has(m.id)) return false;
  if (f.filter === "not_joined" && m.has_password) return false;
  if (f.subteam && !m.subteams.includes(f.subteam) && !m.teams.includes(f.subteam)) return false;
  const [machine, level] = f.tag.split(":");
  if (level && isMachineLevel(level) && !hasMachineTag(m, machine, level)) return false;
  return !f.q || `${m.name} ${m.email} ${m.phone ?? ""}`.toLowerCase().includes(f.q);
}

/** A value's place in a fixed order (grades, subteams); unknown or empty values go last. */
export function rank(order: string[], value: string | null) {
  return value && order.includes(value) ? order.indexOf(value) : order.length;
}
