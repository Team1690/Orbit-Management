import { audienceMember, inAudience, parseAudience } from "./audience";
import { all, run } from "./db";
import { firstName, fmtTime, relativeDay } from "./format";
import { canSee } from "./meeting-access";
import { getMeeting, isWeekly, meetingWindow, type Meeting } from "./meetings";
import { meetingMentors } from "./mentors";
import { listMembers, type Member } from "./members";
import { photoUrl } from "./photos";
import { pushToCaptains, pushToUsers, type PushPayload } from "./push";
import { savedByDriver, savedSeats } from "./ride-signups";
import { getSettings, tz } from "./settings";
import { addDays, localParts, zonedToUtc } from "./timeutil";
import { volunteeredMeetingIds } from "./volunteers";

// Rides home. A meeting with rides on (meetings.rides, or copied from its weekly slot) asks every student
// how they're getting home, one row per person in `rides`:
//   driver     seats, areas ("|"-joined), leave_time ("HH:MM", or NULL = when the workshop closes). left_at: when
//              they tapped "Leaving now". The car is off the list from then on, or once the leaving time they
//              picked is more than 15 minutes ago (carLeft); its rows stay, so nobody in it counts as without a ride.
//   passenger  driver_id: riding with that driver
//   waiting    area: the waiting list for that area. A driver who signs up for it (or frees a seat) messages
//              everyone waiting there once (ride_offers), and they can join with one tap or say no thanks.
//              People the driver invited come first (ride-signups.ts).
//   bus_1, bus_70  a bus route: no seat limit and no leaving time
// Everyone expected picks one of these, mentors included: at one-off meetings like students, at weekly ones when
// they planned a visit during it. Every minute:
//   sendRideSignupReminders  people who are coming but haven't signed up, every `rides_remind_every_hours`
//   sendRideReminders        passengers and their driver 30 minutes before the car leaves; bus riders still
//                            checked in at each bus's reminder time (Settings)
//   sendRideInvites          drivers' invites: who gets a seat, and the hourly question (ride-signups.ts)
//   ringCalls                a driver's "Leaving now" call to their passengers (ride-calls.ts)
//   sendRideAlerts           `rides_alert_hours` before the meeting ends, captains and subteam leads get who has no ride yet

export const RIDE_AREAS = ["Binyamina - East", "Binyamina - West", "Givat Ada", "Alona", "Pardes Hana", "Zichron Ya'akov", "Or Akiva"];

export const BUS_ROUTES = { bus_1: "Bus route 1", bus_70: "Bus route 70" } as const;
export type BusKind = keyof typeof BUS_ROUTES;
export type RideKind = "driver" | "passenger" | "waiting" | BusKind;

export type Ride = {
  meeting_id: number;
  user_id: number;
  kind: RideKind;
  seats: number | null;
  areas: string | null;
  leave_time: string | null;
  /** For drivers: when they tapped "Leaving now" (ride-calls.ts). */
  left_at: string | null;
  driver_id: number | null;
  area: string | null;
  /** For drivers: the teams they invited, "|"-joined (ride-signups.ts). */
  invite_teams: string | null;
  reminded_at: string | null;
  created_at: string;
  name: string;
  role: string;
  subteam: string | null;
};

const HOUR = 3_600_000;
const REMIND_BEFORE = 30 * 60_000;
/** A car whose leaving time passed longer ago than this is off the list. */
const OFF_LIST_AFTER = 15 * 60_000;

export const rideAreas = (r: Pick<Ride, "areas">) => (r.areas ? r.areas.split("|") : []);

/** "at 19:30" or "when the workshop closes". */
export const leavingLabel = (leaveTime: string | null) => (leaveTime ? `at ${leaveTime}` : "when the workshop closes");

/** One line about someone's sign-up, for their home screen. */
export function rideSummary(m: Meeting, mine: Ride | undefined, cars: Car[]) {
  if (!mine) return null;
  const car = cars.find((c) => c.driver.user_id === (mine.kind === "driver" ? mine.user_id : mine.driver_id));
  if (car && carLeft(m, car.driver)) {
    const { left_at, leave_time, name } = car.driver;
    if (mine.kind === "driver") return left_at ? `You left at ${fmtTime(left_at)}` : `You were leaving at ${leave_time}, so your car is off the list`;
    return left_at ? `With ${name}, who left at ${fmtTime(left_at)}` : `With ${name}, who was leaving at ${leave_time}`;
  }
  switch (mine.kind) {
    case "driver":
      return `Driving, leaving ${leavingLabel(mine.leave_time)} · ${car?.passengers.length ?? 0} of ${mine.seats} seats taken`;
    case "passenger":
      return car ? `With ${car.driver.name}, leaving ${leavingLabel(car.driver.leave_time)}` : "In a car";
    case "waiting":
      return `On the waiting list for ${mine.area}`;
    default:
      return BUS_ROUTES[mine.kind];
  }
}

/** When a driver leaves: their time, or the meeting's end ("when the workshop closes"). */
export function leaveAt(m: Pick<Meeting, "date" | "start_time" | "end_time">, leaveTime: string | null) {
  return leaveTime ? zonedToUtc(m.date, leaveTime, tz()) : meetingWindow(m).end;
}

/** Whether a driver's car is off the list: they tapped "Leaving now", or the time they picked is more than 15 minutes ago. */
export function carLeft(m: Meeting, driver: Pick<Ride, "leave_time" | "left_at">, now = new Date()) {
  return !!driver.left_at || (!!driver.leave_time && now.getTime() > leaveAt(m, driver.leave_time).getTime() + OFF_LIST_AFTER);
}

export function ridesFor(meetingId: number) {
  return all<Ride>(
    `SELECT r.*, u.name, u.role, u.subteam FROM rides r JOIN users u ON u.id = r.user_id
      WHERE r.meeting_id = ? AND u.active = 1 ORDER BY lower(u.name)`,
    meetingId,
  );
}

/** Meetings with rides from today on (two weeks ahead), not cancelled. */
export function rideMeetings(now = new Date()) {
  const t = localParts(now, tz()).date;
  return all<Meeting>("SELECT * FROM meetings WHERE rides = 1 AND cancelled = 0 AND date >= ? AND date <= ? ORDER BY date, start_time", t, addDays(t, 13));
}

/** saved: seats kept for people the driver invited who haven't answered yet; free: open to anyone. */
export type Car = { driver: Ride; passengers: Ride[]; saved: number; free: number };

/** The rides of one meeting, grouped for the board. `savedSeats`: by driver id (savedByDriver), where free seats matter. */
export function boardFrom(rides: Ride[], savedSeats?: Map<number, number>) {
  const cars: Car[] = rides
    .filter((r) => r.kind === "driver")
    .map((driver) => {
      const passengers = rides.filter((r) => r.kind === "passenger" && r.driver_id === driver.user_id);
      const saved = savedSeats?.get(driver.user_id) ?? 0;
      return { driver, passengers, saved, free: Math.max(0, (driver.seats ?? 0) - passengers.length - saved) };
    })
    .sort((a, b) => (a.driver.leave_time ?? "99:99").localeCompare(b.driver.leave_time ?? "99:99") || a.driver.name.localeCompare(b.driver.name));
  const waiting = RIDE_AREAS.map((area) => ({ area, people: rides.filter((r) => r.kind === "waiting" && r.area === area) })).filter((w) => w.people.length);
  return {
    cars,
    buses: { bus_1: rides.filter((r) => r.kind === "bus_1"), bus_70: rides.filter((r) => r.kind === "bus_70") } as Record<BusKind, Ride[]>,
    waiting,
  };
}

/** Whether this person can sign up for this meeting's rides: mentors and captains for any; members when it's open, or they're invited or volunteered. */
export async function canRide(user: { id: number; role: string }, m: Meeting, member?: Member) {
  if (user.role === "info") return false;
  if (user.role !== "member") return true;
  if (m.open_to_all) return true;
  if (member && inAudience(parseAudience(m.audience), member)) return true;
  return !!(await all("SELECT 1 FROM volunteers WHERE meeting_id = ? AND user_id = ?", m.id, user.id)).length;
}

/**
 * People who should say how they're getting home: invited (a mentor through any of their subteams) or
 * volunteering, and not "can't come". At a weekly meeting, the mentors who planned a visit during it, unless
 * it's closed to them.
 */
export async function expectedRiders(m: Meeting) {
  const audience = parseAudience(m.audience);
  const ids = async (sql: string) => new Set((await all<{ user_id: number }>(sql, m.id)).map((r) => r.user_id));
  const volunteers = await ids("SELECT user_id FROM volunteers WHERE meeting_id = ?");
  const notComing = await ids("SELECT user_id FROM rsvps WHERE meeting_id = ? AND response = 'no'");
  const visiting = isWeekly(m) ? new Set((await meetingMentors([m])).get(m.id)!.coming.map((v) => v.mentorId)) : null;
  return (await listMembers()).filter((s) => {
    if (visiting && s.role === "mentor") return visiting.has(s.id) && (!!m.open_to_all || inAudience(audience, audienceMember(s)));
    return (volunteers.has(s.id) || inAudience(audience, audienceMember(s))) && !notComing.has(s.id);
  });
}

/** People checked in at some point on this date, and whether they're still in. */
async function cameOn(date: string) {
  const zone = tz();
  const rows = await all<{ user_id: number; here: boolean }>(
    "SELECT user_id, bool_or(check_out IS NULL) AS here FROM visits WHERE check_in >= ? AND check_in < ? GROUP BY user_id",
    zonedToUtc(date, "00:00", zone).toISOString(),
    zonedToUtc(addDays(date, 1), "00:00", zone).toISOString(),
  );
  return new Map(rows.map((r) => [r.user_id, r.here]));
}

/**
 * Expected people with no ride sign-up yet. Once a meeting with check-in has started, only those who
 * actually came: the rest aren't there to need a ride. Mentors who already checked out have gone home.
 */
export async function unsignedRiders(m: Meeting, now = new Date()) {
  const signed = new Set((await all<{ user_id: number }>("SELECT user_id FROM rides WHERE meeting_id = ?", m.id)).map((r) => r.user_id));
  let list = (await expectedRiders(m)).filter((s) => !signed.has(s.id));
  if (!m.no_checkin && meetingWindow(m).start <= now) {
    const came = await cameOn(m.date);
    list = list.filter((s) => (s.role === "mentor" ? came.get(s.id) : came.has(s.id)));
  }
  return list;
}

/** "today", "tomorrow" or "on Thu 18 Dec", for messages. */
export function dayOf(m: Meeting) {
  const d = relativeDay(m.date);
  return d === "Today" || d === "Tomorrow" ? d.toLowerCase() : `on ${d}`;
}
export const ridesUrl = (meetingId: number) => `/rides?m=${meetingId}`;

/** Messages everyone on the waiting list for this driver's areas about the free seats, once per driver. */
export async function offerSeats(meetingId: number, driverId: number) {
  const m = await getMeeting(meetingId);
  if (!m || !m.rides || m.cancelled) return;
  const rides = await ridesFor(meetingId);
  const car = boardFrom(rides, await savedByDriver(meetingId)).cars.find((c) => c.driver.user_id === driverId);
  if (!car || car.free === 0 || carLeft(m, car.driver)) return;
  const areas = rideAreas(car.driver);
  const told = new Set(
    (await all<{ passenger_id: number }>("SELECT passenger_id FROM ride_offers WHERE meeting_id = ? AND driver_id = ?", meetingId, driverId)).map((r) => r.passenger_id),
  );
  for (const w of rides.filter((r) => r.kind === "waiting" && r.area && areas.includes(r.area) && !told.has(r.user_id))) {
    await run("INSERT INTO ride_offers (meeting_id, passenger_id, driver_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", meetingId, w.user_id, driverId);
    await pushToUsers([w.user_id], {
      title: `${car.driver.name} can drive you home`,
      body: `${m.title} ${dayOf(m)}: to ${w.area}, leaving ${leavingLabel(car.driver.leave_time)}. Want to go with them? Open Rides to join.`,
      url: ridesUrl(meetingId),
      tag: `ride-offer-${meetingId}`,
      icon: await photoUrl(driverId),
    }).catch((err) => console.error("[orbit] ride offer push failed", err));
  }
}

/** Tells people about a change to their ride (a driver who stopped, a passenger who left…). */
export async function notifyRide(userIds: number[], m: Meeting, title: string, body: string, extra: Pick<PushPayload, "icon" | "tag"> = {}) {
  await pushToUsers(userIds, { title, body: `${m.title} ${dayOf(m)}. ${body}`, url: ridesUrl(m.id), tag: `ride-${m.id}`, ...extra }).catch((err) =>
    console.error("[orbit] ride push failed", err),
  );
}

/** No sign-up reminders between these local hours (22:00–07:00), like the RSVP reminders; one due at night waits for the morning. */
const QUIET_START = 22;
const QUIET_END = 7;

/**
 * Students who answered Coming or Late to a rides meeting and haven't signed up (a car, a bus or a waiting
 * list): a reminder `rides_remind_every_hours` after they answered, or when the meeting starts if that's
 * sooner, then every that many hours until they sign up or the meeting ends. Each student has their own
 * clock (rsvps.ride_reminded_at holds their last reminder). Once a meeting with check-in has started, only
 * those who came (unsignedRiders). Mentors get the same: at one-off meetings from their answer, at weekly
 * ones for their planned visit, counted from when the meeting's answers open (mentor_ride_reminders).
 */
export async function sendRideSignupReminders(now = new Date()) {
  const { rides_remind_every_hours: every, rsvp_open_hours } = await getSettings();
  if (every <= 0) return;
  const hour = Number(localParts(now, tz()).time.slice(0, 2));
  if (hour < QUIET_END || hour >= QUIET_START) return;
  for (const m of await rideMeetings(now)) {
    const { start, end } = meetingWindow(m);
    if (end <= now) continue;
    const answered = await all<{ user_id: number; responded_at: string; ride_reminded_at: string | null }>(
      `SELECT r.user_id, r.responded_at, r.ride_reminded_at FROM rsvps r
        WHERE r.meeting_id = ? AND r.response IN ('yes', 'late')
          AND NOT EXISTS (SELECT 1 FROM rides x WHERE x.meeting_id = r.meeting_id AND x.user_id = r.user_id)`,
      m.id,
    );
    const due = answered.filter((r) => {
      const at = r.ride_reminded_at
        ? Date.parse(r.ride_reminded_at) + every * HOUR
        : Math.min(Date.parse(r.responded_at) + every * HOUR, start.getTime());
      return now.getTime() >= at;
    });
    const askMentors = isWeekly(m) && now.getTime() >= start.getTime() - rsvp_open_hours * HOUR;
    if (due.length === 0 && !askMentors) continue;
    // People a driver invited have their own hourly question.
    const invited = new Set((await savedSeats(m.id)).map((s) => s.user_id));
    const unsigned = (await unsignedRiders(m, now)).filter((s) => !invited.has(s.id));
    const roleOf = new Map(unsigned.map((s) => [s.id, s.role]));
    const to = askMentors
      ? await mentorsToRemind(
          m,
          unsigned.filter((s) => s.role === "mentor").map((s) => s.id),
          every,
          now,
        )
      : [];
    for (const r of due) {
      if (!roleOf.has(r.user_id) || (isWeekly(m) && roleOf.get(r.user_id) === "mentor")) continue;
      const claimed = await run(
        "UPDATE rsvps SET ride_reminded_at = ? WHERE meeting_id = ? AND user_id = ? AND ride_reminded_at IS NOT DISTINCT FROM ?::text",
        now.toISOString(),
        m.id,
        r.user_id,
        r.ride_reminded_at,
      );
      if (claimed.changes > 0) to.push(r.user_id);
    }
    if (to.length === 0) continue;
    await notifyRide(to, m, "How are you getting home?", "You haven't signed up for a ride home yet: pick a car, a bus or the waiting list for your area.");
    console.info(`[orbit] ride sign-up reminder for meeting ${m.id}: ${to.length} ${to.length === 1 ? "person" : "people"}`);
  }
}

/** Which of these mentors (visiting a weekly meeting, not signed up) are due a reminder now; claims each one. */
async function mentorsToRemind(m: Meeting, mentorIds: number[], every: number, now: Date) {
  const rows = new Map(
    (await all<{ user_id: number; since: string; reminded_at: string | null }>("SELECT user_id, since, reminded_at FROM mentor_ride_reminders WHERE meeting_id = ?", m.id)).map(
      (r) => [r.user_id, r],
    ),
  );
  const { start } = meetingWindow(m);
  const to: number[] = [];
  for (const id of mentorIds) {
    const row = rows.get(id);
    if (!row) {
      await run("INSERT INTO mentor_ride_reminders (meeting_id, user_id, since) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", m.id, id, now.toISOString());
      continue;
    }
    const at = row.reminded_at ? Date.parse(row.reminded_at) + every * HOUR : Math.min(Date.parse(row.since) + every * HOUR, start.getTime());
    if (now.getTime() < at) continue;
    const claimed = await run(
      "UPDATE mentor_ride_reminders SET reminded_at = ? WHERE meeting_id = ? AND user_id = ? AND reminded_at IS NOT DISTINCT FROM ?::text",
      now.toISOString(),
      m.id,
      id,
      row.reminded_at,
    );
    if (claimed.changes > 0) to.push(id);
  }
  return to;
}

/** `rides_alert_hours` before each rides meeting ends: captains and subteam leads get who has no ride home yet. */
export async function sendRideAlerts(now = new Date()) {
  const { rides_alert_hours: hours, timezone } = await getSettings();
  if (hours <= 0) return;
  const t = localParts(now, timezone).date;
  const meetings = await all<Meeting>(
    "SELECT * FROM meetings WHERE rides = 1 AND cancelled = 0 AND rides_alert_at IS NULL AND date >= ? AND date <= ?",
    addDays(t, -1),
    addDays(t, 1),
  );
  for (const m of meetings) {
    const end = meetingWindow(m).end.getTime();
    if (now.getTime() < end - hours * HOUR || now.getTime() >= end) continue;
    const claimed = await run("UPDATE meetings SET rides_alert_at = ? WHERE id = ? AND rides_alert_at IS NULL", now.toISOString(), m.id);
    if (claimed.changes === 0) continue;
    const unsigned = await unsignedRiders(m, now);
    const waiting = (await ridesFor(m.id)).filter((r) => r.kind === "waiting");
    if (unsigned.length || waiting.length) await alertNoRide(m, unsigned, waiting, now);
  }
}

type NoRide = { id: number; name: string; role: string; subteam: string | null; area?: string | null };

async function alertNoRide(m: Meeting, unsigned: NoRide[], waiting: Ride[], now: Date) {
  const people: NoRide[] = [...unsigned, ...waiting.map((w) => ({ id: w.user_id, name: w.name, role: w.role, subteam: w.subteam, area: w.area }))];
  /** Students first, then mentors under their own heading. */
  const message = (list: NoRide[]) => {
    const part = (group: NoRide[]) => {
      const sorted = [...group].sort((a, b) => a.name.localeCompare(b.name));
      const none = sorted.filter((p) => p.area === undefined).map((p) => p.name);
      const wait = sorted.filter((p) => p.area !== undefined).map((p) => `${p.name} (${p.area})`);
      return [none.length ? `Not signed up: ${none.join(", ")}.` : "", wait.length ? `Waiting for a driver: ${wait.join(", ")}.` : ""].filter(Boolean).join(" ");
    };
    const mentors = list.filter((p) => p.role === "mentor");
    return [part(list.filter((p) => p.role !== "mentor")), mentors.length ? `Mentors: ${part(mentors)}` : ""].filter(Boolean).join(" ");
  };
  const title = (n: number) => `${n} without a ride home from ${m.title}`;
  await run("INSERT INTO alerts (kind, title, body, created_at) VALUES (?, ?, ?, ?)", "rides_missing", title(people.length), message(people), now.toISOString());
  await pushToCaptains({ title: title(people.length), body: message(people), url: ridesUrl(m.id), tag: `rides-missing-${m.id}` }).catch((err) =>
    console.error("[orbit] rides alert push failed", err),
  );
  const bySubteam = new Map<string, NoRide[]>();
  for (const p of people) if (p.subteam && p.role !== "mentor") bySubteam.set(p.subteam, [...(bySubteam.get(p.subteam) ?? []), p]);
  // A closed meeting stays with the captains when the subteam's lead isn't invited themself.
  const allLeads = (await listMembers()).filter((p) => p.role === "member" && p.subteam_lead);
  for (const [subteam, list] of bySubteam) {
    const leads: number[] = [];
    for (const p of allLeads) if (p.subteam === subteam && canSee(m, p, await volunteeredMeetingIds(p.id))) leads.push(p.id);
    if (leads.length === 0) continue;
    await pushToUsers(leads, { title: `${subteam}: ${title(list.length)}`, body: message(list), url: ridesUrl(m.id), tag: `rides-missing-${m.id}-${subteam}` }).catch((err) =>
      console.error("[orbit] rides alert push to subteam leads failed", err),
    );
  }
  console.info(`[orbit] rides alert for meeting ${m.id}: ${unsigned.length} not signed up, ${waiting.length} waiting`);
}

/**
 * Today's ride reminders: passengers and their driver 30 minutes before the car leaves (the driver gets who's
 * coming), and bus riders who haven't checked out yet at their bus's reminder time. Each person once.
 */
export async function sendRideReminders(now = new Date()) {
  const { bus_1_reminder, bus_70_reminder, timezone } = await getSettings();
  const t = localParts(now, timezone).date;
  const meetings = await all<Meeting>("SELECT * FROM meetings WHERE rides = 1 AND cancelled = 0 AND date = ?", t);
  if (meetings.length === 0) return;

  // Who's left already: checked out today and not checked in again.
  const visits = await all<{ user_id: number; check_out: string | null }>(
    "SELECT user_id, check_out FROM visits WHERE check_in >= ? AND check_in < ?",
    zonedToUtc(t, "00:00", timezone).toISOString(),
    zonedToUtc(addDays(t, 1), "00:00", timezone).toISOString(),
  );
  const stillIn = new Set(visits.filter((v) => !v.check_out).map((v) => v.user_id));
  const left = (id: number) => !stillIn.has(id) && visits.some((v) => v.user_id === id);
  const claim = async (r: Ride) =>
    (await run("UPDATE rides SET reminded_at = ? WHERE meeting_id = ? AND user_id = ? AND reminded_at IS NULL", now.toISOString(), r.meeting_id, r.user_id)).changes > 0;

  for (const m of meetings) {
    const rides = await ridesFor(m.id);
    for (const { driver, passengers } of boardFrom(rides).cars) {
      if (passengers.length === 0 || driver.left_at) continue;
      const at = leaveAt(m, driver.leave_time).getTime();
      if (now.getTime() < at - REMIND_BEFORE || now.getTime() >= at) continue;
      const when = leavingLabel(driver.leave_time);
      if (!driver.reminded_at && (await claim(driver))) {
        await notifyRide(
          [driver.user_id],
          m,
          `Leaving ${when}: ${passengers.length} riding with you`,
          `You're taking ${passengers.map((p) => p.name).join(", ")}.`,
        );
      }
      for (const p of passengers) {
        if (p.reminded_at || left(p.user_id) || !(await claim(p))) continue;
        const others = passengers.filter((o) => o.user_id !== p.user_id).map((o) => firstName(o.name));
        await notifyRide(
          [p.user_id],
          m,
          `Leaving ${when} with ${firstName(driver.name)}`,
          `${driver.name} is driving you home${others.length ? `, with ${others.join(", ")}` : ""}. Check out on your way.`,
          { icon: await photoUrl(driver.user_id) },
        );
      }
    }
    for (const r of rides.filter((x): x is Ride & { kind: BusKind } => x.kind === "bus_1" || x.kind === "bus_70")) {
      if (r.reminded_at || left(r.user_id)) continue;
      const at = zonedToUtc(m.date, r.kind === "bus_1" ? bus_1_reminder : bus_70_reminder, timezone).getTime();
      if (now.getTime() < at || now.getTime() >= at + HOUR) continue;
      if (await claim(r)) await notifyRide([r.user_id], m, `${BUS_ROUTES[r.kind]}: time to go`, "Check out on your way to the bus stop.");
    }
  }
}
