"use server";

import { revalidatePath } from "next/cache";
import { audienceMember, inAudience, parseAudience } from "@/lib/audience";
import { requireUser } from "@/lib/auth";
import { one } from "@/lib/db";
import { TIME_RE, str, type FormState } from "@/lib/forms";
import { WEEKDAY_NAMES, type ScheduleRule } from "@/lib/meetings";
import { getMember } from "@/lib/members";
import { applyStandingLate, getStandingLate, removeStandingLate, type StandingLate } from "@/lib/standing-lates";
import { notifySubteamLeadsOfStandingLate } from "@/lib/subteam-alerts";

/** "I always come late to this weekly meeting": saves (or changes) it and answers the slot's meetings "Late". */
export async function saveStandingLate(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const me = await getMember(user.id);
  if (!me) return { error: "Sign in again." };
  if (me.role === "mentor") return { error: "Mentors set when they arrive on each visit instead." };
  const slot = await one<ScheduleRule>("SELECT * FROM schedule WHERE id = ? AND active = 1", Number(fd.get("schedule_id")));
  if (!slot || !inAudience(parseAudience(slot.audience), audienceMember(me))) return { error: "Pick a weekly meeting you're expected at." };
  const arrive = str(fd, "arrive_time");
  const reason = str(fd, "reason").slice(0, 200);
  if (!TIME_RE.test(arrive)) return { error: "Pick the time you'll get there." };
  if (arrive <= slot.start_time || arrive >= slot.end_time) {
    return { error: `Pick a time after the start (${slot.start_time}) and before the end (${slot.end_time}).` };
  }
  if (!reason) return { error: "Write a short reason, like you would for Late." };

  const s = (await one<StandingLate>(
    `INSERT INTO standing_lates (user_id, schedule_id, arrive_time, reason, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id, schedule_id) DO UPDATE SET arrive_time = excluded.arrive_time, reason = excluded.reason
     RETURNING *`,
    me.id,
    slot.id,
    arrive,
    reason,
    new Date().toISOString(),
  ))!;
  const answered = await applyStandingLate(s, true);
  const weekday = WEEKDAY_NAMES[slot.weekday];
  await notifySubteamLeadsOfStandingLate({ ...slot, weekday }, me, { arrive_time: arrive, reason, next_date: answered[0]?.date ?? null });
  revalidatePath("/", "layout");
  return {
    message: `Saved: you come at ${arrive} every ${weekday}. ${
      answered.length ? `${answered.length} upcoming meeting${answered.length === 1 ? " is" : "s are"} answered "Late", and` : "Its meetings are answered \"Late\" as they're added, and"
    } you'll get a check-in reminder at ${arrive}.`,
  };
}

export async function deleteStandingLate(fd: FormData) {
  const user = await requireUser();
  const s = await getStandingLate(Number(fd.get("id")));
  if (s && s.user_id === user.id) await removeStandingLate(s);
  revalidatePath("/", "layout");
}
