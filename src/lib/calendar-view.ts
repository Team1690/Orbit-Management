import { cookies } from "next/headers";

/** Set on a device whose Calendar shows only meetings: no mentors coming, no absences (actions/calendar.ts). */
export const MEETINGS_ONLY_COOKIE = "orbit_calendar_meetings_only";

export async function showsMeetingsOnly() {
  // Its value, not has(): in the render right after it's deleted, the cookie is still there, empty.
  return (await cookies()).get(MEETINGS_ONLY_COOKIE)?.value === "1";
}
