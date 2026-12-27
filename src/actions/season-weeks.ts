"use server";

import { revalidatePath } from "next/cache";
import { requireStaff } from "@/lib/auth";
import { one, run, tx } from "@/lib/db";
import { DATE_RE, str, type FormState } from "@/lib/forms";
import { fmtDate } from "@/lib/format";
import { MAX_WEEK_DAYS, nameWeekMeetings, seasonWeeksBetween } from "@/lib/season-weeks";
import { getSettings } from "@/lib/settings";
import { addDays } from "@/lib/timeutil";

/** Season weeks don't overlap, so a day has one name. `id`: the week being changed. */
async function readWeek(fd: FormData, id?: number) {
  const name = str(fd, "name").replace(/\s+/g, " ").slice(0, 40);
  const start = str(fd, "start_date");
  const end = str(fd, "end_date");
  if (!name) return { error: "Name the week, e.g. Prototype week." } as const;
  if (!DATE_RE.test(start) || !DATE_RE.test(end) || end < start) return { error: "Pick a first day, and a last day that isn't before it." } as const;
  if (end > addDays(start, MAX_WEEK_DAYS - 1)) return { error: `A season week can be up to ${MAX_WEEK_DAYS} days long.` } as const;
  const other = (await seasonWeeksBetween(start, end)).find((w) => w.id !== id);
  if (other) return { error: `These days overlap ${other.name} (${fmtDate(other.start_date)} – ${fmtDate(other.end_date)}).` } as const;
  return { name, start, end };
}

/** Names the week's meetings and says how many there are. */
async function saved(w: { start: string; end: string }, done: string): Promise<FormState> {
  await nameWeekMeetings();
  revalidatePath("/", "layout");
  const n = (await one<{ n: number }>("SELECT COUNT(*) AS n FROM meetings WHERE base_title IS NOT NULL AND date BETWEEN ? AND ?", w.start, w.end))!.n;
  if (n > 0) return { message: `${done} ${n === 1 ? "Its weekly meeting is" : `Its ${n} weekly meetings are`} now named after it.` };
  const { schedule_days_ahead } = await getSettings();
  return { message: `${done} It has no weekly meetings yet. They're created ${schedule_days_ahead} days ahead, and get their names then.` };
}

export async function addSeasonWeek(_: FormState, fd: FormData): Promise<FormState> {
  await requireStaff();
  const w = await tx(async () => {
    const w = await readWeek(fd);
    if (!("error" in w)) await run("INSERT INTO season_weeks (name, start_date, end_date) VALUES (?, ?, ?)", w.name, w.start, w.end);
    return w;
  });
  return "error" in w ? { error: w.error } : saved(w, "Added.");
}

export async function updateSeasonWeek(id: number, _: FormState, fd: FormData): Promise<FormState> {
  await requireStaff();
  const w = await tx(async () => {
    const w = await readWeek(fd, id);
    if ("error" in w) return w;
    const { changes } = await run("UPDATE season_weeks SET name = ?, start_date = ?, end_date = ? WHERE id = ?", w.name, w.start, w.end, id);
    return changes ? w : ({ error: "This week was removed. Add it again." } as const);
  });
  return "error" in w ? { error: w.error } : saved(w, "Saved.");
}

/** Its meetings go back to the titles they had. */
export async function removeSeasonWeek(fd: FormData) {
  await requireStaff();
  await run("DELETE FROM season_weeks WHERE id = ?", Number(fd.get("id")));
  await nameWeekMeetings();
  revalidatePath("/", "layout");
}
