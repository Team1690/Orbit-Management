import type { Member } from "./members";

/** The teams on someone's Subteam tab: a mentor's main subteams and then their extra teams (Strategy…); a subteam lead's own subteam. */
export function teamsViewed(m: Pick<Member, "role" | "subteams" | "teams">) {
  return m.role === "mentor" ? [...m.subteams, ...m.teams] : m.subteams;
}
