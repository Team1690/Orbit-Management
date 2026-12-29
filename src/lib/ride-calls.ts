import type { SessionUser } from "./auth";
import { all, one, run } from "./db";
import { photoUrl } from "./photos";
import { pushToUsers } from "./push";
import { settleInvites } from "./ride-signups";
import { notifyRide, ridesUrl } from "./rides";
import { meetingWindow, type Meeting } from "./meetings";
import { getSettings } from "./settings";
import { localParts } from "./timeutil";
import { checkOut } from "./visits";

// "Leaving now": a driver calls everyone riding with them to the main hallway. An app like this can't place a
// phone call, so it rings the way it can: an insistent notification (PushPayload.ring) again and again until
// the passenger answers, and a full-screen alarm with sound for anyone who has the app open (ride-call.tsx).
// The driver is checked out and their car comes off the list; a passenger who answers "I'm coming" is checked out too.
//   leaveNow     the driver's tap
//   startCall    the first ring
//   keepRinging  the next ones, right after the driver's tap was answered (Vercel gives it a minute)
//   ringCalls    every minute from the tick, for the rest

const RING_EVERY = 15_000;
/** Rings for this long. */
const RING_FOR = 4 * 60_000;
/** Someone who opens the app this long after the call still gets the alarm. */
const ALARM_FOR = 10 * 60_000;
/** The driver sees who answered for this long; then "Leaving now" starts over. */
const CALL_SHOWN = 20 * 60_000;
/** A call can start until this long after the meeting ends, for a workshop that closes late. */
const AFTER_END = 2 * 3_600_000;

/** Whether drivers at this meeting can call their passengers now. */
export function canCallNow(m: Meeting, now = new Date()) {
  const { start, end } = meetingWindow(m);
  return !m.cancelled && !!m.rides && now >= start && now.getTime() <= end.getTime() + AFTER_END;
}

/** The driver goes: their car is off the list, they're checked out, and their passengers are called. Returns how many. */
export async function leaveNow(m: Meeting, driverId: number, now = new Date()) {
  await run("UPDATE rides SET left_at = ? WHERE meeting_id = ? AND user_id = ? AND kind = 'driver' AND left_at IS NULL", now.toISOString(), m.id, driverId);
  await checkOut(driverId, "self", now);
  await settleInvites(m, driverId, now);
  return startCall(m, driverId, now);
}

/** Rings the driver's passengers; when some already answered, only the others. Returns how many. */
export async function startCall(m: Meeting, driverId: number, now = new Date()) {
  const passengers = await all<{ user_id: number; answered: boolean }>(
    `SELECT r.user_id, (c.answered_at IS NOT NULL AND c.called_at > ?) AS answered FROM rides r
       LEFT JOIN ride_calls c ON c.meeting_id = r.meeting_id AND c.driver_id = r.driver_id AND c.passenger_id = r.user_id
      WHERE r.meeting_id = ? AND r.kind = 'passenger' AND r.driver_id = ?`,
    new Date(now.getTime() - CALL_SHOWN).toISOString(),
    m.id,
    driverId,
  );
  const silent = passengers.filter((p) => !p.answered);
  const to = silent.length ? silent : passengers;
  for (const p of to) {
    await run(
      `INSERT INTO ride_calls (meeting_id, driver_id, passenger_id, called_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (meeting_id, driver_id, passenger_id) DO UPDATE SET called_at = EXCLUDED.called_at, rings = 0, last_at = NULL, answered_at = NULL, coming = NULL`,
      m.id,
      driverId,
      p.user_id,
      now.toISOString(),
    );
  }
  await ringCalls(now);
  return to.length;
}

/** Rings everyone who was called and hasn't answered. Returns how many are still being called. */
export async function ringCalls(now = new Date()) {
  const calls = await all<{ meeting_id: number; driver_id: number; passenger_id: number; last_at: string | null; rings: number; driver: string }>(
    `SELECT c.meeting_id, c.driver_id, c.passenger_id, c.last_at, c.rings, d.name AS driver FROM ride_calls c
       JOIN users d ON d.id = c.driver_id
       JOIN rides r ON r.meeting_id = c.meeting_id AND r.user_id = c.passenger_id AND r.kind = 'passenger' AND r.driver_id = c.driver_id
      WHERE c.answered_at IS NULL AND c.called_at > ?`,
    new Date(now.getTime() - RING_FOR).toISOString(),
  );
  await Promise.all(
    calls.map(async (c) => {
      // A little early is fine: the timers aren't exact.
      if (c.last_at && now.getTime() - Date.parse(c.last_at) < RING_EVERY - 2000) return;
      const claimed = await run(
        "UPDATE ride_calls SET rings = rings + 1, last_at = ? WHERE meeting_id = ? AND driver_id = ? AND passenger_id = ? AND answered_at IS NULL AND last_at IS NOT DISTINCT FROM ?::text",
        now.toISOString(),
        c.meeting_id,
        c.driver_id,
        c.passenger_id,
        c.last_at,
      );
      if (claimed.changes === 0) return;
      const answer = (yes: number) => ({ post: "/api/ride-answer", body: { kind: "call", meeting_id: c.meeting_id, driver_id: c.driver_id, yes } });
      const sent = await pushToUsers(
        [c.passenger_id],
        {
          title: `${c.driver} is leaving NOW`,
          body: "Come to the main hallway, your ride home is waiting for you.",
          url: ridesUrl(c.meeting_id),
          tag: `ride-call-${c.meeting_id}`,
          icon: await photoUrl(c.driver_id),
          ring: true,
          actions: [
            { action: "yes", title: "I'm coming", ...answer(1) },
            { action: "no", title: "Not coming", ...answer(0) },
          ],
        },
        // Old news a few minutes later.
        { ttl: 180 },
      ).catch((err) => {
        console.error("[orbit] ride call push failed", err);
        return 0;
      });
      console.info(`[orbit] ride call for meeting ${c.meeting_id}: driver ${c.driver_id} rings ${c.passenger_id} (ring ${c.rings + 1}), sent to ${sent} devices`);
    }),
  );
  return calls.length;
}

/** Keeps ringing for most of a minute; after that the tick takes over. */
export async function keepRinging(times = 3) {
  for (let i = 0; i < times; i++) {
    await new Promise((done) => setTimeout(done, RING_EVERY));
    if ((await ringCalls()) === 0) return;
  }
}

/** Where a driver's call stands, passenger by passenger; empty when they haven't called lately. */
export function callAnswers(meetingId: number, driverId: number, now = new Date()) {
  return all<{ user_id: number; name: string; answered_at: string | null; coming: number | null; called_at: string }>(
    `SELECT c.passenger_id AS user_id, u.name, c.answered_at, c.coming, c.called_at FROM ride_calls c
       JOIN users u ON u.id = c.passenger_id
       JOIN rides r ON r.meeting_id = c.meeting_id AND r.user_id = c.passenger_id AND r.kind = 'passenger' AND r.driver_id = c.driver_id
      WHERE c.meeting_id = ? AND c.driver_id = ? AND c.called_at > ? ORDER BY lower(u.name)`,
    meetingId,
    driverId,
    new Date(now.getTime() - CALL_SHOWN).toISOString(),
  );
}

export type IncomingCall = { meeting_id: number; driver_id: number; driver: string; photo: string | null };

/** The call this person hasn't answered, and whether one could come soon (they're a passenger at a meeting that's on). */
export async function incomingCall(userId: number, now = new Date()): Promise<{ call: IncomingCall | null; watch: boolean }> {
  const call = await one<Omit<IncomingCall, "photo">>(
    `SELECT c.meeting_id, c.driver_id, d.name AS driver FROM ride_calls c
       JOIN users d ON d.id = c.driver_id
       JOIN rides r ON r.meeting_id = c.meeting_id AND r.user_id = c.passenger_id AND r.kind = 'passenger' AND r.driver_id = c.driver_id
      WHERE c.passenger_id = ? AND c.answered_at IS NULL AND c.called_at > ? ORDER BY c.called_at DESC LIMIT 1`,
    userId,
    new Date(now.getTime() - ALARM_FOR).toISOString(),
  );
  if (call) return { call: { ...call, photo: await photoUrl(call.driver_id) }, watch: true };
  const today = localParts(now, (await getSettings()).timezone).date;
  const riding = await all<Meeting>("SELECT m.* FROM rides r JOIN meetings m ON m.id = r.meeting_id WHERE r.user_id = ? AND r.kind = 'passenger' AND m.date = ?", userId, today);
  return { call: null, watch: riding.some((m) => canCallNow(m, now)) };
}

/**
 * "I'm coming" or "Not coming": stops the ringing. The driver sees it in Rides, and is told when someone isn't
 * coming. Whoever is coming is checked out. Returns whether they were.
 */
export async function answerCall(user: Pick<SessionUser, "id" | "name">, m: Meeting, driverId: number, coming: boolean) {
  const said = await run(
    "UPDATE ride_calls SET answered_at = ?, coming = ? WHERE meeting_id = ? AND driver_id = ? AND passenger_id = ? AND answered_at IS NULL",
    new Date().toISOString(),
    coming,
    m.id,
    driverId,
    user.id,
  );
  if (said.changes === 0) return false;
  if (coming) return !!(await checkOut(user.id, "self"));
  await notifyRide([driverId], m, `${user.name} isn't coming with you`, "They answered your call. No need to wait for them.", { icon: await photoUrl(user.id), tag: `ride-${m.id}-with-${user.id}` });
  return false;
}
