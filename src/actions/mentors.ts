"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { one, run, tx } from "@/lib/db";
import { DATE_RE, TIME_RE, optStr, str, type FormState } from "@/lib/forms";
import { fmtDate } from "@/lib/format";
import { today } from "@/lib/periods";
import { addDays, weekdayOf } from "@/lib/timeutil";
import { notifyMentorScheduleChange } from "@/lib/mentor-notices";
import { EXTRA_TEAMS, SUBTEAMS } from "@/lib/members";
import { periodDaysLabel } from "@/lib/mentors";
import { readVisitTimes } from "@/lib/visits";

async function requireMentor() {
  const user = await requireUser();
  if (user.role !== "mentor") throw new Error("Only mentors can change mentor schedules.");
  return user;
}

function readTimes(fd: FormData) {
  const start = str(fd, "start_time");
  const end = str(fd, "end_time");
  if (!TIME_RE.test(start) || !TIME_RE.test(end) || end <= start) return null;
  return { start, end };
}

export async function addMentorSlot(_: FormState, fd: FormData): Promise<FormState> {
  const me = await requireMentor();
  const weekday = Number(fd.get("weekday"));
  const times = readTimes(fd);
  if (!(weekday >= 0 && weekday <= 6)) return { error: "Pick a day." };
  if (!times) return { error: "Enter when you arrive and a later time you leave." };
  await run(
    "INSERT INTO mentor_slots (user_id, weekday, start_time, end_time, note) VALUES (?, ?, ?, ?, ?)",
    me.id,
    weekday,
    times.start,
    times.end,
    optStr(fd, "note")?.slice(0, 200),
  );
  revalidatePath("/", "layout");
  return { message: "Added to your weekly schedule." };
}

export async function updateMentorSlot(slotId: number, _: FormState, fd: FormData): Promise<FormState> {
  const me = await requireMentor();
  const weekday = Number(fd.get("weekday"));
  const times = readTimes(fd);
  if (!(weekday >= 0 && weekday <= 6)) return { error: "Pick a day." };
  if (!times) return { error: "Enter when you arrive and a later time you leave." };
  await run(
    "UPDATE mentor_slots SET weekday = ?, start_time = ?, end_time = ?, note = ? WHERE id = ? AND user_id = ?",
    weekday,
    times.start,
    times.end,
    optStr(fd, "note")?.slice(0, 200),
    slotId,
    me.id,
  );
  revalidatePath("/", "layout");
  return { message: "Saved." };
}

export async function removeMentorSlot(fd: FormData) {
  const me = await requireMentor();
  await run("DELETE FROM mentor_slots WHERE id = ? AND user_id = ?", Number(fd.get("id")), me.id);
  revalidatePath("/", "layout");
}

/** "Can't come" for one date of a weekly slot. */
export async function skipMentorSlot(fd: FormData) {
  const me = await requireMentor();
  const slotId = Number(fd.get("slot_id"));
  const date = str(fd, "date");
  const slot = await one<{ weekday: number; start_time: string; end_time: string }>(
    "SELECT weekday, start_time, end_time FROM mentor_slots WHERE id = ? AND user_id = ?",
    slotId,
    me.id,
  );
  if (!slot || !DATE_RE.test(date) || weekdayOf(date) !== slot.weekday || date < today()) return;
  const added = await tx(async () => {
    if (await one("SELECT 1 FROM mentor_changes WHERE kind = 'skip' AND slot_id = ? AND date = ?", slotId, date)) return false;
    await run("INSERT INTO mentor_changes (user_id, date, kind, slot_id) VALUES (?, ?, 'skip', ?)", me.id, date, slotId);
    return true;
  });
  if (added) await notifyMentorScheduleChange(me, "can't come", date, `Usually there ${slot.start_time}–${slot.end_time}.`);
  revalidatePath("/", "layout");
}

/**
 * A visit period: from one date to another, on the weekdays picked, arriving and leaving at the same
 * times, helping one team (or all subteams). Shows on the Mentors page and in the Calendar.
 */
export async function addMentorPeriod(_: FormState, fd: FormData): Promise<FormState> {
  const me = await requireMentor();
  const start = str(fd, "start_date");
  const end = str(fd, "end_date");
  const weekdays = [...new Set(fd.getAll("weekday").map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
  const times = readTimes(fd);
  const team = str(fd, "team") || null;
  if (!DATE_RE.test(start) || !DATE_RE.test(end)) return { error: "Pick the first and last day of the period." };
  if (end < start) return { error: "The last day can't be before the first." };
  if (end < today()) return { error: "Those dates are already over." };
  if (end > addDays(start, 180)) return { error: "Add at most six months at a time." };
  if (weekdays.length === 0) return { error: "Pick the days of the week you'll come." };
  if (!times) return { error: "Enter when you arrive and a later time you leave." };
  if (team && !SUBTEAMS.includes(team) && !EXTRA_TEAMS.includes(team)) return { error: "Pick the team you're helping." };
  const note = optStr(fd, "note")?.slice(0, 200);
  await run(
    `INSERT INTO mentor_periods (user_id, start_date, end_date, weekdays, start_time, end_time, team, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    me.id,
    start,
    end,
    weekdays.join(","),
    times.start,
    times.end,
    team,
    note,
    new Date().toISOString(),
  );
  await notifyMentorScheduleChange(
    me,
    "is coming from",
    start,
    `Until ${fmtDate(end)}: ${periodDaysLabel(weekdays.join(","))} ${times.start}–${times.end}, helping ${team ?? "all subteams"}${note ? ` · ${note}` : ""}.`,
  );
  revalidatePath("/", "layout");
  return { message: "Added. Everyone can see it on the Mentors page and in the Calendar." };
}

export async function removeMentorPeriod(fd: FormData) {
  const me = await requireMentor();
  const p = await one<{ start_date: string; end_date: string; start_time: string; end_time: string }>(
    "SELECT start_date, end_date, start_time, end_time FROM mentor_periods WHERE id = ? AND user_id = ?",
    Number(fd.get("id")),
    me.id,
  );
  if (!p) return;
  await run("DELETE FROM mentor_periods WHERE id = ? AND user_id = ?", Number(fd.get("id")), me.id);
  if (p.end_date >= today()) {
    const from = p.start_date > today() ? p.start_date : today();
    await notifyMentorScheduleChange(me, "cancelled the visits from", from, `Was coming until ${fmtDate(p.end_date)}, ${p.start_time}–${p.end_time}.`);
  }
  revalidatePath("/", "layout");
}

/** "Can't come" for one date of a visit period. */
export async function skipMentorPeriodDay(fd: FormData) {
  const me = await requireMentor();
  const periodId = Number(fd.get("period_id"));
  const date = str(fd, "date");
  const p = await one<{ start_date: string; end_date: string; weekdays: string; start_time: string; end_time: string }>(
    "SELECT start_date, end_date, weekdays, start_time, end_time FROM mentor_periods WHERE id = ? AND user_id = ?",
    periodId,
    me.id,
  );
  if (!p || !DATE_RE.test(date) || date < today() || date < p.start_date || date > p.end_date) return;
  if (!p.weekdays.split(",").map(Number).includes(weekdayOf(date))) return;
  const added = await tx(async () => {
    if (await one("SELECT 1 FROM mentor_changes WHERE kind = 'skip' AND period_id = ? AND date = ?", periodId, date)) return false;
    await run("INSERT INTO mentor_changes (user_id, date, kind, period_id) VALUES (?, ?, 'skip', ?)", me.id, date, periodId);
    return true;
  });
  if (added) await notifyMentorScheduleChange(me, "can't come", date, `Was coming ${p.start_time}–${p.end_time}.`);
  revalidatePath("/", "layout");
}

export async function addMentorVisit(_: FormState, fd: FormData): Promise<FormState> {
  const me = await requireMentor();
  const date = str(fd, "date");
  const times = readTimes(fd);
  if (!DATE_RE.test(date) || date < today()) return { error: "Pick today or a later date." };
  if (!times) return { error: "Enter when you arrive and a later time you leave." };
  const note = optStr(fd, "note")?.slice(0, 200);
  await run(
    "INSERT INTO mentor_changes (user_id, date, kind, start_time, end_time, note) VALUES (?, ?, 'extra', ?, ?, ?)",
    me.id,
    date,
    times.start,
    times.end,
    note,
  );
  await notifyMentorScheduleChange(me, "is coming", date, `${times.start}–${times.end}${note ? ` · ${note}` : ""}.`);
  revalidatePath("/", "layout");
  return { message: "Added. Everyone can see it on the Mentors page." };
}

export async function updateMentorVisit(changeId: number, _: FormState, fd: FormData): Promise<FormState> {
  const me = await requireMentor();
  const date = str(fd, "date");
  const times = readTimes(fd);
  if (!DATE_RE.test(date) || date < today()) return { error: "Pick today or a later date." };
  if (!times) return { error: "Enter when you arrive and a later time you leave." };
  const before = await one<{ date: string; start_time: string; end_time: string }>(
    "SELECT date, start_time, end_time FROM mentor_changes WHERE id = ? AND user_id = ? AND kind = 'extra'",
    changeId,
    me.id,
  );
  if (!before) return { error: "Visit not found." };
  await run(
    "UPDATE mentor_changes SET date = ?, start_time = ?, end_time = ?, note = ? WHERE id = ? AND user_id = ? AND kind = 'extra'",
    date,
    times.start,
    times.end,
    optStr(fd, "note")?.slice(0, 200),
    changeId,
    me.id,
  );
  if (before.date !== date || before.start_time !== times.start || before.end_time !== times.end) {
    await notifyMentorScheduleChange(
      me,
      "moved a visit to",
      date,
      `Now ${times.start}–${times.end}, instead of ${fmtDate(before.date)} ${before.start_time}–${before.end_time}.`,
    );
  }
  revalidatePath("/", "layout");
  return { message: "Saved." };
}

/** A mentor fixes the times of one of their own check-ins (a forgotten check-out, say). */
export async function updateMyVisit(visitId: number, _: FormState, fd: FormData): Promise<FormState> {
  const me = await requireMentor();
  const t = readVisitTimes(fd);
  if ("error" in t) return { error: t.error };
  const current = await one<{ check_out: string | null; out_method: string | null }>(
    "SELECT check_out, out_method FROM visits WHERE id = ? AND user_id = ?",
    visitId,
    me.id,
  );
  if (!current) return { error: "Visit not found." };
  const outMethod = t.checkOut ? (t.checkOut === current.check_out ? current.out_method : "self") : null;
  try {
    await run(
      "UPDATE visits SET check_in = ?, check_out = ?, out_method = ?, edited_by = ? WHERE id = ? AND user_id = ?",
      t.checkIn,
      t.checkOut,
      outMethod,
      me.id,
      visitId,
      me.id,
    );
  } catch {
    return { error: "You're already checked in at another visit. Add a leave time." };
  }
  revalidatePath("/", "layout");
  return { message: "Saved." };
}

export async function deleteMyVisit(visitId: number) {
  const me = await requireMentor();
  await run("DELETE FROM visits WHERE id = ? AND user_id = ?", visitId, me.id);
  revalidatePath("/", "layout");
}

/** Undoes a "can't come" or removes a one-off visit. */
export async function removeMentorChange(fd: FormData) {
  const me = await requireMentor();
  const change = await one<{ date: string; kind: "skip" | "extra"; start_time: string | null; end_time: string | null; slot_start: string | null; slot_end: string | null }>(
    `SELECT c.date, c.kind, c.start_time, c.end_time,
            COALESCE(s.start_time, p.start_time) AS slot_start, COALESCE(s.end_time, p.end_time) AS slot_end
       FROM mentor_changes c LEFT JOIN mentor_slots s ON s.id = c.slot_id LEFT JOIN mentor_periods p ON p.id = c.period_id
      WHERE c.id = ? AND c.user_id = ?`,
    Number(fd.get("id")),
    me.id,
  );
  if (!change) return;
  await run("DELETE FROM mentor_changes WHERE id = ? AND user_id = ?", Number(fd.get("id")), me.id);
  if (change.date >= today()) {
    if (change.kind === "skip") {
      await notifyMentorScheduleChange(me, "is coming after all", change.date, `${change.slot_start}–${change.slot_end}, as usual.`);
    } else {
      await notifyMentorScheduleChange(me, "isn't coming after all", change.date, `Cancelled the ${change.start_time}–${change.end_time} visit.`);
    }
  }
  revalidatePath("/", "layout");
}
