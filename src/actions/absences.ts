"use server";

import { revalidatePath } from "next/cache";
import { applyAbsence, removeAbsence, type Absence } from "@/lib/absences";
import { requireUser } from "@/lib/auth";
import { one, run } from "@/lib/db";
import { DATE_RE, str, type FormState } from "@/lib/forms";
import { fmtDate } from "@/lib/format";
import { getMember } from "@/lib/members";
import { notifyMentorScheduleChange } from "@/lib/mentor-notices";
import { notifySubteamLeadsOfAbsence } from "@/lib/subteam-alerts";
import { today } from "@/lib/periods";
import { addDays } from "@/lib/timeutil";

/**
 * A planned absence: every meeting in the range is answered "Can't come" with the reason. A mentor's also
 * cancels their planned visits in it (mentors.ts), so the people who follow their schedule hear about it.
 */
export async function addAbsence(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const start = str(fd, "start_date");
  const end = str(fd, "end_date");
  const reason = str(fd, "reason").slice(0, 200);
  if (!DATE_RE.test(start) || !DATE_RE.test(end)) return { error: "Pick the first and last day you'll be away." };
  if (end < start) return { error: "The last day can't be before the first." };
  if (end < today()) return { error: "Those dates are already over." };
  if (end > addDays(start, 120)) return { error: "Add at most four months at a time." };
  if (!reason) return { error: "Write a short reason, like you would for Can't come." };

  const createdAt = new Date().toISOString();
  const { id } = await run(
    "INSERT INTO absences (user_id, start_date, end_date, reason, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id",
    user.id,
    start,
    end,
    reason,
    createdAt,
  );
  const meetings = await applyAbsence({ id, user_id: user.id, start_date: start, end_date: end, reason, created_at: createdAt }, true);
  const me = await getMember(user.id);
  if (me && me.role !== "mentor") await notifySubteamLeadsOfAbsence(meetings, me, { start_date: start, end_date: end, reason });
  if (me?.role === "mentor") await notifyMentorScheduleChange(me, "is away from", start < today() ? today() : start, `Until ${fmtDate(end)}: ${reason}. Visits in those days are off.`);
  revalidatePath("/", "layout");
  if (me?.role === "mentor") return { message: "Saved. Your visits in those dates are off, and meetings are answered \"Can't come\" for you." };
  const answered = meetings.length;
  return {
    message: answered
      ? `Saved. You're marked "Can't come" for ${answered} meeting${answered === 1 ? "" : "s"}, and for any added in those dates.`
      : `Saved. Meetings in those dates will be answered "Can't come" for you.`,
  };
}

export async function deleteAbsence(fd: FormData) {
  const user = await requireUser();
  const a = await one<Absence>("SELECT * FROM absences WHERE id = ? AND user_id = ?", Number(fd.get("id")), user.id);
  if (a) await removeAbsence(a);
  revalidatePath("/", "layout");
}
