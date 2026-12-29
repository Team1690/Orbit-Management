import type { SessionUser } from "./auth";
import { all, nowIso, one, run, tx } from "./db";
import { firstName } from "./format";
import type { FormState } from "./forms";
import { getMeeting, type Meeting } from "./meetings";
import { listMembers } from "./members";
import { photoUrl } from "./photos";
import { pushToUsers } from "./push";
import { carLeft, dayOf, expectedRiders, leaveAt, leavingLabel, notifyRide, offerSeats, rideAreas, ridesFor, ridesUrl, type RideKind } from "./rides";
import { getSettings } from "./settings";
import { localParts } from "./timeutil";

// Changing how someone gets home (used by actions/rides.ts and /api/ride-answer), and drivers' invites.
//
// A driver can invite people by name or by team. Each one has a row in ride_invites, and settleInvites gives
// them the car's free seats, people picked by name first:
//   on the waiting list for an area the driver goes to   they get the seat right away
//   not signed up yet                                    asked_at is set: a seat is saved for them until they
//                                                        answer, and they're asked again every hour
//   has another ride, can't come, or no seat left        stays in line, in case that changes
// More people than seats: the next in line is asked when someone says no. Once the car has left (carLeft) nobody
// gets a seat or is asked anymore. It runs whenever a car or an
// invited person's ride changes, and every minute (changed RSVPs).

const HOUR = 3_600_000;
/** Asked again this often until they answer, except between these local hours (one due at night waits for the morning). */
const ASK_EVERY = HOUR;
const QUIET_START = 22;
const QUIET_END = 7;

export type RideFields = {
  kind: RideKind;
  seats?: number;
  areas?: string;
  leave_time?: string | null;
  driver_id?: number;
  area?: string;
  /** For drivers: the teams they invited, "|"-joined. */
  invite_teams?: string | null;
};
export type CurrentRide = { kind: RideKind; driver_id: number | null; leave_time: string | null } | undefined;

export function currentRide(meetingId: number, userId: number) {
  return one<NonNullable<CurrentRide>>("SELECT kind, driver_id, leave_time FROM rides WHERE meeting_id = ? AND user_id = ?", meetingId, userId);
}

export async function passengersOf(meetingId: number, driverId: number) {
  return (await all<{ user_id: number }>("SELECT user_id FROM rides WHERE meeting_id = ? AND kind = 'passenger' AND driver_id = ?", meetingId, driverId)).map(
    (r) => r.user_id,
  );
}

export async function writeRide(meetingId: number, userId: number, f: RideFields) {
  await run(
    `INSERT INTO rides (meeting_id, user_id, kind, seats, areas, leave_time, driver_id, area, invite_teams) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (meeting_id, user_id) DO UPDATE SET kind = EXCLUDED.kind, seats = EXCLUDED.seats, areas = EXCLUDED.areas,
       leave_time = EXCLUDED.leave_time, driver_id = EXCLUDED.driver_id, area = EXCLUDED.area, invite_teams = EXCLUDED.invite_teams,
       reminded_at = CASE WHEN rides.kind = EXCLUDED.kind AND rides.driver_id IS NOT DISTINCT FROM EXCLUDED.driver_id
         AND rides.leave_time IS NOT DISTINCT FROM EXCLUDED.leave_time THEN rides.reminded_at END,
       -- A driver who left and saves their car again puts it back on the list.
       left_at = NULL`,
    meetingId,
    userId,
    f.kind,
    f.seats ?? null,
    f.areas ?? null,
    f.leave_time ?? null,
    f.driver_id ?? null,
    f.area ?? null,
    f.invite_teams ?? null,
  );
}

/**
 * What a change means for other people: passengers and invited people of a driver who stopped, a driver whose
 * passenger left, drivers who invited this person, the waiting list.
 */
export async function afterRideChange(m: Meeting, me: Pick<SessionUser, "id" | "name">, before: CurrentRide, now: RideFields | null) {
  /** Cars whose seats may have changed hands. */
  const cars = new Set<number>();
  if (before?.kind === "driver" && now?.kind !== "driver") {
    const left = await passengersOf(m.id, me.id);
    const asked = (await savedSeats(m.id)).filter((s) => s.driver_id === me.id).map((s) => s.user_id);
    await run("DELETE FROM rides WHERE meeting_id = ? AND kind = 'passenger' AND driver_id = ?", m.id, me.id);
    await run("DELETE FROM ride_invites WHERE meeting_id = ? AND driver_id = ?", m.id, me.id);
    if (left.length) await notifyRide(left, m, `${me.name} isn't driving anymore`, "Pick another way home in Rides.");
    if (asked.length) await notifyRide(asked, m, `${me.name} isn't driving anymore`, "Their invitation is off. Pick another way home in Rides.");
  }
  // A driver who had tapped "Leaving now" put the car back: the call is off, and whoever got it hears.
  const called =
    before?.kind === "driver" && now?.kind === "driver"
      ? (await all<{ id: number }>("DELETE FROM ride_calls WHERE meeting_id = ? AND driver_id = ? RETURNING passenger_id AS id", m.id, me.id)).map((c) => c.id)
      : [];
  if (called.length && now) {
    const leaving = `They now leave ${leavingLabel(now.leave_time ?? null)}. If you were checked out, check in again.`;
    await notifyRide(called, m, `${firstName(me.name)} isn't leaving yet`, leaving);
  }
  if (before?.kind === "driver" && now?.kind === "driver" && before.leave_time !== (now.leave_time ?? null)) {
    const passengers = (await passengersOf(m.id, me.id)).filter((id) => !called.includes(id));
    if (passengers.length) {
      await run("UPDATE rides SET reminded_at = NULL WHERE meeting_id = ? AND driver_id = ?", m.id, me.id);
      await notifyRide(passengers, m, `${firstName(me.name)} now leaves ${leavingLabel(now.leave_time ?? null)}`, `You're still riding with ${me.name}.`);
    }
  }
  if (before?.kind === "passenger" && before.driver_id && !(now?.kind === "passenger" && now.driver_id === before.driver_id)) {
    // Leaving the car also answers the driver's invite, so they aren't put right back in.
    await run(
      "UPDATE ride_invites SET declined_at = ? WHERE meeting_id = ? AND driver_id = ? AND user_id = ? AND declined_at IS NULL",
      nowIso(),
      m.id,
      before.driver_id,
      me.id,
    );
    await notifyRide([before.driver_id], m, `${me.name} isn't riding with you anymore`, "Their seat is free again.");
    cars.add(before.driver_id);
  }
  if (now?.kind === "driver") cars.add(me.id);
  // Anyone who invited them: another way home is an answer, and the right waiting list gets them the seat.
  const inviters = await all<{ driver_id: number }>("SELECT driver_id FROM ride_invites WHERE meeting_id = ? AND user_id = ? AND declined_at IS NULL", m.id, me.id);
  for (const { driver_id } of inviters) cars.add(driver_id);
  for (const id of cars) await fillSeats(m, id);
}

/** Riding with a driver who has a free seat, or saved one for them. */
export async function joinCar(user: Pick<SessionUser, "id" | "name">, m: Meeting, driverId: number): Promise<FormState> {
  if (driverId === user.id) return { error: "That's your own car." };
  const before = await currentRide(m.id, user.id);
  if (before?.kind === "passenger" && before.driver_id === driverId) return { message: "You're already in this car." };
  const result = await tx(async () => {
    // Locks the driver's row so two people can't take the last seat at once.
    const d = await one<{ seats: number; leave_time: string | null; left_at: string | null }>(
      "SELECT seats, leave_time, left_at FROM rides WHERE meeting_id = ? AND user_id = ? AND kind = 'driver' FOR UPDATE",
      m.id,
      driverId,
    );
    if (!d) return "gone";
    if (carLeft(m, d)) return "left";
    const taken = (await passengersOf(m.id, driverId)).filter((id) => id !== user.id).length;
    if (taken >= d.seats) return "full";
    const saved = (await savedSeats(m.id)).filter((s) => s.driver_id === driverId && s.user_id !== user.id).length;
    if (taken + saved >= d.seats) return "saved";
    await writeRide(m.id, user.id, { kind: "passenger", driver_id: driverId });
    return "ok";
  });
  if (result === "gone") return { error: "That driver isn't driving anymore." };
  if (result === "left") return { error: "That car has already left. Pick another ride or join the waiting list." };
  if (result === "full") return { error: "That car just filled up. Pick another ride or join the waiting list." };
  if (result === "saved") return { error: "The seats left in that car are saved for people the driver invited. Pick another ride or join the waiting list." };
  await afterRideChange(m, user, before, { kind: "passenger", driver_id: driverId });
  await tellDriver(m, driverId, user);
  const driver = await one<{ name: string }>("SELECT name FROM users WHERE id = ?", driverId);
  return { message: `You're riding with ${driver?.name ?? "them"}.` };
}

/** The driver hears who joined, with their picture. One notification per person, so none hides another. */
function tellDriver(m: Meeting, driverId: number, rider: { id: number; name: string }, body = "See who's in your car in Rides.") {
  return photoUrl(rider.id).then((icon) => notifyRide([driverId], m, `${rider.name} is riding with you`, body, { icon, tag: `ride-${m.id}-with-${rider.id}` }));
}

/** Gives a car's free seats to the people its driver invited, asks who has to be asked, and offers the rest to the waiting list. */
export async function fillSeats(m: Meeting, driverId: number) {
  await settleInvites(m, driverId);
  await sendInviteAsks();
  await offerSeats(m.id, driverId);
}

/** Seats saved for people who were asked and haven't answered. */
export function savedSeats(meetingId: number) {
  return all<{ driver_id: number; user_id: number }>(
    `SELECT i.driver_id, i.user_id FROM ride_invites i JOIN users u ON u.id = i.user_id
      WHERE i.meeting_id = ? AND u.active = 1 AND i.asked_at IS NOT NULL AND i.declined_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM rides r WHERE r.meeting_id = i.meeting_id AND r.user_id = i.user_id)`,
    meetingId,
  );
}

/** How many seats each driver is saving, by driver id (for boardFrom). */
export async function savedByDriver(meetingId: number) {
  const n = new Map<number, number>();
  for (const s of await savedSeats(meetingId)) n.set(s.driver_id, (n.get(s.driver_id) ?? 0) + 1);
  return n;
}

/** Saves who a driver invites: these people and the students on these teams. Earlier answers are kept. */
export async function saveInvites(meetingId: number, driverId: number, memberIds: number[], teams: string[]) {
  const picked = new Set(memberIds);
  const byTeam = new Map<number, number>();
  for (const p of await listMembers()) {
    if (p.id === driverId) continue;
    if (picked.has(p.id)) byTeam.set(p.id, 0);
    else if (p.role !== "mentor" && [...p.subteams, ...p.teams].some((t) => teams.includes(t))) byTeam.set(p.id, 1);
  }
  await tx(async () => {
    for (const { user_id } of await all<{ user_id: number }>("SELECT user_id FROM ride_invites WHERE meeting_id = ? AND driver_id = ?", meetingId, driverId)) {
      if (!byTeam.has(user_id)) await run("DELETE FROM ride_invites WHERE meeting_id = ? AND driver_id = ? AND user_id = ?", meetingId, driverId, user_id);
    }
    for (const [userId, team] of byTeam) {
      // Someone who already said "No thanks" to this driver isn't asked again.
      await run(
        `INSERT INTO ride_invites (meeting_id, driver_id, user_id, by_team, declined_at)
         VALUES (?, ?, ?, ?, (SELECT declined_at FROM ride_offers WHERE meeting_id = ? AND passenger_id = ? AND driver_id = ?))
         ON CONFLICT (meeting_id, driver_id, user_id) DO UPDATE SET by_team = EXCLUDED.by_team`,
        meetingId,
        driverId,
        userId,
        team,
        meetingId,
        userId,
        driverId,
      );
    }
  });
}

type Invite = { user_id: number; name: string; asked_at: string | null };

export async function settleInvites(m: Meeting, driverId: number, now = new Date()) {
  if (!(await one("SELECT 1 FROM ride_invites WHERE meeting_id = ? AND driver_id = ? AND declined_at IS NULL", m.id, driverId))) return;
  const expected = new Set((await expectedRiders(m)).map((p) => p.id));
  const seated = await tx(async () => {
    const rides = await ridesFor(m.id);
    const driver = rides.find((r) => r.user_id === driverId && r.kind === "driver");
    if (!driver) return [];
    if (carLeft(m, driver, now)) {
      // No seat is saved anymore; everyone's back in line, in case the driver puts the car back.
      await run(
        "UPDATE ride_invites SET asked_at = NULL, reminded_at = NULL WHERE meeting_id = ? AND driver_id = ? AND declined_at IS NULL AND asked_at IS NOT NULL",
        m.id,
        driverId,
      );
      return [];
    }
    const rideOf = new Map(rides.map((r) => [r.user_id, r]));
    // In line: people picked by name first, then those who said they're coming.
    const invites = await all<Invite>(
      `SELECT i.user_id, u.name, i.asked_at FROM ride_invites i JOIN users u ON u.id = i.user_id
         LEFT JOIN rsvps v ON v.meeting_id = i.meeting_id AND v.user_id = i.user_id
        WHERE i.meeting_id = ? AND i.driver_id = ? AND i.declined_at IS NULL AND u.active = 1
        ORDER BY i.by_team, (v.response IN ('yes', 'late')) IS TRUE DESC, lower(u.name)`,
      m.id,
      driverId,
    );
    const set = (userId: number, sets: string, ...values: (string | null)[]) =>
      run(`UPDATE ride_invites SET ${sets} WHERE meeting_id = ? AND driver_id = ? AND user_id = ?`, ...values, m.id, driverId, userId);
    const backInLine = (i: Invite) => set(i.user_id, "asked_at = NULL, reminded_at = NULL");

    const saved: Invite[] = [];
    for (const i of invites.filter((x) => x.asked_at)) {
      const ride = rideOf.get(i.user_id);
      if (ride?.kind === "passenger" && ride.driver_id === driverId) continue;
      if (!ride && expected.has(i.user_id)) saved.push(i);
      else if (ride && ride.kind !== "waiting") await set(i.user_id, "declined_at = ?", now.toISOString());
      else await backInLine(i);
    }
    const seats = (driver.seats ?? 0) - rides.filter((r) => r.kind === "passenger" && r.driver_id === driverId).length;
    // The driver took seats away: the last in line lose theirs.
    while (saved.length > Math.max(0, seats)) await backInLine(saved.pop()!);

    let free = seats - saved.length;
    const areas = rideAreas(driver);
    const getsSeat: { id: number; name: string; area: string }[] = [];
    for (const i of invites) {
      if (free <= 0) break;
      const ride = rideOf.get(i.user_id);
      if (ride?.kind !== "waiting" || !ride.area || !areas.includes(ride.area)) continue;
      await writeRide(m.id, i.user_id, { kind: "passenger", driver_id: driverId });
      getsSeat.push({ id: i.user_id, name: i.name, area: ride.area });
      free--;
    }
    const leaving = now >= leaveAt(m, driver.leave_time);
    for (const i of invites) {
      if (free <= 0 || leaving) break;
      if (rideOf.has(i.user_id) || !expected.has(i.user_id) || saved.includes(i)) continue;
      await set(i.user_id, "asked_at = ?, reminded_at = NULL", now.toISOString());
      free--;
    }
    return getsSeat.map((p) => ({ ...p, driver }));
  });
  for (const { driver, area, ...rider } of seated) {
    await notifyRide([rider.id], m, `You're riding with ${driver.name}`, `They invited you to their car, going to ${area} and leaving ${leavingLabel(driver.leave_time)}. Other plans? Change it in Rides.`, {
      icon: await photoUrl(driverId),
    });
    await tellDriver(m, driverId, rider, `You invited them, and they were on the waiting list for ${area}.`);
  }
}

/** Asks people with a saved seat whether they want it: when they're invited, then every hour until they answer. */
export async function sendInviteAsks(now = new Date()) {
  const { hour, date } = localParts(now, (await getSettings()).timezone);
  if (hour < QUIET_END || hour >= QUIET_START) return;
  const due = await all<{ meeting_id: number; driver_id: number; user_id: number; reminded_at: string | null; driver: string; areas: string; leave_time: string | null }>(
    `SELECT i.meeting_id, i.driver_id, i.user_id, i.reminded_at, d.name AS driver, r.areas, r.leave_time
       FROM ride_invites i
       JOIN rides r ON r.meeting_id = i.meeting_id AND r.user_id = i.driver_id AND r.kind = 'driver' AND r.left_at IS NULL
       JOIN users d ON d.id = i.driver_id
       JOIN users u ON u.id = i.user_id AND u.active = 1
       JOIN meetings m ON m.id = i.meeting_id AND m.rides = 1 AND m.cancelled = 0 AND m.date >= ?
      WHERE i.asked_at IS NOT NULL AND i.declined_at IS NULL AND (i.reminded_at IS NULL OR i.reminded_at <= ?)
        AND NOT EXISTS (SELECT 1 FROM rides x WHERE x.meeting_id = i.meeting_id AND x.user_id = i.user_id)`,
    date,
    new Date(now.getTime() - ASK_EVERY).toISOString(),
  );
  for (const i of due) {
    const m = await getMeeting(i.meeting_id);
    if (!m || now >= leaveAt(m, i.leave_time)) continue;
    const claimed = await run(
      "UPDATE ride_invites SET reminded_at = ? WHERE meeting_id = ? AND driver_id = ? AND user_id = ? AND reminded_at IS NOT DISTINCT FROM ?::text",
      now.toISOString(),
      i.meeting_id,
      i.driver_id,
      i.user_id,
      i.reminded_at,
    );
    if (claimed.changes === 0) continue;
    const answer = (yes: number) => ({ post: "/api/ride-answer", body: { kind: "invite", meeting_id: i.meeting_id, driver_id: i.driver_id, yes } });
    const sent = await pushToUsers([i.user_id], {
      title: `${i.driver} wants to drive you home`,
      body: `${m.title} ${dayOf(m)}: to ${rideAreas(i).join(", ")}, leaving ${leavingLabel(i.leave_time)}. A seat is saved for you until you answer.`,
      url: ridesUrl(i.meeting_id),
      tag: `ride-invite-${i.meeting_id}-${i.driver_id}`,
      icon: await photoUrl(i.driver_id),
      actions: [
        { action: "yes", title: "Ride with them", ...answer(1) },
        { action: "no", title: "No thanks", ...answer(0) },
      ],
    }).catch((err) => {
      console.error("[orbit] ride invite push failed", err);
      return 0;
    });
    console.info(`[orbit] ride invite for meeting ${i.meeting_id}: driver ${i.driver_id} asks ${i.user_id}${i.reminded_at ? " again" : ""}, sent to ${sent} devices`);
  }
}

/** "No thanks": the seat goes to the next person in line. */
export async function declineInvite(m: Meeting, userId: number, driverId: number) {
  const said = await run(
    "UPDATE ride_invites SET declined_at = ? WHERE meeting_id = ? AND driver_id = ? AND user_id = ? AND declined_at IS NULL",
    nowIso(),
    m.id,
    driverId,
    userId,
  );
  if (said.changes > 0) await fillSeats(m, driverId);
}

/** Every minute: seats for invited people whose plans changed, then the hourly questions. */
export async function sendRideInvites(now = new Date()) {
  const { date } = localParts(now, (await getSettings()).timezone);
  const cars = await all<{ meeting_id: number; driver_id: number }>(
    `SELECT DISTINCT i.meeting_id, i.driver_id FROM ride_invites i JOIN meetings m ON m.id = i.meeting_id
      WHERE i.declined_at IS NULL AND m.rides = 1 AND m.cancelled = 0 AND m.date >= ?`,
    date,
  );
  for (const c of cars) {
    const m = await getMeeting(c.meeting_id);
    if (m) await settleInvites(m, c.driver_id, now);
  }
  await sendInviteAsks(now);
}

export type PendingInvite = { meeting_id: number; driver_id: number; driver: string; areas: string; leave_time: string | null; meeting: Meeting };

/** The invites waiting for this person's answer, soonest first. */
export async function pendingInvites(userId: number, now = new Date()): Promise<PendingInvite[]> {
  const { date } = localParts(now, (await getSettings()).timezone);
  const rows = await all<Omit<PendingInvite, "meeting">>(
    `SELECT i.meeting_id, i.driver_id, d.name AS driver, r.areas, r.leave_time
       FROM ride_invites i
       JOIN rides r ON r.meeting_id = i.meeting_id AND r.user_id = i.driver_id AND r.kind = 'driver' AND r.left_at IS NULL
       JOIN users d ON d.id = i.driver_id
       JOIN meetings m ON m.id = i.meeting_id AND m.rides = 1 AND m.cancelled = 0 AND m.date >= ?
      WHERE i.user_id = ? AND i.asked_at IS NOT NULL AND i.declined_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM rides x WHERE x.meeting_id = i.meeting_id AND x.user_id = i.user_id)
      ORDER BY m.date, m.start_time, lower(d.name)`,
    date,
    userId,
  );
  const list = await Promise.all(rows.map(async (r) => ({ ...r, meeting: (await getMeeting(r.meeting_id))! })));
  return list.filter((i) => now < leaveAt(i.meeting, i.leave_time));
}

export type InviteStatus = "in" | "asked" | "no" | "other_ride" | "line";

/** Who a driver invited and where that stands, for their own Rides page. */
export function invitesOf(meetingId: number, driverId: number) {
  return all<{ user_id: number; name: string; by_team: number; status: InviteStatus }>(
    `SELECT i.user_id, u.name, i.by_team,
            CASE WHEN r.kind = 'passenger' AND r.driver_id = i.driver_id THEN 'in'
                 WHEN i.declined_at IS NOT NULL THEN 'no'
                 WHEN r.kind IS NOT NULL AND r.kind <> 'waiting' THEN 'other_ride'
                 WHEN i.asked_at IS NOT NULL AND r.kind IS NULL THEN 'asked'
                 ELSE 'line' END AS status
       FROM ride_invites i JOIN users u ON u.id = i.user_id
       LEFT JOIN rides r ON r.meeting_id = i.meeting_id AND r.user_id = i.user_id
      WHERE i.meeting_id = ? AND i.driver_id = ? AND u.active = 1 ORDER BY i.by_team, lower(u.name)`,
    meetingId,
    driverId,
  );
}
