"use server";

import { revalidatePath } from "next/cache";
import { isStaff, requireUser } from "@/lib/auth";
import { one, run, tx } from "@/lib/db";
import { DATE_RE, TIME_RE, bool, optStr, str, type FormState } from "@/lib/forms";
import { fmtDate } from "@/lib/format";
import { today } from "@/lib/periods";
import { tz } from "@/lib/settings";
import { addDays, localParts, weekdayOf } from "@/lib/timeutil";
import { notifyMentorScheduleChange, tellMentor } from "@/lib/mentor-notices";
import { EXTRA_TEAMS, SUBTEAMS, getMember } from "@/lib/members";
import { WEEKDAY_NAMES } from "@/lib/meetings";
import { UNTIL_CLOSE_END, mentorPlan, periodDaysLabel, rowTimes, visitTimes, type PlanEntry } from "@/lib/mentors";
import { readVisitTimes } from "@/lib/visits";

/** Whose visits are being changed, and by whom when it isn't the mentor. */
type Mentor = { id: number; name: string; by: { id: number; name: string } | null };

/** The mentor themself, or the one in `mentor_id` when a captain or lead mentor plans for them. */
async function requireMentor(fd: FormData): Promise<Mentor> {
  const user = await requireUser();
  const id = fd.has("mentor_id") ? Number(str(fd, "mentor_id")) : user.id;
  if (id === user.id) {
    if (user.role !== "mentor") throw new Error("Only mentors can change mentor schedules.");
    return { id, name: user.name, by: null };
  }
  const mentor = isStaff(user) ? await getMember(id) : undefined;
  if (mentor?.role !== "mentor" || !mentor.active) throw new Error("Only captains and lead mentors can change a mentor's schedule for them.");
  return { id, name: mentor.name, by: { id: user.id, name: user.name } };
}

/** A weekly time that changed. Only the mentor hears, and only when someone else did it. */
async function weeklyChanged(me: Mentor, what: string) {
  if (me.by) await tellMentor(me.id, me.by.name, `${what}.`, "/calendar#plan", "weekly");
}
const weeklyLabel = (weekday: number, times: string) => `every ${WEEKDAY_NAMES[weekday]}, ${times}`;

/** For what only the mentor themself changes. */
async function requireSelf() {
  const user = await requireUser();
  if (user.role !== "mentor") throw new Error("Only mentors can change their check-ins.");
  return user;
}

const TIMES_ERROR = 'Enter when you arrive, and a later time you leave (or "Until close").';

/** A visit's times from a form: arriving, and leaving at a time or "until close". */
function readTimes(fd: FormData) {
  const start = str(fd, "start_time");
  const untilClose = bool(fd, "until_close");
  const end = untilClose ? UNTIL_CLOSE_END : str(fd, "end_time");
  if (!TIME_RE.test(start) || !TIME_RE.test(end) || end <= start) return null;
  return { start, end, untilClose };
}

/**
 * Today's visit from a weekly time or period, once it has started. When that weekly time or period is
 * removed, the visit is kept as a visit of its own, so what already happened today still counts.
 */
async function startedToday(userId: number, isIt: (e: PlanEntry) => boolean) {
  const [{ entries }] = await mentorPlan(today(), 1);
  const now = localParts(new Date(), tz()).time;
  return entries.find((e) => e.mentorId === userId && !e.skipped && isIt(e) && e.start <= now) ?? null;
}

function keepToday(userId: number, e: PlanEntry) {
  return run(
    "INSERT INTO mentor_changes (user_id, date, kind, start_time, end_time, until_close, note, created_at) VALUES (?, ?, 'extra', ?, ?, ?, ?, ?)",
    userId,
    today(),
    e.start,
    e.untilClose ? UNTIL_CLOSE_END : e.end,
    e.untilClose,
    e.note,
    new Date().toISOString(),
  );
}

function addSlot(userId: number, weekday: number, times: NonNullable<ReturnType<typeof readTimes>>, note: string | null | undefined) {
  return run(
    "INSERT INTO mentor_slots (user_id, weekday, start_time, end_time, until_close, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    userId,
    weekday,
    times.start,
    times.end,
    times.untilClose,
    note,
    new Date().toISOString(),
  );
}

export async function addMentorSlot(_: FormState, fd: FormData): Promise<FormState> {
  const me = await requireMentor(fd);
  const weekday = Number(fd.get("weekday"));
  const times = readTimes(fd);
  if (!(weekday >= 0 && weekday <= 6)) return { error: "Pick a day." };
  if (!times) return { error: TIMES_ERROR };
  await addSlot(me.id, weekday, times, optStr(fd, "note")?.slice(0, 200));
  await weeklyChanged(me, `Added a weekly time: ${weeklyLabel(weekday, visitTimes(times))}`);
  revalidatePath("/", "layout");
  return { message: `Added to ${me.by ? `${me.name}'s` : "your"} weekly schedule.` };
}

export async function updateMentorSlot(slotId: number, _: FormState, fd: FormData): Promise<FormState> {
  const me = await requireMentor(fd);
  const weekday = Number(fd.get("weekday"));
  const times = readTimes(fd);
  if (!(weekday >= 0 && weekday <= 6)) return { error: "Pick a day." };
  if (!times) return { error: TIMES_ERROR };
  const before = await one<{ weekday: number }>("SELECT weekday FROM mentor_slots WHERE id = ? AND user_id = ?", slotId, me.id);
  if (!before) return { error: "That weekly time was removed." };
  const moved = before.weekday !== weekday;
  const started = moved ? await startedToday(me.id, (e) => e.slotId === slotId) : null;
  await tx(async () => {
    if (started) await keepToday(me.id, started);
    // Moved to another day, it starts fresh there (created_at), so today isn't expected after the fact.
    await run(
      `UPDATE mentor_slots SET weekday = ?, start_time = ?, end_time = ?, until_close = ?, note = ?,
              created_at = CASE WHEN weekday = ? THEN created_at ELSE ? END
        WHERE id = ? AND user_id = ?`,
      weekday,
      times.start,
      times.end,
      times.untilClose,
      optStr(fd, "note")?.slice(0, 200),
      weekday,
      new Date().toISOString(),
      slotId,
      me.id,
    );
  });
  await weeklyChanged(me, `Changed a weekly time. It's now ${weeklyLabel(weekday, visitTimes(times))}`);
  revalidatePath("/", "layout");
  return { message: "Saved." };
}

export async function removeMentorSlot(fd: FormData) {
  const me = await requireMentor(fd);
  const id = Number(fd.get("id"));
  const started = await startedToday(me.id, (e) => e.slotId === id);
  const removed = await tx(async () => {
    const slot = await one<{ weekday: number; start_time: string; end_time: string; until_close: number }>(
      "DELETE FROM mentor_slots WHERE id = ? AND user_id = ? RETURNING weekday, start_time, end_time, until_close",
      id,
      me.id,
    );
    if (started && slot) await keepToday(me.id, started);
    return slot;
  });
  if (removed) await weeklyChanged(me, `Removed the weekly time ${weeklyLabel(removed.weekday, rowTimes(removed))}`);
  revalidatePath("/", "layout");
}

/** "Can't come" for one date of a weekly slot. */
export async function skipMentorSlot(fd: FormData) {
  const me = await requireMentor(fd);
  const slotId = Number(fd.get("slot_id"));
  const date = str(fd, "date");
  const slot = await one<{ weekday: number; start_time: string; end_time: string; until_close: number }>(
    "SELECT weekday, start_time, end_time, until_close FROM mentor_slots WHERE id = ? AND user_id = ?",
    slotId,
    me.id,
  );
  if (!slot || !DATE_RE.test(date) || weekdayOf(date) !== slot.weekday || date < today()) return;
  const added = await tx(async () => {
    if (await one("SELECT 1 FROM mentor_changes WHERE kind = 'skip' AND slot_id = ? AND date = ?", slotId, date)) return false;
    await run("INSERT INTO mentor_changes (user_id, date, kind, slot_id) VALUES (?, ?, 'skip', ?)", me.id, date, slotId);
    return true;
  });
  if (added) await notifyMentorScheduleChange(me, "can't come", date, `Usually there ${rowTimes(slot)}.`);
  revalidatePath("/", "layout");
}

/**
 * A visit period: from one date to another, on the weekdays picked, arriving and leaving at the same
 * times, helping one team (or all subteams). Shows in the Calendar.
 */
export async function addMentorPeriod(_: FormState, fd: FormData): Promise<FormState> {
  const me = await requireMentor(fd);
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
  if (!times) return { error: TIMES_ERROR };
  if (team && !SUBTEAMS.includes(team) && !EXTRA_TEAMS.includes(team)) return { error: "Pick the team you're helping." };
  const note = optStr(fd, "note")?.slice(0, 200);
  await run(
    `INSERT INTO mentor_periods (user_id, start_date, end_date, weekdays, start_time, end_time, until_close, team, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    me.id,
    start,
    end,
    weekdays.join(","),
    times.start,
    times.end,
    times.untilClose,
    team,
    note,
    new Date().toISOString(),
  );
  await notifyMentorScheduleChange(
    me,
    "is coming from",
    start,
    `Until ${fmtDate(end)}: ${periodDaysLabel(weekdays.join(","))} ${visitTimes(times)}, helping ${team ?? "all subteams"}${note ? ` · ${note}` : ""}.`,
  );
  revalidatePath("/", "layout");
  return { message: "Added. Everyone can see it in the Calendar." };
}

export async function removeMentorPeriod(fd: FormData) {
  const me = await requireMentor(fd);
  const id = Number(fd.get("id"));
  const p = await one<{ start_date: string; end_date: string; start_time: string; end_time: string; until_close: number }>(
    "SELECT start_date, end_date, start_time, end_time, until_close FROM mentor_periods WHERE id = ? AND user_id = ?",
    id,
    me.id,
  );
  if (!p) return;
  const started = await startedToday(me.id, (e) => e.periodId === id);
  await tx(async () => {
    const removed = await run("DELETE FROM mentor_periods WHERE id = ? AND user_id = ?", id, me.id);
    if (started && removed.changes > 0) await keepToday(me.id, started);
  });
  if (p.end_date >= today()) {
    const from = p.start_date > today() ? p.start_date : today();
    await notifyMentorScheduleChange(me, "cancelled the visits from", from, `Was coming until ${fmtDate(p.end_date)}, ${rowTimes(p)}.`);
  }
  revalidatePath("/", "layout");
}

/** "Can't come" for one date of a visit period. */
export async function skipMentorPeriodDay(fd: FormData) {
  const me = await requireMentor(fd);
  const periodId = Number(fd.get("period_id"));
  const date = str(fd, "date");
  const p = await one<{ start_date: string; end_date: string; weekdays: string; start_time: string; end_time: string; until_close: number }>(
    "SELECT start_date, end_date, weekdays, start_time, end_time, until_close FROM mentor_periods WHERE id = ? AND user_id = ?",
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
  if (added) await notifyMentorScheduleChange(me, "can't come", date, `Was coming ${rowTimes(p)}.`);
  revalidatePath("/", "layout");
}

/** Other times for one date of a weekly time or visit period ("I'll stay until close this Sunday"): that date's usual visit is replaced by one of its own. */
export async function changeMentorVisitDay(date: string, slotId: number | null, periodId: number | null, _: FormState, fd: FormData): Promise<FormState> {
  const me = await requireMentor(fd);
  if (!DATE_RE.test(date) || date < today()) return { error: "That visit is over." };
  const times = readTimes(fd);
  if (!times) return { error: TIMES_ERROR };
  const [{ entries }] = await mentorPlan(date, 1);
  const usual = entries.find((e) => e.mentorId === me.id && !e.skipped && e.kind !== "extra" && e.slotId === slotId && e.periodId === periodId);
  if (!usual) return { error: "That visit isn't on anymore." };
  const now = new Date().toISOString();
  await tx(async () => {
    await run("INSERT INTO mentor_changes (user_id, date, kind, slot_id, period_id, created_at) VALUES (?, ?, 'skip', ?, ?, ?)", me.id, date, slotId, periodId, now);
    await run(
      "INSERT INTO mentor_changes (user_id, date, kind, start_time, end_time, until_close, note, created_at) VALUES (?, ?, 'extra', ?, ?, ?, ?, ?)",
      me.id,
      date,
      times.start,
      times.end,
      times.untilClose,
      optStr(fd, "note")?.slice(0, 200),
      now,
    );
  });
  await notifyMentorScheduleChange(me, "changed their times for", date, `Now ${visitTimes(times)}, instead of ${visitTimes(usual)}.`);
  revalidatePath("/", "layout");
  return { message: "Saved for this day." };
}

/** A visit on one date, or with "every week" ticked, a weekly time on that date's weekday. */
export async function addMentorVisit(_: FormState, fd: FormData): Promise<FormState> {
  const me = await requireMentor(fd);
  const date = str(fd, "date");
  const times = readTimes(fd);
  if (!DATE_RE.test(date) || date < today()) return { error: "Pick today or a later date." };
  if (!times) return { error: TIMES_ERROR };
  const note = optStr(fd, "note")?.slice(0, 200);
  if (bool(fd, "every_week")) {
    await addSlot(me.id, weekdayOf(date), times, note);
    await weeklyChanged(me, `Added a weekly time: ${weeklyLabel(weekdayOf(date), visitTimes(times))}`);
    revalidatePath("/", "layout");
    return { message: `Added to ${me.by ? `${me.name}'s` : "your"} weekly times: every ${WEEKDAY_NAMES[weekdayOf(date)]}, ${visitTimes(times)}.` };
  }
  await run(
    "INSERT INTO mentor_changes (user_id, date, kind, start_time, end_time, until_close, note, created_at) VALUES (?, ?, 'extra', ?, ?, ?, ?, ?)",
    me.id,
    date,
    times.start,
    times.end,
    times.untilClose,
    note,
    new Date().toISOString(),
  );
  await notifyMentorScheduleChange(me, "is coming", date, `${visitTimes(times)}${note ? ` · ${note}` : ""}.`);
  revalidatePath("/", "layout");
  return { message: "Added. Everyone can see it in the Calendar." };
}

export async function updateMentorVisit(changeId: number, _: FormState, fd: FormData): Promise<FormState> {
  const me = await requireMentor(fd);
  const date = str(fd, "date");
  const times = readTimes(fd);
  if (!DATE_RE.test(date) || date < today()) return { error: "Pick today or a later date." };
  if (!times) return { error: TIMES_ERROR };
  const before = await one<{ date: string; start_time: string; end_time: string; until_close: number }>(
    "SELECT date, start_time, end_time, until_close FROM mentor_changes WHERE id = ? AND user_id = ? AND kind = 'extra'",
    changeId,
    me.id,
  );
  if (!before) return { error: "Visit not found." };
  if (before.date < today()) return { error: "That visit is over." };
  await run(
    `UPDATE mentor_changes SET date = ?, start_time = ?, end_time = ?, until_close = ?, note = ?, created_at = ?
      WHERE id = ? AND user_id = ? AND kind = 'extra'`,
    date,
    times.start,
    times.end,
    times.untilClose,
    optStr(fd, "note")?.slice(0, 200),
    // Saved after a planned absence, the visit is on again (mentors.ts).
    new Date().toISOString(),
    changeId,
    me.id,
  );
  if (before.date !== date || before.start_time !== times.start || before.end_time !== times.end || !!before.until_close !== times.untilClose) {
    await notifyMentorScheduleChange(
      me,
      "moved a visit to",
      date,
      `Now ${visitTimes(times)}, instead of ${fmtDate(before.date)} ${rowTimes(before)}.`,
    );
  }
  revalidatePath("/", "layout");
  return { message: "Saved." };
}

/** A mentor fixes the times of one of their own check-ins (a forgotten check-out, say). */
export async function updateMyVisit(visitId: number, _: FormState, fd: FormData): Promise<FormState> {
  const me = await requireSelf();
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
  const me = await requireSelf();
  await run("DELETE FROM visits WHERE id = ? AND user_id = ?", visitId, me.id);
  revalidatePath("/", "layout");
}

/** Undoes a "can't come" or removes a one-off visit. */
export async function removeMentorChange(fd: FormData) {
  const me = await requireMentor(fd);
  // The visit's own times, or those of the weekly time or period a "can't come" was for.
  const change = await one<{ date: string; kind: "skip" | "extra"; start_time: string | null; end_time: string | null; until_close: number }>(
    `SELECT c.date, c.kind, COALESCE(c.start_time, s.start_time, p.start_time) AS start_time,
            COALESCE(c.end_time, s.end_time, p.end_time) AS end_time,
            CASE WHEN c.kind = 'extra' THEN c.until_close ELSE COALESCE(s.until_close, p.until_close, 0) END AS until_close
       FROM mentor_changes c LEFT JOIN mentor_slots s ON s.id = c.slot_id LEFT JOIN mentor_periods p ON p.id = c.period_id
      WHERE c.id = ? AND c.user_id = ?`,
    Number(fd.get("id")),
    me.id,
  );
  if (!change) return;
  await run("DELETE FROM mentor_changes WHERE id = ? AND user_id = ?", Number(fd.get("id")), me.id);
  if (change.date >= today()) {
    if (change.kind === "skip") {
      await notifyMentorScheduleChange(me, "is coming after all", change.date, `${rowTimes(change)}, as usual.`);
    } else {
      await notifyMentorScheduleChange(me, "isn't coming after all", change.date, `Cancelled the ${rowTimes(change)} visit.`);
    }
  }
  revalidatePath("/", "layout");
}
