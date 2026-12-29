"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { one, run, tx } from "@/lib/db";
import { DATE_RE, TIME_RE, bool, int, optStr, str, type FormState } from "@/lib/forms";
import { fmtDate } from "@/lib/format";
import { LATE_BY_OPTIONS } from "@/lib/late-by";
import { forWeek, parseAudience, readAudience } from "@/lib/audience";
import { WEEKDAY_NAMES, ensureScheduledMeetings, getMeeting, setRsvp, syncWeekSubteams, weekSlotCoverage, type Meeting, type RsvpResponse, type ScheduleRule } from "@/lib/meetings";
import { EXTRA_TEAMS, SUBTEAMS } from "@/lib/members";
import { today } from "@/lib/periods";
import { sendRsvpNotifications } from "@/lib/rsvp-reminders";
import { DEFAULT_TITLE } from "@/lib/meeting-title";
import { nameWeekMeetings, seasonWeekOn } from "@/lib/season-weeks";
import { getSettings } from "@/lib/settings";
import { addDays } from "@/lib/timeutil";
import { MENTOR_SLOT, sendVolunteerAsks } from "@/lib/volunteers";
import { sendOpenMeetingFyi } from "@/lib/open-meetings";
import { applyAbsencesToNewMeetings } from "@/lib/absences";

/** The teams a meeting can be limited to. */
const AUDIENCE_TEAMS = [...SUBTEAMS, ...EXTRA_TEAMS];

/** The optional "Reminder (hours before)" field: null when empty, "invalid" outside 1–168 (a week). */
function readReminder(fd: FormData) {
  if (!str(fd, "reminder_hours")) return null;
  const hours = int(fd, "reminder_hours");
  return hours !== null && hours >= 1 && hours <= 168 ? hours : "invalid";
}
const REMINDER_ERROR = "Set the reminder 1–168 hours before the meeting, or leave it empty.";

/**
 * A one-off meeting's "Ask for volunteers" rows (how many, from which team; "" = anyone), merged by
 * team, and how many hours after the first ask to ask again (empty = once).
 */
function readVolunteerRequest(fd: FormData, audience: string | null) {
  const counts = fd.getAll("vol_count").map(String);
  const teams = fd.getAll("vol_team").map(String);
  const wanted = new Map<string, number>();
  for (const [i, c] of counts.entries()) {
    if (!c.trim()) continue;
    const n = Number(c);
    const team = teams[i] ?? "";
    if (!Number.isInteger(n) || n < 1 || n > 100) return { error: "Ask for 1–100 volunteers per row, or leave the row empty." } as const;
    if (team && team !== MENTOR_SLOT && !AUDIENCE_TEAMS.includes(team)) return { error: "Pick a team for each volunteer row." } as const;
    wanted.set(team, (wanted.get(team) ?? 0) + n);
  }
  const slots = [...wanted].map(([team, n]) => ({ team: team || null, wanted: n }));
  // With the whole team expected (mentors included) there's nobody left to volunteer.
  if (slots.length && audience === null) {
    return { error: "The whole team, mentors included, is already invited to this meeting and gets asked \"Will you come?\", so nobody is left to volunteer. Under \"Who needs to come\", pick teams or people, or \"Only volunteers\"." } as const;
  }
  let reaskHours: number | null = null;
  if (str(fd, "vol_reask_hours")) {
    reaskHours = int(fd, "vol_reask_hours");
    if (reaskHours === null || reaskHours < 1 || reaskHours > 336) return { error: "Ask again 1–336 hours after creating the meeting, or leave it empty." } as const;
  }
  return { slots, reaskHours: slots.length ? reaskHours : null };
}

async function saveVolunteerSlots(meetingId: number, slots: { team: string | null; wanted: number }[]) {
  await run("DELETE FROM volunteer_slots WHERE meeting_id = ?", meetingId);
  for (const s of slots) await run("INSERT INTO volunteer_slots (meeting_id, team, wanted) VALUES (?, ?, ?)", meetingId, s.team, s.wanted);
}

/** The longest a daily meeting can run: a typo in a date shouldn't make hundreds. */
const MAX_DAILY_DAYS = 92;

/** Remembers not to create a slot's meeting on this date again: a captain deleted it or moved it away. */
async function skipSlotDate(m: Meeting) {
  if (m.schedule_id !== null) await run("INSERT INTO schedule_skips (schedule_id, date) VALUES (?, ?) ON CONFLICT DO NOTHING", m.schedule_id, m.date);
}

function readMeeting(fd: FormData) {
  const title = str(fd, "title") || DEFAULT_TITLE;
  const date = str(fd, "date");
  const start = str(fd, "start_time");
  const end = str(fd, "end_time");
  if (!DATE_RE.test(date)) return { error: "Pick a date." } as const;
  if (!TIME_RE.test(start) || !TIME_RE.test(end)) return { error: "Enter start and end times." } as const;
  if (end <= start) return { error: "The meeting must end after it starts." } as const;
  const reminderHours = readReminder(fd);
  if (reminderHours === "invalid") return { error: REMINDER_ERROR } as const;
  if (bool(fd, "no_checkin") && !bool(fd, "rsvp")) {
    return { error: "A meeting without check-in needs RSVPs: the answers decide who was there." } as const;
  }
  return {
    title,
    date,
    start,
    end,
    mandatory: bool(fd, "mandatory"),
    rsvp: bool(fd, "rsvp"),
    // Open unless "Closed meeting" is ticked.
    openToAll: !bool(fd, "closed"),
    noCheckin: bool(fd, "no_checkin"),
    rides: bool(fd, "rides"),
    notes: optStr(fd, "notes"),
    audience: readAudience(fd, AUDIENCE_TEAMS),
    reminderHours,
  };
}

export async function createMeeting(_: FormState, fd: FormData): Promise<FormState> {
  await requireStaff();
  const m = readMeeting(fd);
  if ("error" in m) return { error: m.error };
  const v = readVolunteerRequest(fd, m.audience);
  if ("error" in v) return { error: v.error };
  const id = await tx(async () => {
    const { id } = await run(
      "INSERT INTO meetings (title, date, start_time, end_time, mandatory, rsvp, open_to_all, no_checkin, rides, notes, audience, reminder_hours, volunteer_reask_hours) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
      m.title,
      m.date,
      m.start,
      m.end,
      m.mandatory,
      m.rsvp,
      m.openToAll,
      m.noCheckin,
      m.rides,
      m.notes,
      m.audience,
      m.reminderHours,
      v.reaskHours,
    );
    await saveVolunteerSlots(id, v.slots);
    return id;
  });
  // One-off meetings take answers right away: answer for anyone on a planned absence, then send
  // "Will you come?" (and the volunteer request) now rather than on the next tick.
  await applyAbsencesToNewMeetings().catch((err) => console.error("[orbit] planned absences failed", err));
  await sendRsvpNotifications().catch((err) => console.error("[orbit] RSVP notifications failed", err));
  await sendVolunteerAsks().catch((err) => console.error("[orbit] volunteer requests failed", err));
  await sendOpenMeetingFyi().catch((err) => console.error("[orbit] open meeting FYI failed", err));
  revalidatePath("/", "layout");
  redirect(`/meetings/${id}`);
}

/**
 * A weekly meeting's title after its form was saved. In a season week, a title typed by hand stays, and an
 * emptied one gets the default name, which the week replaces with its own (nameWeekMeetings). The form says what the title was,
 * since the week can have renumbered the meeting while it was open.
 */
function weeklyTitle(current: Meeting, fd: FormData) {
  const typed = str(fd, "title");
  if (typed === str(fd, "title_was") || typed === current.title) return { title: current.title, base: current.base_title, own: !!current.own_title };
  if (typed) return { title: typed, base: null, own: true };
  return { title: DEFAULT_TITLE, base: null, own: false };
}

export async function updateMeeting(id: number, _: FormState, fd: FormData): Promise<FormState> {
  await requireStaff();
  const m = readMeeting(fd);
  if ("error" in m) return { error: m.error };
  const current = await getMeeting(id);
  if (!current) return { error: "Meeting not found." };
  // Volunteers are for one-off meetings only.
  const oneOff = current.schedule_id === null;
  const v = oneOff ? readVolunteerRequest(fd, m.audience) : null;
  if (v && "error" in v) return { error: v.error };
  // A weekly meeting can be for the subteams of its week.
  const audience = oneOff ? m.audience : forWeek(readAudience(fd, AUDIENCE_TEAMS, true), (await seasonWeekOn(m.date))?.teams ?? []);
  if (audience === undefined) {
    return { error: "There's no season week with main subteams on that day, so no subteam(s) of the week. Pick teams or people instead, or set the week's in the Calendar." };
  }
  // A meeting whose weekly slot was deleted still counts in its season week.
  const weekNames = !oneOff || current.base_title !== null;
  const named = weekNames ? weeklyTitle(current, fd) : { title: m.title, base: null, own: false };
  if (v) {
    await tx(async () => {
      await saveVolunteerSlots(id, v.slots);
      await run("UPDATE meetings SET volunteer_reask_hours = ? WHERE id = ?", v.reaskHours, id);
    });
  }
  await run(
    `UPDATE meetings SET title = ?, base_title = ?, own_title = ?, date = ?, start_time = ?, end_time = ?, mandatory = ?, rsvp = ?, open_to_all = ?, no_checkin = ?, rides = ?, notes = ?, audience = ?,
       -- A moved meeting checks again who has no ride.
       rides_alert_at = CASE WHEN date <> ? OR end_time <> ? THEN NULL ELSE rides_alert_at END,
       -- …reminds the leads there to check out their members…
       checkout_reminder_at = CASE WHEN date <> ? OR end_time <> ? THEN NULL ELSE checkout_reminder_at END,
       -- …and checks whether a mentor stays until it closes.
       closing_alert_at = CASE WHEN date <> ? OR start_time <> ? OR end_time <> ? THEN NULL ELSE closing_alert_at END,
       -- A new reminder time or a moved meeting gets its reminder again.
       reminder_sent_at = CASE WHEN reminder_hours IS DISTINCT FROM ?::int OR date <> ? OR start_time <> ? THEN NULL ELSE reminder_sent_at END,
       reminder_hours = ?
     WHERE id = ?`,
    named.title,
    named.base,
    named.own,
    m.date,
    m.start,
    m.end,
    m.mandatory,
    m.rsvp,
    m.openToAll,
    oneOff && m.noCheckin,
    m.rides,
    m.notes,
    audience,
    m.date,
    m.end,
    m.date,
    m.end,
    m.date,
    m.start,
    m.end,
    m.reminderHours,
    m.date,
    m.start,
    m.reminderHours,
    id,
  );
  if (m.date !== current.date) {
    await skipSlotDate(current);
    await run("DELETE FROM schedule_skips WHERE schedule_id = ?::int AND date = ?", current.schedule_id, m.date);
  }
  if (weekNames) await nameWeekMeetings();
  // Volunteer slots added to a meeting that hasn't asked yet go out now.
  if (v?.slots.length) await sendVolunteerAsks().catch((err) => console.error("[orbit] volunteer requests failed", err));
  // A meeting just made open sends its FYI now.
  if (m.openToAll) await sendOpenMeetingFyi().catch((err) => console.error("[orbit] open meeting FYI failed", err));
  revalidatePath("/", "layout");
  return { message: "Saved." };
}

export async function setCancelled(fd: FormData) {
  await requireStaff();
  await run("UPDATE meetings SET cancelled = ? WHERE id = ?", fd.get("cancelled") === "1", Number(fd.get("id")));
  await nameWeekMeetings();
  revalidatePath("/", "layout");
}

export async function deleteMeeting(fd: FormData) {
  await requireStaff();
  const m = await getMeeting(Number(fd.get("id")));
  if (m) {
    await tx(async () => {
      await skipSlotDate(m);
      await run("DELETE FROM meetings WHERE id = ?", m.id);
    });
    await nameWeekMeetings();
  }
  revalidatePath("/", "layout");
  redirect("/meetings");
}

/** Sets a captain's attendance override for one member, or clears it ("auto"). */
export async function setAttendance(fd: FormData) {
  const me = await requireStaff();
  const meetingId = Number(fd.get("meeting_id"));
  const userId = Number(fd.get("user_id"));
  const status = str(fd, "status");
  if (status === "auto") {
    await run("DELETE FROM attendance_overrides WHERE meeting_id = ? AND user_id = ?", meetingId, userId);
  } else if (["present", "late", "absent"].includes(status)) {
    await run(
      `INSERT INTO attendance_overrides (meeting_id, user_id, status, notice, note, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(meeting_id, user_id) DO UPDATE SET status = excluded.status, notice = excluded.notice, note = excluded.note,
         updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      meetingId,
      userId,
      status,
      status !== "present" && bool(fd, "notice"),
      optStr(fd, "note"),
      me.id,
      new Date().toISOString(),
    );
  }
  revalidatePath(`/meetings/${meetingId}`);
}

/**
 * A captain sets or clears a member's RSVP, at any time (also after the deadline or the meeting).
 * `answer` is "none", "yes", "no" or "late:<minutes>"; the member's own note is kept.
 */
export async function setMemberRsvp(fd: FormData) {
  const me = await requireStaff();
  const meetingId = Number(fd.get("meeting_id"));
  const userId = Number(fd.get("user_id"));
  const [response, minutes] = str(fd, "answer").split(":");
  if (!Number.isSafeInteger(meetingId) || !Number.isSafeInteger(userId)) return;
  // Mentors have no answer at weekly meetings: their planned visit counts (mentors.ts).
  if (await one("SELECT 1 FROM meetings m, users u WHERE m.id = ? AND u.id = ? AND m.schedule_id IS NOT NULL AND u.role = 'mentor'", meetingId, userId)) return;
  if (response === "none") {
    await run("DELETE FROM rsvps WHERE meeting_id = ? AND user_id = ?", meetingId, userId);
  } else {
    const lateBy = response === "late" ? Number(minutes) : null;
    if (!["yes", "late", "no"].includes(response) || (lateBy !== null && !LATE_BY_OPTIONS.includes(lateBy))) return;
    const current = await one<{ note: string | null }>("SELECT note FROM rsvps WHERE meeting_id = ? AND user_id = ?", meetingId, userId);
    await setRsvp(meetingId, userId, response as RsvpResponse, response === "yes" ? null : (current?.note ?? null), lateBy, me.id);
  }
  revalidatePath("/", "layout");
}

/** Whether a slot can be for the subteams of the week: they're of season weeks. */
const canBeForWeek = (slot: Pick<ScheduleRule, "applies" | "weekday">) => slot.applies === "in_season" || slot.weekday === null;

/** Adds a weekly slot, or a meeting that repeats every day between two dates ("daily"). */
export async function addScheduleRule(_: FormState, fd: FormData): Promise<FormState> {
  await requireStaff();
  const daily = str(fd, "applies") === "daily";
  const weekday = daily ? null : Number(fd.get("weekday"));
  const first = daily ? str(fd, "start_date") : null;
  const last = daily ? str(fd, "end_date") : null;
  const start = str(fd, "start_time");
  const end = str(fd, "end_time");
  const title = str(fd, "title") || DEFAULT_TITLE;
  const appliesValue = str(fd, "applies");
  const applies = appliesValue === "in_season" || appliesValue === "off_season" ? appliesValue : "all";
  if (weekday !== null && !(weekday >= 0 && weekday <= 6)) return { error: "Pick a day." };
  if (first !== null && last !== null) {
    if (!DATE_RE.test(first) || !DATE_RE.test(last) || last < first) return { error: "Pick a first day, and a last day that isn't before it." };
    if (last < today()) return { error: "These days are over. Pick a last day from today on." };
    if (last > addDays(first, MAX_DAILY_DAYS - 1)) return { error: `A daily meeting can run for up to ${MAX_DAILY_DAYS} days.` };
  }
  if (!TIME_RE.test(start) || !TIME_RE.test(end) || end <= start) return { error: "Enter a start time and a later end time." };
  const reminderHours = readReminder(fd);
  if (reminderHours === "invalid") return { error: REMINDER_ERROR };
  const audience = readAudience(fd, AUDIENCE_TEAMS, canBeForWeek({ applies, weekday }));
  const { id } = await run(
    "INSERT INTO schedule (weekday, start_date, end_date, start_time, end_time, title, applies, audience, reminder_hours, rides, open_to_all) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    weekday,
    first,
    last,
    start,
    end,
    title,
    applies,
    audience,
    reminderHours,
    bool(fd, "rides"),
    !bool(fd, "closed"),
  );
  await ensureScheduledMeetings();
  revalidatePath("/", "layout");
  if (parseAudience(audience)?.week) return { message: await weekSlotMessage("Added", id) };
  return { message: daily ? await dailyMessage(id) : await weeklyMessage(id, applies) };
}

/** What a new weekly slot created, and how far ahead. */
async function weeklyMessage(id: number, applies: ScheduleRule["applies"]) {
  const { n, last } = (await one<{ n: number; last: string | null }>("SELECT COUNT(*) AS n, MAX(date) AS last FROM meetings WHERE schedule_id = ?", id))!;
  const ahead = `Off-season ones are created ${(await getSettings()).schedule_days_ahead} days ahead.`;
  if (n === 0) return applies === "in_season" ? "Added, with no meetings yet: set the in-season dates in Settings → Seasons." : `Added, with no meetings yet. ${ahead}`;
  const created = `Added. ${n} meeting${n === 1 ? " was" : "s were"} created, up to ${fmtDate(last!)}.`;
  return applies === "in_season" ? created : `${created} ${ahead}`;
}

/** What a new daily slot created, and what to look out for. */
async function dailyMessage(id: number) {
  const { n, overlapping } = (await one<{ n: number; overlapping: number }>(
    `SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE EXISTS (
         SELECT 1 FROM meetings o WHERE o.id <> m.id AND o.date = m.date AND o.cancelled = 0 AND o.start_time < m.end_time AND o.end_time > m.start_time
       )) AS overlapping
       FROM meetings m WHERE m.schedule_id = ?`,
    id,
  ))!;
  const created = `${n} meeting${n === 1 ? " was" : "s were"} created`;
  const overlap = overlapping ? ` On ${overlapping === 1 ? "one of the days" : `${overlapping} of the days`} there's another meeting at the same time.` : "";
  return `Added. ${created}, one a day.${overlap}`;
}

/** The meetings of a slot for the subteams of the week, and the season weeks without one, with the reason. */
async function weekSlotMessage(done: string, id: number) {
  const slot = (await one<ScheduleRule>("SELECT * FROM schedule WHERE id = ?", id))!;
  const { meetings, covered, without } = await weekSlotCoverage(slot);
  // Isolated, so Hebrew names keep their order in the sentence.
  const names = (weeks: string[]) => weeks.map((w) => `\u2068${w}\u2069`).join(", ");
  const day = slot.weekday === null ? "day in these dates" : WEEKDAY_NAMES[slot.weekday];
  return [
    meetings > 0
      ? `${done}: ${meetings} meeting${meetings === 1 ? "" : "s"}, in ${covered.length === 1 ? names(covered) : `${covered.length} season weeks`}.`
      : `${done}, with no meetings yet. They're created once there's a season week for them in the Calendar.`,
    without.teams.length && `None in ${names(without.teams)}: no main subteam picked yet.`,
    without.day.length && `None in ${names(without.day)}: no ${day} in it.`,
    without.season.length && `None in ${names(without.season)}: not in-season by the dates in Settings → Seasons.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** Changes who a weekly slot is for and whether it's closed, including its meetings from today on. */
export async function setScheduleAudience(id: number, _: FormState, fd: FormData): Promise<FormState> {
  await requireStaff();
  const slot = await one<ScheduleRule>("SELECT * FROM schedule WHERE id = ? AND active = 1", id);
  if (!slot) return { error: "This slot was removed." };
  const audience = readAudience(fd, AUDIENCE_TEAMS, canBeForWeek(slot));
  const open = !bool(fd, "closed");
  // To or from the subteams of the week, meetings can come and go as well.
  const weeks = [slot.audience, audience].some((a) => parseAudience(a)?.week);
  await tx(async () => {
    await run("UPDATE schedule SET audience = ?, open_to_all = ? WHERE id = ?", audience, open, id);
    // Like the ones an open slot creates, they don't send an FYI.
    await run("UPDATE meetings SET open_to_all = ? WHERE schedule_id = ? AND date >= ?", open, id, today());
    if (open) await run("UPDATE meetings SET fyi_sent_at = ? WHERE schedule_id = ? AND date >= ? AND fyi_sent_at IS NULL", new Date().toISOString(), id, today());
    if (weeks) await syncWeekSubteams({ ...slot, audience });
    else await run("UPDATE meetings SET audience = ? WHERE schedule_id = ? AND date >= ?", audience, id, today());
  });
  await nameWeekMeetings();
  revalidatePath("/", "layout");
  return { message: parseAudience(audience)?.week ? await weekSlotMessage("Saved", id) : "Saved." };
}

/** Turns rides home on or off for a weekly slot, including its meetings from today on. */
export async function setScheduleRides(fd: FormData) {
  await requireStaff();
  const id = Number(fd.get("id"));
  const on = fd.get("rides") === "1";
  await tx(async () => {
    await run("UPDATE schedule SET rides = ? WHERE id = ?", on, id);
    await run("UPDATE meetings SET rides = ? WHERE schedule_id = ? AND date >= ?", on, id, today());
  });
  revalidatePath("/", "layout");
}

/**
 * Removes a slot and its future meetings that nobody has answered yet. Past meetings stay, and so does the slot
 * itself, turned off: without it they'd turn into one-off meetings, where mentors are expected to answer.
 * Answers given for people by a planned absence or a standing late don't count as answers here.
 */
export async function deleteScheduleRule(fd: FormData) {
  await requireStaff();
  const id = Number(fd.get("id"));
  await tx(async () => {
    await run(
      `DELETE FROM rsvps WHERE (absence_id IS NOT NULL OR standing_late_id IS NOT NULL)
         AND meeting_id IN (SELECT id FROM meetings WHERE schedule_id = ? AND date > ?)`,
      id,
      today(),
    );
    await run(
      `DELETE FROM meetings WHERE schedule_id = ? AND date > ? AND NOT EXISTS (SELECT 1 FROM rsvps r WHERE r.meeting_id = meetings.id)`,
      id,
      today(),
    );
    await run("UPDATE schedule SET active = 0 WHERE id = ?", id);
    await run("DELETE FROM schedule WHERE id = ? AND NOT EXISTS (SELECT 1 FROM meetings WHERE schedule_id = schedule.id)", id);
  });
  await nameWeekMeetings();
  revalidatePath("/", "layout");
}
