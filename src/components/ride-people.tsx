import { declineOffer, leavingNow, rideWith } from "@/actions/rides";
import { fmtTime, relativeDay } from "@/lib/format";
import type { Meeting } from "@/lib/meetings";
import { callAnswers } from "@/lib/ride-calls";
import { invitesOf, pendingInvites, type InviteStatus } from "@/lib/ride-signups";
import { leavingLabel, rideAreas, type Ride } from "@/lib/rides";
import { ActionForm, AutoRefresh, SubmitButton } from "./client";
import { CarIcon } from "./icons";
import { PersonAvatar } from "./person-avatar";
import { Badge, Card } from "./ui";

// Who's in a car, with their pictures; a driver's invites; and the "Leaving now" button.

/** The driver's small mark, on the corner of their picture. */
function DriverMark() {
  return (
    <span className="absolute -right-1 -bottom-1 flex rounded-full bg-brand-600 p-1 text-white ring-2 ring-slate-50" title="Driver">
      <CarIcon width={12} height={12} strokeWidth={2.5} />
      <span className="sr-only">Driver</span>
    </span>
  );
}

/** Everyone in a car: the driver first, with a mark, then the passengers. `compact`: small pictures without names. */
export function CarPeople({ driver, passengers, me, compact = false }: { driver: Ride; passengers: Ride[]; me?: number; compact?: boolean }) {
  return (
    <ul className={`flex flex-wrap ${compact ? "gap-2" : "gap-x-2 gap-y-3"}`}>
      {[driver, ...passengers].map((p) => (
        <li key={p.user_id} title={p.name} className={compact ? "flex" : "flex w-17 flex-col items-center gap-1.5 text-center"}>
          <span className="relative inline-flex">
            <PersonAvatar id={p.user_id} name={p.name} size={compact ? 32 : 48} />
            {p === driver && <DriverMark />}
          </span>
          <span className={compact ? "sr-only" : "w-full text-xs leading-tight break-words text-slate-700"}>{p.user_id === me ? "You" : p.name}</span>
        </li>
      ))}
    </ul>
  );
}

const STATUS: Record<InviteStatus, { label: string; tone: "green" | "yellow" | "gray" | "red" } | null> = {
  in: null, // in the car, so already shown there
  asked: { label: "Asked, seat saved", tone: "yellow" },
  line: { label: "In line for a seat", tone: "gray" },
  other_ride: { label: "Has another ride", tone: "gray" },
  no: { label: "Said no", tone: "red" },
};

/** The driver's own view of who they invited and where that stands. Of a whole team, only those who were asked. */
export async function DriverInvites({ meetingId, driverId, teams }: { meetingId: number; driverId: number; teams: string[] }) {
  const all = (await invitesOf(meetingId, driverId)).filter((i) => i.status !== "in");
  const shown = all.filter((i) => !i.by_team || i.status === "asked" || i.status === "no");
  const line = all.filter((i) => i.by_team && i.status === "line").length;
  if (shown.length === 0 && line === 0) return null;
  return (
    <div className="rounded-xl bg-slate-50 p-3">
      <h3 className="text-sm font-semibold text-slate-900">Invited{teams.length > 0 && `: ${teams.join(", ")}`}</h3>
      <ul className="mt-2 space-y-2">
        {shown.map((i) => (
          <li key={i.user_id} className="flex items-center gap-2.5 text-sm">
            <PersonAvatar id={i.user_id} name={i.name} size={28} />
            <span className="min-w-0 flex-1 truncate">{i.name}</span>
            <Badge tone={STATUS[i.status]!.tone}>{STATUS[i.status]!.label}</Badge>
          </li>
        ))}
      </ul>
      {line > 0 && (
        <p className="mt-2 text-xs text-slate-500">
          {line} more in line. The next one is asked when a seat is free.
        </p>
      )}
    </div>
  );
}

/** Drivers who saved this person a seat and are waiting for an answer (Home and Rides). */
export async function RideInvites({ userId }: { userId: number }) {
  const invites = await pendingInvites(userId);
  return (
    <>
      {invites.map((i) => (
        <section key={`${i.meeting_id}-${i.driver_id}`} className="card card-pad border-brand-500 bg-brand-50">
          <div className="flex items-center gap-4">
            <span className="relative inline-flex">
              <PersonAvatar id={i.driver_id} name={i.driver} size={56} />
              <DriverMark />
            </span>
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-slate-900">{i.driver} wants to drive you home</div>
              <div className="text-sm text-slate-600">
                {i.meeting.title}, {relativeDay(i.meeting.date)} · leaving {leavingLabel(i.leave_time)} · to {rideAreas(i).join(", ")}
              </div>
              <div className="mt-0.5 text-xs text-slate-500">A seat is saved for you until you answer.</div>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-start gap-2">
            <ActionForm action={rideWith}>
              <input type="hidden" name="meeting_id" value={i.meeting_id} />
              <input type="hidden" name="driver_id" value={i.driver_id} />
              <SubmitButton className="btn btn-primary" pendingText="…">
                Ride with them
              </SubmitButton>
            </ActionForm>
            <ActionForm action={declineOffer}>
              <input type="hidden" name="meeting_id" value={i.meeting_id} />
              <input type="hidden" name="driver_id" value={i.driver_id} />
              <SubmitButton className="btn btn-secondary" pendingText="…">
                No thanks
              </SubmitButton>
            </ActionForm>
          </div>
        </section>
      ))}
    </>
  );
}

/**
 * For a driver while their meeting is on: "Leaving now" rings everyone in their car, checks the driver out and
 * takes the car off the list; then it shows who answered, for a while.
 */
export async function LeavingNow({ meeting: m, driver, passengers }: { meeting: Meeting; driver: Ride; passengers: Ride[] }) {
  const calls = await callAnswers(m.id, driver.user_id);
  if (driver.left_at && calls.length === 0) return null;
  const answered = calls.filter((c) => c.answered_at).length;
  return (
    <Card className="border-rose-300">
      {calls.length > 0 && <AutoRefresh seconds={4} />}
      <ActionForm action={leavingNow}>
        <input type="hidden" name="meeting_id" value={m.id} />
        <SubmitButton
          className={`btn w-full ${calls.length ? "btn-secondary" : "btn-danger py-4 text-lg"}`}
          pendingText={passengers.length ? "Calling…" : "Checking you out…"}
        >
          {!calls.length ? "Leaving now" : answered < calls.length ? "Call again: those who didn't answer" : "Call everyone again"}
        </SubmitButton>
      </ActionForm>
      {calls.length === 0 ? (
        <p className="mt-2 text-center text-sm text-slate-600">
          {passengers.length
            ? `Checks you out and calls ${passengers.map((p) => p.name).join(", ")} to the main hallway. Their phones keep ringing until they answer, and whoever is coming is checked out too.`
            : "Checks you out and takes your car off the list. Nobody is riding with you."}
        </p>
      ) : (
        <>
          {driver.left_at && <p className="mt-2 text-center text-sm text-slate-600">You were checked out, and so is everyone who says they&apos;re coming.</p>}
          <ul className="mt-3 space-y-2">
            {calls.map((c) => (
              <li key={c.user_id} className="flex items-center gap-3 text-sm">
                <PersonAvatar id={c.user_id} name={c.name} size={36} />
                <span className="min-w-0 flex-1 truncate font-medium">{c.name}</span>
                {!c.answered_at ? (
                  <Badge tone="yellow">Called at {fmtTime(c.called_at)}, no answer yet</Badge>
                ) : c.coming ? (
                  <Badge tone="green">Coming</Badge>
                ) : (
                  <Badge tone="red">Not coming</Badge>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
