import { forWeek, parseAudience } from "./audience";
import { all, one, run, tx } from "./db";
import { fmtDate } from "./format";
import { nameWeekMeetings, seasonWeeksBetween } from "./season-weeks";
import { getSettings, tz } from "./settings";
import { addDays, localParts, weekdayOf, zonedToUtc } from "./timeutil";

export type Meeting = {
  id: number;
  title: string;
  date: string;
  start_time: string;
  end_time: string;
  mandatory: number;
  rsvp: number;
  cancelled: number;
  notes: string | null;
  schedule_id: number | null;
  missing_alert_at: string | null;
  slack_sent_at: string | null;
  rsvp_open_push_at: string | null;
  rsvp_reminder_at: string | null;
  rsvp_closed_at: string | null;
  /** Who needs to come, as JSON (see audience.ts); null = the whole team. */
  audience: string | null;
  /** Hours before the start to notify everyone expected; null = no reminder. */
  reminder_hours: number | null;
  reminder_sent_at: string | null;
  /** One-off meetings with volunteer slots: ask again this many hours after the first ask; null = once. */
  volunteer_reask_hours: number | null;
  volunteer_ask_at: string | null;
  volunteer_reask_at: string | null;
  /** Open: everyone sees it and gets an FYI; closed (0): only the people invited see it. */
  open_to_all: number;
  fyi_sent_at: string | null;
  /** When the leads there were reminded to check out their members (lead-checkouts.ts). */
  checkout_reminder_at: string | null;
  /** One-off meetings with no check-in: answering Coming or Late counts as being there (attendance.ts, rsvp-visits.ts). */
  no_checkin: number;
  auto_visits_at: string | null;
  /** Students sign up for a ride home (rides.ts). */
  rides: number;
  rides_alert_at: string | null;
  /** Weekly meetings: when captains and lead mentors were told no mentor stays until close (closing-mentor.ts). */
  closing_alert_at: string | null;
  /** The title it had before its season week named it (season-weeks.ts); null when no week does. */
  base_title: string | null;
  /** Renamed by hand during a season week, so the week leaves it alone. */
  own_title: number;
};

export type SlotApplies = "all" | "in_season" | "off_season";

/** A slot of the schedule: one weekday every week, or every day from start_date to end_date. Its meetings are "weekly" ones either way. */
export type ScheduleRule = {
  id: number;
  /** 0 = Sunday; null = every day between its dates. */
  weekday: number | null;
  start_date: string | null;
  end_date: string | null;
  start_time: string;
  end_time: string;
  title: string;
  active: number;
  generated_until: string | null;
  applies: SlotApplies;
  /** Copied to each meeting the slot creates (see audience.ts); null = the whole team. */
  audience: string | null;
  /** Copied to each meeting the slot creates; null = no reminder. */
  reminder_hours: number | null;
  /** Copied to each meeting the slot creates: rides home sign-up. */
  rides: number;
  /** Copied to each meeting the slot creates: 0 = closed. */
  open_to_all: number;
};

export const APPLIES_LABEL: Record<SlotApplies, string> = {
  all: "Every week",
  in_season: "In-season only",
  off_season: "Off-season only",
};

export type RsvpResponse = "yes" | "late" | "no";
export type Rsvp = {
  meeting_id: number;
  user_id: number;
  response: RsvpResponse;
  note: string | null;
  /** For "late": the upper end of the expected delay in minutes (see late-by.ts). */
  late_by_min: number | null;
  responded_at: string;
  /** The captain who set this answer, or null when the member answered. */
  updated_by: number | null;
  /** The planned absence that answered for them (absences.ts); null once anyone answers by hand. */
  absence_id: number | null;
  /** Coming or Late but leaving before the end: their short reason; null when staying to the end. */
  leaving_early: string | null;
  /** The standing late arrival that answered for them (standing-lates.ts); null once anyone answers by hand. */
  standing_late_id: number | null;
};

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** What follows "every": "Sunday", or "day, Sun 3 Jan – Sat 9 Jan". */
export function slotDays(slot: Pick<ScheduleRule, "weekday" | "start_date" | "end_date">) {
  return slot.weekday === null ? `day, ${fmtDate(slot.start_date!)} – ${fmtDate(slot.end_date!)}` : WEEKDAY_NAMES[slot.weekday];
}

/** A meeting from the weekly schedule (or one that repeats every day). Mentors come to these by their planned visits (mentors.ts), without an RSVP. */
export function isWeekly(m: Pick<Meeting, "schedule_id">) {
  return m.schedule_id !== null;
}

/** Closed: only the people invited see it. */
export function isClosed(m: Pick<Meeting, "open_to_all">) {
  return !m.open_to_all;
}

/** Whether to call a meeting open: not a weekly one for the whole team, which everyone comes to anyway. */
export function showsOpen(m: Pick<Meeting, "open_to_all" | "schedule_id" | "audience">) {
  return !!m.open_to_all && !(isWeekly(m) && parseAudience(m.audience) === null);
}

export function meetingWindow(m: Pick<Meeting, "date" | "start_time" | "end_time">) {
  const zone = tz();
  const start = zonedToUtc(m.date, m.start_time, zone);
  let end = zonedToUtc(m.date, m.end_time, zone);
  if (end <= start) end = new Date(start.getTime() + 3_600_000); // guard against bad input
  return { start, end };
}

export async function getMeeting(id: number) {
  if (!Number.isSafeInteger(id)) return undefined; // e.g. /meetings/abc
  return one<Meeting>("SELECT * FROM meetings WHERE id = ?", id);
}

/** Meetings whose local date falls in [fromDate, toDate], both inclusive. */
export function meetingsBetween(fromDate: string, toDate: string, includeCancelled = true) {
  return all<Meeting>(
    `SELECT * FROM meetings WHERE date >= ? AND date <= ? AND (? = 1 OR cancelled = 0) ORDER BY date, start_time`,
    fromDate,
    toDate,
    includeCancelled,
  );
}

export function meetingsOn(date: string) {
  return meetingsBetween(date, date, false);
}

/** The meeting happening now, or else the next one today or later. `closed`: closed meetings count too. */
export async function currentOrNextMeeting({ closed = true, now = new Date() }: { closed?: boolean; now?: Date } = {}) {
  const t = localParts(now, tz()).date;
  for (const m of await meetingsBetween(t, addDays(t, 14), false)) {
    if (meetingWindow(m).end > now && (closed || !isClosed(m))) return m;
  }
  return undefined;
}

/** Meetings members should be answering right now: RSVP enabled, not started, within the RSVP window. */
/**
 * Meetings taking answers right now: RSVP enabled and not started. Weekly meetings open
 * `rsvp_open_hours` before the start; one-off meetings as soon as they're created.
 */
export async function openRsvpMeetings(now = new Date()) {
  const { rsvp_open_hours } = await getSettings();
  const t = localParts(now, tz()).date;
  const horizon = now.getTime() + rsvp_open_hours * 3_600_000;
  const soon = await meetingsBetween(t, addDays(t, Math.ceil(rsvp_open_hours / 24) + 1), false);
  const oneOffs = await all<Meeting>("SELECT * FROM meetings WHERE schedule_id IS NULL AND cancelled = 0 AND date >= ?", t);
  return [...new Map([...soon, ...oneOffs].map((m) => [m.id, m])).values()]
    .filter((m) => {
      if (!m.rsvp) return false;
      const { start } = meetingWindow(m);
      return start > now && (m.schedule_id === null || start.getTime() <= horizon);
    })
    .sort((a, b) => meetingWindow(a).start.getTime() - meetingWindow(b).start.getTime());
}

export async function rsvpsFor(meetingIds: number[]) {
  if (meetingIds.length === 0) return [];
  return all<Rsvp>(`SELECT * FROM rsvps WHERE meeting_id IN (${meetingIds.map(() => "?").join(",")})`, ...meetingIds);
}

/** Saves an answer. `updatedBy` is the captain who set it, or null when the member answered. */
export async function setRsvp(
  meetingId: number,
  userId: number,
  response: RsvpResponse,
  note: string | null,
  lateByMin: number | null,
  updatedBy: number | null = null,
  absenceId: number | null = null,
  /** Leaving early with this reason, or null for not; leave out to keep what they said before. */
  leavingEarly?: string | null,
  /** The standing late arrival answering for them; any other answer clears it. */
  standingLateId: number | null = null,
) {
  await run(
    `INSERT INTO rsvps (meeting_id, user_id, response, note, late_by_min, responded_at, updated_by, absence_id, standing_late_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(meeting_id, user_id) DO UPDATE SET response = excluded.response, note = excluded.note,
       late_by_min = excluded.late_by_min, responded_at = excluded.responded_at, updated_by = excluded.updated_by,
       absence_id = excluded.absence_id, standing_late_id = excluded.standing_late_id`,
    meetingId,
    userId,
    response,
    note,
    lateByMin,
    new Date().toISOString(),
    updatedBy,
    absenceId,
    standingLateId,
  );
  // "Can't come" has no leaving early; otherwise change it only when given.
  if (response === "no" || leavingEarly !== undefined) {
    await run("UPDATE rsvps SET leaving_early = ? WHERE meeting_id = ? AND user_id = ?", response === "no" ? null : (leavingEarly ?? null), meetingId, userId);
  }
}

/** When members stop being able to answer, `closeHours` before the start; null when there's no deadline. */
export function rsvpDeadline(m: Pick<Meeting, "date" | "start_time" | "end_time">, closeHours: number) {
  return closeHours > 0 ? new Date(meetingWindow(m).start.getTime() - closeHours * 3_600_000) : null;
}

/** The slots still creating meetings: not the removed ones, nor daily ones that are over. */
export function listSchedule() {
  return all<ScheduleRule>(
    "SELECT * FROM schedule WHERE active = 1 AND (end_date IS NULL OR end_date >= ?) ORDER BY weekday, start_date, start_time",
    localParts(new Date(), tz()).date,
  );
}

/** In-season if an in-season period covers the date; every other date counts as off-season. */
export async function seasonKindOn(date: string): Promise<"in_season" | "off_season"> {
  return (await one("SELECT 1 FROM seasons WHERE kind = 'in_season' AND start_date <= ? AND end_date >= ?", date, date))
    ? "in_season"
    : "off_season";
}

type SlotDates = Pick<ScheduleRule, "weekday" | "start_date" | "end_date" | "applies">;

const isSlotDay = (rule: SlotDates, date: string) =>
  rule.weekday === null ? rule.start_date! <= date && date <= rule.end_date! : weekdayOf(date) === rule.weekday;

export function slotAppliesOn(rule: SlotDates, date: string, kind: "in_season" | "off_season") {
  return isSlotDay(rule, date) && (rule.applies === "all" || rule.applies === kind);
}

/** Every date from one to another. */
function datesIn(from: string, to: string) {
  const dates: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
  return dates;
}

/**
 * For a slot for the subteams of the week: how many meetings it has from today on, in which season weeks, and
 * the other weeks with why they have none. Not the ones whose day is over, or was deleted by a captain.
 */
export async function weekSlotCoverage(slot: ScheduleRule, now = new Date()) {
  const today = localParts(now, (await getSettings()).timezone).date;
  const from = slot.start_date && slot.start_date > today ? slot.start_date : today;
  const weeks = await seasonWeeksBetween(from, slot.end_date ?? "9999-12-31");
  const meetings = (await all<{ date: string }>("SELECT date FROM meetings WHERE schedule_id = ? AND date >= ?", slot.id, from)).map((m) => m.date);
  const covered: string[] = [];
  const without = { teams: [] as string[], day: [] as string[], season: [] as string[] };
  const { kindOn } = await seasonKinds();
  for (const w of weeks) {
    if (meetings.some((d) => w.start_date <= d && d <= w.end_date)) {
      covered.push(w.name);
      continue;
    }
    const days = datesIn(w.start_date, w.end_date).filter((d) => isSlotDay(slot, d));
    if (!w.teams.length) without.teams.push(w.name);
    else if (!days.length) without.day.push(w.name);
    else if (!days.some((d) => slotAppliesOn(slot, d, kindOn(d)))) without.season.push(w.name);
  }
  return { meetings: meetings.length, covered, without };
}

/** The main subteams of the season week on a date, looked up once for all of [from, to]. */
async function weekTeamsIn(from: string, to: string) {
  const weeks = await seasonWeeksBetween(from, to);
  return (date: string) => weeks.find((w) => w.start_date <= date && date <= w.end_date)?.teams ?? [];
}

/** In-season meetings aren't created further ahead than this, in case of a typo in the year of a season. */
const MAX_DAYS_AHEAD = 366;

/** In-season or off-season for any date, looked up once; and the last in-season date there is. */
async function seasonKinds() {
  const seasons = await all<{ start_date: string; end_date: string }>("SELECT start_date, end_date FROM seasons WHERE kind = 'in_season'");
  return {
    kindOn: (date: string) => (seasons.some((s) => s.start_date <= date && date <= s.end_date) ? "in_season" : "off_season"),
    lastInSeason: seasons.reduce((last, s) => (s.end_date > last ? s.end_date : last), ""),
  } as const;
}

/**
 * Creates meetings from the weekly schedule, and names the ones in a season week. In-season ones are created up to
 * the end of the season, so mentors can plan their visits; off-season ones `schedule_days_ahead` days from today,
 * and a daily slot's all at once. A slot for the subteams of the week has none on days without any.
 *
 * generated_until is how far a slot's off-season days were done. When that moves on (every day) the rest of the
 * season is gone over again, which only adds what's missing.
 */
export async function ensureScheduledMeetings(now = new Date()) {
  const { schedule_days_ahead, timezone } = await getSettings();
  const today = localParts(now, timezone).date;
  const horizon = addDays(today, schedule_days_ahead);
  const firstOf = (rule: ScheduleRule) => {
    const next = rule.generated_until ? addDays(rule.generated_until, 1) : (rule.start_date ?? today);
    return next < today ? today : next;
  };
  const lastOf = (rule: ScheduleRule) => rule.end_date ?? horizon;
  const due = (await all<ScheduleRule>("SELECT * FROM schedule WHERE active = 1")).filter((r) => firstOf(r) <= lastOf(r));
  if (due.length) {
    const { kindOn, lastInSeason } = await seasonKinds();
    const yearAhead = addDays(today, MAX_DAYS_AHEAD);
    const restOfSeason = datesIn(addDays(horizon, 1), lastInSeason < yearAhead ? lastInSeason : yearAhead).filter((d) => kindOn(d) === "in_season");
    const weekTeams = await weekTeamsIn(today, "9999-12-31");
    for (const { id } of due) {
      await tx(async () => {
        const rule = await one<ScheduleRule>("SELECT * FROM schedule WHERE id = ? AND active = 1", id);
        if (!rule || firstOf(rule) > lastOf(rule)) return; // removed, or just done by another request
        const forWeeks = !!parseAudience(rule.audience)?.week;
        const meetings = [];
        for (const date of [...datesIn(firstOf(rule), lastOf(rule)), ...(rule.end_date ? [] : restOfSeason)]) {
          if (!slotAppliesOn(rule, date, kindOn(date))) continue;
          const audience = forWeek(rule.audience, weekTeams(date));
          if (audience === undefined) continue;
          // Not one that's over today already, or everyone would be absent. One that's on when its week gets its
          // subteams neither: they didn't know.
          const { start, end } = meetingWindow({ date, start_time: rule.start_time, end_time: rule.end_time });
          if ((forWeeks ? start : end) > now) meetings.push({ date, audience });
        }
        if (meetings.length) {
          // Open ones don't send an FYI: a season of them would send dozens at once.
          await run(
            `INSERT INTO meetings (title, date, start_time, end_time, mandatory, rsvp, schedule_id, audience, reminder_hours, rides, open_to_all, fyi_sent_at)
             SELECT s.title, d.date, s.start_time, s.end_time, 1, 1, s.id, d.audience, s.reminder_hours, s.rides, s.open_to_all, CASE WHEN s.open_to_all = 1 THEN ?::text END
               FROM schedule s, json_to_recordset(?::json) AS d(date text, audience text)
              WHERE s.id = ?
                AND NOT EXISTS (SELECT 1 FROM meetings m WHERE m.schedule_id = s.id AND m.date = d.date)
                AND NOT EXISTS (SELECT 1 FROM schedule_skips k WHERE k.schedule_id = s.id AND k.date = d.date)
              ORDER BY d.date`,
            now.toISOString(),
            JSON.stringify(meetings),
            id,
          );
        }
        await run("UPDATE schedule SET generated_until = ? WHERE id = ?", lastOf(rule), id);
      });
    }
  }
  await nameWeekMeetings();
}

/** Meetings and slots for the "Subteam(s) of the week" (audience.ts). */
const FOR_WEEK = `audience LIKE '%"week":true%'`;

/**
 * Gives a meeting that hasn't started a slot's audience, with the subteams of its week. Without any there's no
 * meeting: it's removed, unless someone answered (by hand) or it's cancelled. New people are asked if they're coming.
 */
async function applyWeekAudience(m: Meeting, slotAudience: string | null, weekTeams: string[]) {
  const audience = forWeek(slotAudience, weekTeams);
  if (audience === undefined) {
    if (m.cancelled) return;
    await run(
      "DELETE FROM meetings WHERE id = ? AND NOT EXISTS (SELECT 1 FROM rsvps r WHERE r.meeting_id = meetings.id AND r.absence_id IS NULL AND r.standing_late_id IS NULL)",
      m.id,
    );
  } else if (audience !== m.audience) {
    await run("UPDATE meetings SET audience = ?, rsvp_open_push_at = NULL, rsvp_reminder_at = NULL WHERE id = ?", audience, m.id);
  }
}

/**
 * After a season week changes: the meetings for the subteams of the week that haven't started get the new
 * subteams, and are created and removed as weeks come and go. `slot`: one slot whose audience was just changed
 * to or from the subteams of the week.
 */
export async function syncWeekSubteams(slot?: ScheduleRule, now = new Date()) {
  const today = localParts(now, (await getSettings()).timezone).date;
  const weekTeams = await weekTeamsIn(today, "9999-12-31");
  await tx(async () => {
    const meetings = await all<Meeting>(`SELECT * FROM meetings WHERE schedule_id IS NOT NULL AND date >= ? AND (schedule_id = ?::int OR ${FOR_WEEK})`, today, slot?.id ?? null);
    for (const m of meetings) {
      if (meetingWindow(m).start > now) await applyWeekAudience(m, m.schedule_id === slot?.id ? slot!.audience : m.audience, weekTeams(m.date));
    }
    await run(`UPDATE schedule SET generated_until = NULL WHERE id = ?::int OR ${FOR_WEEK}`, slot?.id ?? null);
  });
  await ensureScheduledMeetings(now);
}

/**
 * After the season dates change: removes future meetings whose slot no longer applies on that date (unless
 * someone already answered the RSVP by hand, or a captain moved it there), then fills in any dates a slot now applies to.
 */
export async function resyncSchedule(now = new Date()) {
  const today = localParts(now, (await getSettings()).timezone).date;
  const rules = new Map((await all<ScheduleRule>("SELECT * FROM schedule WHERE active = 1")).map((r) => [r.id, r]));
  const { kindOn } = await seasonKinds();
  await tx(async () => {
    const unanswered = await all<Meeting>(
      `SELECT * FROM meetings WHERE schedule_id IS NOT NULL AND date > ?
         AND NOT EXISTS (SELECT 1 FROM rsvps r WHERE r.meeting_id = meetings.id AND r.absence_id IS NULL AND r.standing_late_id IS NULL)`,
      today,
    );
    const gone = unanswered.filter((m) => {
      const rule = rules.get(m.schedule_id!);
      return !rule || (isSlotDay(rule, m.date) && !slotAppliesOn(rule, m.date, kindOn(m.date)));
    });
    await run("DELETE FROM meetings WHERE id IN (SELECT value::int FROM json_array_elements_text(?::json))", JSON.stringify(gone.map((m) => m.id)));
    await run("UPDATE schedule SET generated_until = NULL");
  });
  await ensureScheduledMeetings(now);
}
