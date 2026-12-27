import { cache } from "react";
import { audienceMember, inAudience, parseAudience } from "./audience";
import { isStaff } from "./auth";
import type { Meeting } from "./meetings";
import { getMember, type Member } from "./members";
import { volunteeredMeetingIds } from "./volunteers";

/** Expected at a meeting: the whole team, one of their teams (every subteam of a mentor counts), picked by name, or volunteered. */
export function isInvited(m: Pick<Meeting, "id" | "audience">, person: Pick<Member, "id" | "subteam" | "teams" | "subteams">, volunteered?: Set<number>) {
  return !!volunteered?.has(m.id) || inAudience(parseAudience(m.audience), audienceMember(person));
}

/**
 * Whether someone sees a meeting: the ones they're invited to and the open ones. A closed meeting only shows to
 * the people invited, also when a mentor planned a visit during it. Captains and lead mentors see every meeting.
 */
export function canSee(m: Meeting, person: Member, volunteered?: Set<number>) {
  return isStaff(person) || !!m.open_to_all || isInvited(m, person, volunteered);
}

/** The same for the page someone is on, with what decides it. */
export const meetingAccess = cache(async (userId: number) => {
  const [me, volunteered] = await Promise.all([getMember(userId), volunteeredMeetingIds(userId)]);
  const seesAll = isStaff(me);
  const invited = (m: Meeting) => !!me && isInvited(m, me, volunteered);
  const sees = (m: Meeting) => !!me && canSee(m, me, volunteered);
  return { me, volunteered, seesAll, invited, sees };
});
