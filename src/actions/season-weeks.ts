"use server";

import { revalidatePath } from "next/cache";
import { requireStaff } from "@/lib/auth";
import { one, run, tx } from "@/lib/db";
import { DATE_RE, str, type FormState } from "@/lib/forms";
import { fmtDate } from "@/lib/format";
import { seasonKindOn, syncWeekSubteams } from "@/lib/meetings";
import { MAX_WEEK_DAYS, seasonWeeksBetween } from "@/lib/season-weeks";
import { getSettings } from "@/lib/settings";
import { EXTRA_TEAMS, SUBTEAMS } from "@/lib/teams";
import { addDays } from "@/lib/timeutil";

/** Season weeks don't overlap, so a day has one name. `id`: the week being changed. */
async function readWeek(fd: FormData, id?: number) {
  const name = str(fd, "name").replace(/\s+/g, " ").slice(0, 40);
  const start = str(fd, "start_date");
  const end = str(fd, "end_date");
  if (!name) return { error: "Name the week, e.g. Prototype week." } as const;
  if (!DATE_RE.test(start) || !DATE_RE.test(end) || end < start) return { error: "Pick a first day, and a last day that isn't before it." } as const;
  if (end > addDays(start, MAX_WEEK_DAYS - 1)) return { error: `A season week can be up to ${MAX_WEEK_DAYS} days long.` } as const;
  const teams = [...SUBTEAMS, ...EXTRA_TEAMS].filter((t) => fd.getAll("team").includes(t));
  if (teams.length === 0) return { error: "Pick the main subteam(s) of the week." } as const;
  const other = (await seasonWeeksBetween(start, end)).find((w) => w.id !== id);
  if (other) return { error: `These days overlap ${other.name} (${fmtDate(other.start_date)} – ${fmtDate(other.end_date)}).` } as const;
  return { name, start, end, teams: JSON.stringify(teams) };
}

/** Brings the week's meetings up to date: their names, and who the ones for the subteams of the week are for. Says how many there are. */
async function saved(w: { start: string; end: string }, done: string): Promise<FormState> {
  await syncWeekSubteams();
  revalidatePath("/", "layout");
  const { named, own, subteams } = (await one<{ named: number; own: number; subteams: number }>(
    `SELECT COUNT(*) FILTER (WHERE base_title IS NOT NULL) AS named, COUNT(*) FILTER (WHERE base_title IS NULL AND schedule_id IS NOT NULL) AS own, COUNT(*) FILTER (WHERE audience LIKE '%"week":true%') AS subteams
       FROM meetings WHERE date BETWEEN ? AND ? AND cancelled = 0`,
    w.start,
    w.end,
  ))!;
  const parts = [
    named > 0 && (named === 1 ? "One weekly meeting is named after it." : `${named} weekly meetings are named after it.`),
    own > 0 && (own === 1 ? "One closed or already named weekly meeting keeps its name." : `${own} closed or already named weekly meetings keep their names.`),
    subteams > 0 && (subteams === 1 ? "One meeting is for its main subteams." : `${subteams} meetings are for its main subteams.`),
  ].filter(Boolean);
  if (parts.length) return { message: [done, ...parts].join(" ") };
  if ((await seasonKindOn(w.end)) === "in_season") return { message: `${done} It has no weekly meetings.` };
  const { schedule_days_ahead } = await getSettings();
  return { message: `${done} It has no weekly meetings yet. Off-season ones are created ${schedule_days_ahead} days ahead.` };
}

export async function addSeasonWeek(_: FormState, fd: FormData): Promise<FormState> {
  await requireStaff();
  const w = await tx(async () => {
    const w = await readWeek(fd);
    if (!("error" in w)) await run("INSERT INTO season_weeks (name, start_date, end_date, teams) VALUES (?, ?, ?, ?)", w.name, w.start, w.end, w.teams);
    return w;
  });
  return "error" in w ? { error: w.error } : saved(w, "Added.");
}

export async function updateSeasonWeek(id: number, _: FormState, fd: FormData): Promise<FormState> {
  await requireStaff();
  const w = await tx(async () => {
    const w = await readWeek(fd, id);
    if ("error" in w) return w;
    const { changes } = await run("UPDATE season_weeks SET name = ?, start_date = ?, end_date = ?, teams = ? WHERE id = ?", w.name, w.start, w.end, w.teams, id);
    return changes ? w : ({ error: "This week was removed. Add it again." } as const);
  });
  return "error" in w ? { error: w.error } : saved(w, "Saved.");
}

/** Its meetings go back to the titles they had; those for its main subteams that nobody answered go. */
export async function removeSeasonWeek(fd: FormData) {
  await requireStaff();
  await run("DELETE FROM season_weeks WHERE id = ?", Number(fd.get("id")));
  await syncWeekSubteams();
  revalidatePath("/", "layout");
}
