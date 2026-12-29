"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { requireUser, type SessionUser } from "@/lib/auth";
import { run } from "@/lib/db";
import { TIME_RE, int, str, type FormState } from "@/lib/forms";
import { getMeeting, type Meeting } from "@/lib/meetings";
import { EXTRA_TEAMS, SUBTEAMS, getMember } from "@/lib/members";
import { today } from "@/lib/periods";
import { canCallNow, keepRinging, leaveNow } from "@/lib/ride-calls";
import {
  afterRideChange,
  currentRide,
  declineInvite,
  joinCar,
  passengersOf,
  saveInvites,
  savedSeats,
  writeRide,
  type CurrentRide,
  type RideFields,
} from "@/lib/ride-signups";
import { BUS_ROUTES, RIDE_AREAS, canRide, carLeft } from "@/lib/rides";

// Signing up for a ride home (see rides.ts and ride-signups.ts). Every action takes the meeting in meeting_id
// and works on the signed-in person's own sign-up.

async function context(fd: FormData) {
  const user = await requireUser();
  const m = await getMeeting(Number(fd.get("meeting_id")));
  if (!m || !m.rides || m.cancelled) return { error: "Rides aren't open for this meeting." } as const;
  if (m.date < today()) return { error: "This meeting is over." } as const;
  if (!(await canRide(user, m, await getMember(user.id)))) return { error: "This meeting isn't one of yours." } as const;
  return { user, m } as const;
}

async function afterChange(m: Meeting, me: SessionUser, before: CurrentRide, now: RideFields | null) {
  await afterRideChange(m, me, before, now);
  revalidatePath("/", "layout");
}

/** Driving: seats for students, the areas, when (a time, or empty = when the workshop closes), and who gets the seats first. */
export async function driveRide(_: FormState, fd: FormData): Promise<FormState> {
  const c = await context(fd);
  if ("error" in c) return { error: c.error };
  const { user, m } = c;
  const seats = int(fd, "seats");
  const areas = [...new Set(fd.getAll("area").map(String))].filter((a) => RIDE_AREAS.includes(a));
  const leave = str(fd, "leave");
  if (seats === null || seats < 1 || seats > 8) return { error: "Pick how many students you can take (1–8)." };
  if (areas.length === 0) return { error: "Pick at least one area you can drive to." };
  if (leave && !TIME_RE.test(leave)) return { error: "Pick when you're leaving." };
  if (leave && carLeft(m, { leave_time: leave, left_at: null })) return { error: `It's past ${leave}. Pick a later time, or "When the workshop closes".` };
  const before = await currentRide(m.id, user.id);
  const taken = before?.kind === "driver" ? (await passengersOf(m.id, user.id)).length : 0;
  if (taken > seats) return { error: `${taken} students are already riding with you. Keep at least ${taken} seats.` };
  const teams = [...new Set(fd.getAll("invite_team").map(String))].filter((t) => SUBTEAMS.includes(t) || EXTRA_TEAMS.includes(t));
  const people = fd.getAll("invite").map(Number).filter(Number.isSafeInteger);
  const f: RideFields = { kind: "driver", seats, areas: areas.join("|"), leave_time: leave || null, invite_teams: teams.join("|") || null };
  await writeRide(m.id, user.id, f);
  await saveInvites(m.id, user.id, people, teams);
  await afterChange(m, user, before, f);
  const saved = (await savedSeats(m.id)).filter((s) => s.driver_id === user.id).length;
  const asked = saved ? ` ${saved} seat${saved === 1 ? " is" : "s are"} saved for people you invited, until they answer.` : "";
  return { message: (before?.kind === "driver" ? "Saved." : "You're driving. Students can join your car now.") + asked };
}

/** Riding with a driver who has a free seat, or saved one for them. */
export async function rideWith(_: FormState, fd: FormData): Promise<FormState> {
  const c = await context(fd);
  if ("error" in c) return { error: c.error };
  const result = await joinCar(c.user, c.m, Number(fd.get("driver_id")));
  revalidatePath("/", "layout");
  return result;
}

export async function takeBus(_: FormState, fd: FormData): Promise<FormState> {
  const c = await context(fd);
  if ("error" in c) return { error: c.error };
  const { user, m } = c;
  const bus = str(fd, "bus");
  if (!(bus in BUS_ROUTES)) return { error: "Pick a bus route." };
  const before = await currentRide(m.id, user.id);
  const f: RideFields = { kind: bus as keyof typeof BUS_ROUTES };
  await writeRide(m.id, user.id, f);
  await afterChange(m, user, before, f);
  return { message: `You're on ${BUS_ROUTES[bus as keyof typeof BUS_ROUTES]}.` };
}

/** The waiting list for an area: a driver who signs up for it messages everyone on it. */
export async function waitForRide(_: FormState, fd: FormData): Promise<FormState> {
  const c = await context(fd);
  if ("error" in c) return { error: c.error };
  const { user, m } = c;
  const area = str(fd, "area");
  if (!RIDE_AREAS.includes(area)) return { error: "Pick your area." };
  const before = await currentRide(m.id, user.id);
  const f: RideFields = { kind: "waiting", area };
  await writeRide(m.id, user.id, f);
  await afterChange(m, user, before, f);
  return { message: `You're on the waiting list for ${area}. You'll get a message when a driver going there signs up.` };
}

/** Takes back the sign-up (and, for a driver, the car: its passengers are told to pick another ride). */
export async function cancelRide(_: FormState, fd: FormData): Promise<FormState> {
  const c = await context(fd);
  if ("error" in c) return { error: c.error };
  const { user, m } = c;
  const before = await currentRide(m.id, user.id);
  if (!before) return undefined;
  await run("DELETE FROM rides WHERE meeting_id = ? AND user_id = ?", m.id, user.id);
  await afterChange(m, user, before, null);
  return undefined;
}

/** "No thanks" to a driver going the waiting student's way: hides that car from their choices. */
export async function declineOffer(_: FormState, fd: FormData): Promise<FormState> {
  const c = await context(fd);
  if ("error" in c) return { error: c.error };
  const { user, m } = c;
  const driverId = Number(fd.get("driver_id"));
  if (!Number.isSafeInteger(driverId)) return undefined;
  await run(
    `INSERT INTO ride_offers (meeting_id, passenger_id, driver_id, declined_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (meeting_id, passenger_id, driver_id) DO UPDATE SET declined_at = EXCLUDED.declined_at`,
    m.id,
    user.id,
    driverId,
    new Date().toISOString(),
  );
  // The same answer to an invite from them: it takes their name out of the line.
  await declineInvite(m, user.id, driverId);
  revalidatePath("/", "layout");
  return undefined;
}

/**
 * "Leaving now": checks the driver out, takes their car off the list and calls everyone in it to the main hallway,
 * ringing until they answer (ride-calls.ts).
 */
export async function leavingNow(_: FormState, fd: FormData): Promise<FormState> {
  const c = await context(fd);
  if ("error" in c) return { error: c.error };
  const { user, m } = c;
  if ((await currentRide(m.id, user.id))?.kind !== "driver") return { error: "You're not driving from this meeting." };
  if (!canCallNow(m)) return { error: "You can do this once the meeting has started." };
  if ((await leaveNow(m, user.id)) > 0) after(() => keepRinging().catch((err) => console.error("[orbit] ride call failed", err)));
  revalidatePath("/", "layout");
  return undefined;
}
