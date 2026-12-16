"use server";

import { revalidatePath } from "next/cache";
import { requireUser, type SessionUser } from "@/lib/auth";
import { all, one, run, tx } from "@/lib/db";
import { firstName } from "@/lib/format";
import { TIME_RE, int, str, type FormState } from "@/lib/forms";
import { getMeeting, type Meeting } from "@/lib/meetings";
import { getMember } from "@/lib/members";
import { today } from "@/lib/periods";
import { BUS_ROUTES, RIDE_AREAS, canRide, leavingLabel, notifyRide, offerSeats, type RideKind } from "@/lib/rides";

// Signing up for a ride home (see rides.ts). Every action takes the meeting in meeting_id and works on the
// signed-in person's own sign-up.

type Fields = { kind: RideKind; seats?: number; areas?: string; leave_time?: string | null; driver_id?: number; area?: string };
type Current = { kind: RideKind; driver_id: number | null; leave_time: string | null } | undefined;

async function context(fd: FormData) {
  const user = await requireUser();
  const m = await getMeeting(Number(fd.get("meeting_id")));
  if (!m || !m.rides || m.cancelled) return { error: "Rides aren't open for this meeting." } as const;
  if (m.date < today()) return { error: "This meeting is over." } as const;
  if (!(await canRide(user, m, await getMember(user.id)))) return { error: "This meeting isn't one of yours." } as const;
  return { user, m } as const;
}

function currentRide(meetingId: number, userId: number) {
  return one<NonNullable<Current>>("SELECT kind, driver_id, leave_time FROM rides WHERE meeting_id = ? AND user_id = ?", meetingId, userId);
}

async function riders(meetingId: number, driverId: number) {
  return (await all<{ user_id: number }>("SELECT user_id FROM rides WHERE meeting_id = ? AND kind = 'passenger' AND driver_id = ?", meetingId, driverId)).map(
    (r) => r.user_id,
  );
}

async function write(meetingId: number, userId: number, f: Fields) {
  await run(
    `INSERT INTO rides (meeting_id, user_id, kind, seats, areas, leave_time, driver_id, area) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (meeting_id, user_id) DO UPDATE SET kind = EXCLUDED.kind, seats = EXCLUDED.seats, areas = EXCLUDED.areas,
       leave_time = EXCLUDED.leave_time, driver_id = EXCLUDED.driver_id, area = EXCLUDED.area,
       reminded_at = CASE WHEN rides.kind = EXCLUDED.kind AND rides.driver_id IS NOT DISTINCT FROM EXCLUDED.driver_id
         AND rides.leave_time IS NOT DISTINCT FROM EXCLUDED.leave_time THEN rides.reminded_at END`,
    meetingId,
    userId,
    f.kind,
    f.seats ?? null,
    f.areas ?? null,
    f.leave_time ?? null,
    f.driver_id ?? null,
    f.area ?? null,
  );
}

/** What a change means for other people: passengers of a driver who stopped, a driver whose passenger left, the waiting list. */
async function afterChange(m: Meeting, me: SessionUser, before: Current, now: Fields | null) {
  if (before?.kind === "driver" && now?.kind !== "driver") {
    const left = await riders(m.id, me.id);
    if (left.length) {
      await run("DELETE FROM rides WHERE meeting_id = ? AND kind = 'passenger' AND driver_id = ?", m.id, me.id);
      await notifyRide(left, m, `${me.name} isn't driving anymore`, "Pick another way home in Rides.");
    }
  }
  if (before?.kind === "driver" && now?.kind === "driver" && before.leave_time !== (now.leave_time ?? null)) {
    const passengers = await riders(m.id, me.id);
    if (passengers.length) {
      await run("UPDATE rides SET reminded_at = NULL WHERE meeting_id = ? AND driver_id = ?", m.id, me.id);
      await notifyRide(passengers, m, `${firstName(me.name)} now leaves ${leavingLabel(now.leave_time ?? null)}`, `You're still riding with ${me.name}.`);
    }
  }
  if (before?.kind === "passenger" && before.driver_id && !(now?.kind === "passenger" && now.driver_id === before.driver_id)) {
    await notifyRide([before.driver_id], m, `${me.name} isn't riding with you anymore`, "Their seat is free again.");
    await offerSeats(m.id, before.driver_id);
  }
  if (now?.kind === "driver") await offerSeats(m.id, me.id);
  revalidatePath("/", "layout");
}

const STUDENTS_ONLY = "Mentors can offer rides; the other choices are for students.";

/** Driving: seats for students, the areas, and when (a time, or empty = when the workshop closes). */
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
  const before = await currentRide(m.id, user.id);
  const taken = before?.kind === "driver" ? (await riders(m.id, user.id)).length : 0;
  if (taken > seats) return { error: `${taken} students are already riding with you. Keep at least ${taken} seats.` };
  const f: Fields = { kind: "driver", seats, areas: areas.join("|"), leave_time: leave || null };
  await write(m.id, user.id, f);
  await afterChange(m, user, before, f);
  return { message: before?.kind === "driver" ? "Saved." : "You're driving. Students can join your car now." };
}

/** Riding with a driver who has a free seat. */
export async function rideWith(_: FormState, fd: FormData): Promise<FormState> {
  const c = await context(fd);
  if ("error" in c) return { error: c.error };
  const { user, m } = c;
  if (user.role === "mentor") return { error: STUDENTS_ONLY };
  const driverId = Number(fd.get("driver_id"));
  if (driverId === user.id) return { error: "That's your own car." };
  const before = await currentRide(m.id, user.id);
  if (before?.kind === "passenger" && before.driver_id === driverId) return { message: "You're already in this car." };
  const result = await tx(async () => {
    // Locks the driver's row so two students can't take the last seat at once.
    const d = await one<{ seats: number }>("SELECT seats FROM rides WHERE meeting_id = ? AND user_id = ? AND kind = 'driver' FOR UPDATE", m.id, driverId);
    if (!d) return "gone";
    const taken = (await riders(m.id, driverId)).filter((id) => id !== user.id).length;
    if (taken >= d.seats) return "full";
    await write(m.id, user.id, { kind: "passenger", driver_id: driverId });
    return "ok";
  });
  if (result === "gone") return { error: "That driver isn't driving anymore." };
  if (result === "full") return { error: "That car just filled up. Pick another ride or join the waiting list." };
  await afterChange(m, user, before, { kind: "passenger", driver_id: driverId });
  await notifyRide([driverId], m, `${user.name} is riding with you`, "See who's in your car in Rides.");
  const driver = await one<{ name: string }>("SELECT name FROM users WHERE id = ?", driverId);
  return { message: `You're riding with ${driver?.name ?? "them"}.` };
}

export async function takeBus(_: FormState, fd: FormData): Promise<FormState> {
  const c = await context(fd);
  if ("error" in c) return { error: c.error };
  const { user, m } = c;
  if (user.role === "mentor") return { error: STUDENTS_ONLY };
  const bus = str(fd, "bus");
  if (!(bus in BUS_ROUTES)) return { error: "Pick a bus route." };
  const before = await currentRide(m.id, user.id);
  const f: Fields = { kind: bus as keyof typeof BUS_ROUTES };
  await write(m.id, user.id, f);
  await afterChange(m, user, before, f);
  return { message: `You're on ${BUS_ROUTES[bus as keyof typeof BUS_ROUTES]}.` };
}

/** The waiting list for an area: a driver who signs up for it messages everyone on it. */
export async function waitForRide(_: FormState, fd: FormData): Promise<FormState> {
  const c = await context(fd);
  if ("error" in c) return { error: c.error };
  const { user, m } = c;
  if (user.role === "mentor") return { error: STUDENTS_ONLY };
  const area = str(fd, "area");
  if (!RIDE_AREAS.includes(area)) return { error: "Pick your area." };
  const before = await currentRide(m.id, user.id);
  const f: Fields = { kind: "waiting", area };
  await write(m.id, user.id, f);
  await afterChange(m, user, before, f);
  return { message: `You're on the waiting list for ${area}. You'll get a message when a driver going there signs up.` };
}

export async function goOwnWay(_: FormState, fd: FormData): Promise<FormState> {
  const c = await context(fd);
  if ("error" in c) return { error: c.error };
  const { user, m } = c;
  if (user.role === "mentor") return { error: STUDENTS_ONLY };
  const before = await currentRide(m.id, user.id);
  const f: Fields = { kind: "own" };
  await write(m.id, user.id, f);
  await afterChange(m, user, before, f);
  return { message: "Saved." };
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
  revalidatePath("/rides");
  return undefined;
}
