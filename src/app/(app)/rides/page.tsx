import type { Metadata } from "next";
import Link from "next/link";
import { cancelRide, declineOffer, driveRide, rideWith, takeBus, waitForRide } from "@/actions/rides";
import { ActionForm, AutoRefresh, ConfirmButton, Reveal, SubmitButton } from "@/components/client";
import { InvitePicker, type Invitable } from "@/components/invite-picker";
import { CarPeople, DriverInvites, LeavingNow, RideInvites } from "@/components/ride-people";
import { Badge, CHIP_CLASS, Card, Empty, Field, PageHeader } from "@/components/ui";
import { requireViewer } from "@/lib/auth";
import { all } from "@/lib/db";
import { firstName, fmtDate, fmtTime, relativeDay } from "@/lib/format";
import { meetingAccess } from "@/lib/meeting-access";
import { isClosed, isWeekly, type Meeting } from "@/lib/meetings";
import { visitsOfMentor } from "@/lib/mentors";
import { canCallNow } from "@/lib/ride-calls";
import { invitesOf, savedByDriver } from "@/lib/ride-signups";
import {
  BUS_ROUTES,
  RIDE_AREAS,
  boardFrom,
  carLeft,
  expectedRiders,
  leavingLabel,
  rideAreas,
  rideMeetings,
  ridesFor,
  unsignedRiders,
  type BusKind,
  type Car,
  type Ride,
} from "@/lib/rides";
import { getSettings } from "@/lib/settings";
import { minutesOf } from "@/lib/timeutil";

export const metadata: Metadata = { title: "Rides" };

/** "Leaving now" keeps ringing the passengers for most of a minute after the tap (ride-calls.ts). */
export const maxDuration = 60;

const BUSES = Object.keys(BUS_ROUTES) as BusKind[];

const hhmm = (x: number) => `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;

/** Leaving times to pick from: every 15 minutes from the start until 2 hours after the end, without those a car would be off the list for. */
function leaveTimes(m: Meeting, current: string | null) {
  const times: string[] = [];
  for (let x = Math.ceil(minutesOf(m.start_time) / 15) * 15; x <= Math.min(minutesOf(m.end_time) + 120, 23 * 60 + 45); x += 15) times.push(hhmm(x));
  if (current && !times.includes(current)) times.push(current);
  return times.filter((t) => !carLeft(m, { leave_time: t, left_at: null })).sort();
}

function MeetingId({ m }: { m: Meeting }) {
  return <input type="hidden" name="meeting_id" value={m.id} />;
}

const names = (rides: Ride[]) => rides.map((r) => r.name).join(", ");

/** Who a driver can invite, and who they already did. */
type Invites = { people: Invitable[]; invited: number[] };

function DriverForm({ m, current, invites }: { m: Meeting; current?: Ride; invites: Invites }) {
  const areas = current ? rideAreas(current) : [];
  return (
    <ActionForm action={driveRide} className="space-y-3 rounded-xl bg-slate-50 p-3">
      <MeetingId m={m} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Free seats">
          <select name="seats" defaultValue={current?.seats ?? 3} className="input">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Leaving">
          <select name="leave" defaultValue={current?.leave_time ?? ""} className="input">
            <option value="">When the workshop closes</option>
            {leaveTimes(m, current?.leave_time ?? null).map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <fieldset>
        <legend className="label">Areas you can take students to</legend>
        <div className="flex flex-wrap gap-2">
          {RIDE_AREAS.map((a) => (
            <label key={a} className={CHIP_CLASS}>
              <input type="checkbox" name="area" value={a} defaultChecked={areas.includes(a)} className="size-4 accent-brand-600" />
              {a}
            </label>
          ))}
        </div>
      </fieldset>
      <InvitePicker people={invites.people} teams={current?.invite_teams?.split("|") ?? []} invited={invites.invited} />
      <SubmitButton pendingText="Saving…">{current ? "Save" : "I'm driving"}</SubmitButton>
    </ActionForm>
  );
}

/** One car as a line: who, when, where to, seats. */
function CarLine({ car }: { car: Car }) {
  return (
    <div className="min-w-0">
      <div className="font-medium">
        {car.driver.name} {car.driver.role === "mentor" && <Badge tone="purple">Mentor</Badge>}
      </div>
      <div className="text-xs text-slate-500">
        Leaving {leavingLabel(car.driver.leave_time)} · {rideAreas(car.driver).join(", ")}
      </div>
    </div>
  );
}

function JoinCar({ m, driverId, label = "Join" }: { m: Meeting; driverId: number; label?: string }) {
  return (
    <ActionForm action={rideWith} className="shrink-0 text-right">
      <MeetingId m={m} />
      <input type="hidden" name="driver_id" value={driverId} />
      <SubmitButton className="btn btn-primary btn-sm" pendingText="…">
        {label}
      </SubmitButton>
    </ActionForm>
  );
}

function CancelRide({ m, label, confirm }: { m: Meeting; label: string; confirm?: string }) {
  return (
    <ActionForm action={cancelRide}>
      <MeetingId m={m} />
      {confirm ? (
        <ConfirmButton message={confirm} className="btn btn-secondary btn-sm">
          {label}
        </ConfirmButton>
      ) : (
        <SubmitButton className="btn btn-secondary btn-sm" pendingText="…">
          {label}
        </SubmitButton>
      )}
    </ActionForm>
  );
}

/** Every way home a student can pick. */
function Choices({ m, cars, mine, busTimes, invites }: { m: Meeting; cars: Car[]; mine: Ride | undefined; busTimes: Record<BusKind, string>; invites: Invites }) {
  const open = cars.filter((c) => c.free > 0 && c.driver.user_id !== mine?.user_id && !(mine?.kind === "passenger" && mine.driver_id === c.driver.user_id));
  return (
    <div className="space-y-5">
      <section>
        <h3 className="text-sm font-semibold text-slate-900">Ride with a driver</h3>
        {open.length ? (
          <ul className="mt-1 divide-y divide-slate-100">
            {open.map((c) => (
              <li key={c.driver.user_id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <CarLine car={c} />
                  <div className="mb-1.5 text-xs text-slate-500">
                    {c.free} of {c.driver.seats} seats free
                  </div>
                  <CarPeople driver={c.driver} passengers={c.passengers} compact />
                </div>
                <JoinCar m={m} driverId={c.driver.user_id} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-slate-500">No free seats yet. Join the waiting list for your area and you&apos;ll get a message when a driver going there signs up.</p>
        )}
      </section>
      <section>
        <h3 className="text-sm font-semibold text-slate-900">Take the bus</h3>
        <div className="mt-1 flex flex-wrap gap-2">
          {BUSES.filter((b) => mine?.kind !== b).map((b) => (
            <ActionForm key={b} action={takeBus}>
              <MeetingId m={m} />
              <input type="hidden" name="bus" value={b} />
              <SubmitButton className="btn btn-secondary btn-sm" pendingText="…">
                {BUS_ROUTES[b]}
              </SubmitButton>
            </ActionForm>
          ))}
        </div>
        <p className="mt-1 text-xs text-slate-500">
          No need to say when you&apos;re leaving. If you&apos;re still checked in, you&apos;ll get a reminder at {busTimes.bus_1} for route 1 and{" "}
          {busTimes.bus_70} for route 70.
        </p>
      </section>
      <section>
        <h3 className="text-sm font-semibold text-slate-900">Waiting list</h3>
        <ActionForm action={waitForRide} className="mt-1">
          <MeetingId m={m} />
          <div className="flex gap-2">
            <select name="area" required defaultValue={mine?.kind === "waiting" ? (mine.area ?? "") : ""} className="input" aria-label="Your area">
              <option value="" disabled>
                Your area…
              </option>
              {RIDE_AREAS.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
            <SubmitButton className="btn btn-secondary shrink-0" pendingText="…">
              Join the list
            </SubmitButton>
          </div>
        </ActionForm>
      </section>
      {mine?.kind !== "driver" && (
        <section>
          <h3 className="text-sm font-semibold text-slate-900">I&apos;m driving</h3>
          <div className="mt-1">
            <Reveal label="Offer seats in my car">
              <DriverForm m={m} invites={invites} />
            </Reveal>
          </div>
        </section>
      )}
    </div>
  );
}

export default async function RidesPage({ searchParams }: PageProps<"/rides">) {
  const user = await requireViewer();
  /** The Info center looks at who drives whom, without signing up for anything. */
  const info = user.role === "info";
  const { m: wanted } = await searchParams;
  const { me, seesAll: staff, invited, sees } = await meetingAccess(user.id);
  const lead = user.role === "member" && !!me?.subteam_lead;
  const signedUp = new Set((await all<{ meeting_id: number }>("SELECT meeting_id FROM rides WHERE user_id = ?", user.id)).map((r) => r.meeting_id));
  const withRides = await rideMeetings();
  const visits = user.role === "mentor" ? await visitsOfMentor(user.id, withRides) : null;
  /** Coming to a meeting: signed up, invited, or for a mentor at a weekly one, with a visit planned during it. */
  const coming = (x: Meeting) => signedUp.has(x.id) || (visits && isWeekly(x) ? sees(x) && visits.has(x.id) : invited(x));
  // Captains and lead mentors see every rides meeting, and the Info center every one that isn't closed. Everyone
  // else the ones they're coming to, and every open one: anyone can sign up for its rides.
  const meetings = withRides.filter((x) => (info ? !isClosed(x) : staff || !!x.open_to_all || coming(x)));

  if (meetings.length === 0) {
    return (
      <div className="mx-auto max-w-2xl">
        <PageHeader title="Rides home" />
        <Card>
          <Empty>
            No meetings with rides coming up.
            {!info && " When a captain turns on rides for a meeting, you'll sign up here for how you're getting home."}
          </Empty>
        </Card>
      </div>
    );
  }

  const m = meetings.find((x) => String(x.id) === wanted) ?? (info || staff ? undefined : meetings.find(coming)) ?? meetings[0];
  /** An open meeting they aren't expected at: they can sign up, but aren't asked to. */
  const guest = !!m.open_to_all && !coming(m);
  const rides = await ridesFor(m.id);
  const board = boardFrom(rides, await savedByDriver(m.id));
  /** Cars that already left are off the list. The people in one still see it as their own. */
  const cars = board.cars.filter((c) => !carLeft(m, c.driver));
  const mine = rides.find((r) => r.user_id === user.id);
  const myCar = mine?.kind === "driver" ? board.cars.find((c) => c.driver.user_id === user.id) : mine?.kind === "passenger" ? board.cars.find((c) => c.driver.user_id === mine.driver_id) : undefined;
  const gone = !!myCar && carLeft(m, myCar.driver);
  const { bus_1_reminder, bus_70_reminder } = await getSettings();
  const busTimes = { bus_1: bus_1_reminder, bus_70: bus_70_reminder };
  const declined = new Set(
    (await all<{ driver_id: number }>("SELECT driver_id FROM ride_offers WHERE meeting_id = ? AND passenger_id = ? AND declined_at IS NOT NULL", m.id, user.id)).map(
      (r) => r.driver_id,
    ),
  );
  const goingMyWay = mine?.kind === "waiting" ? cars.filter((c) => c.free > 0 && rideAreas(c.driver).includes(mine.area ?? "")) : [];
  const offers = goingMyWay.filter((c) => !declined.has(c.driver.user_id));
  // Captains and lead mentors see everyone without a ride; subteam leads their own subteam.
  const unsigned = staff || lead ? (await unsignedRiders(m)).filter((s) => staff || s.subteam === me?.subteam) : [];

  // For the driver's form: everyone expected at the meeting or already signed up.
  const signed = new Map(rides.map((r) => [r.user_id, r]));
  const about = (id: number) => {
    const r = signed.get(id);
    return !r ? "" : r.kind === "waiting" ? `Waiting for a ride to ${r.area}` : r.kind === "passenger" && r.driver_id === user.id ? "In your car" : "Has a ride";
  };
  const invites: Invites = {
    people: [...new Map([...(await expectedRiders(m)), ...rides.map((r) => ({ id: r.user_id, name: r.name }))].map((p) => [p.id, p.name]))]
      .filter(([id]) => id !== user.id)
      .map(([id, name]) => ({ id, name, detail: about(id) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    invited: mine?.kind === "driver" ? (await invitesOf(m.id, user.id)).filter((i) => !i.by_team).map((i) => i.user_id) : [],
  };
  // While a meeting is on, its drivers can say they're leaving, whichever meeting the page shows.
  const drivingAt = new Set((await all<{ meeting_id: number }>("SELECT meeting_id FROM rides WHERE user_id = ? AND kind = 'driver'", user.id)).map((r) => r.meeting_id));
  const leavingFrom = meetings.find((x) => drivingAt.has(x.id) && canCallNow(x));
  const callable = leavingFrom && boardFrom(leavingFrom.id === m.id ? rides : await ridesFor(leavingFrom.id)).cars.find((c) => c.driver.user_id === user.id);

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      {info && <AutoRefresh seconds={60} />}
      {leavingFrom && callable && <LeavingNow meeting={leavingFrom} driver={callable.driver} passengers={callable.passengers} />}
      {!info && <RideInvites userId={user.id} />}
      <PageHeader title="Rides home" subtitle={`${m.title} · ${fmtDate(m.date)} · ${m.start_time}–${m.end_time}`} />

      {meetings.length > 1 && (
        <nav className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0" aria-label="Meetings">
          {meetings.map((x) => (
            <Link
              key={x.id}
              href={`/rides?m=${x.id}`}
              aria-current={x.id === m.id ? "page" : undefined}
              className={`shrink-0 rounded-xl border px-3 py-2 text-sm ${x.id === m.id ? "border-brand-500 bg-brand-50 text-brand-800" : "border-slate-300 text-slate-700"}`}
            >
              <span className="block font-semibold">{relativeDay(x.date)}</span>
              <span className="block text-xs">
                {x.start_time}–{x.end_time}
                {!info && (signedUp.has(x.id) ? " · signed up" : x.open_to_all && !coming(x) ? " · open" : " · sign up")}
              </span>
            </Link>
          ))}
        </nav>
      )}

      {!info && (
      <Card title="Your ride home">
        {!mine ? (
          <>
            <p className="mb-4 text-sm text-slate-600">
              {!guest ? (
                "How are you getting home from this meeting? Pick one."
              ) : visits && isWeekly(m) ? (
                <>
                  You haven&apos;t planned a visit to this meeting. If you&apos;re coming, pick how you&apos;re getting home, and{" "}
                  <Link href={`/calendar?view=day&date=${m.date}`} className="link">
                    mark your visit
                  </Link>{" "}
                  so the team knows.
                </>
              ) : (
                "You're not required at this meeting, but it's open. If you're coming, pick how you're getting home."
              )}
            </p>
            <Choices m={m} cars={cars} mine={mine} busTimes={busTimes} invites={invites} />
          </>
        ) : (
          <div className="space-y-3">
            {mine.kind === "driver" && myCar && gone && (
              <>
                <div>
                  <div className="font-semibold">{mine.left_at ? `You left at ${fmtTime(mine.left_at)}` : "Your car is off the list"}</div>
                  <div className="text-sm text-slate-600">
                    {mine.left_at
                      ? "Your car is off the list. Tapped it by mistake? Put your car back, and check in again."
                      : `You were leaving at ${mine.leave_time}, more than 15 minutes ago. Still here? Put your car back with a new time.`}
                  </div>
                </div>
                {myCar.passengers.length > 0 && <CarPeople driver={myCar.driver} passengers={myCar.passengers} me={user.id} />}
                <Reveal label="Put my car back">
                  <DriverForm m={m} current={mine} invites={invites} />
                </Reveal>
              </>
            )}
            {mine.kind === "driver" && myCar && !gone && (
              <>
                <div>
                  <div className="font-semibold">You&apos;re driving, leaving {leavingLabel(mine.leave_time)}</div>
                  <div className="text-sm text-slate-600">
                    To {rideAreas(mine).join(", ")} · {myCar.passengers.length} of {mine.seats} seats taken
                    {myCar.saved > 0 && `, ${myCar.saved} saved for people you invited`}
                  </div>
                </div>
                <CarPeople driver={myCar.driver} passengers={myCar.passengers} me={user.id} />
                {myCar.passengers.length === 0 && <p className="text-sm text-slate-500">Nobody has joined yet.</p>}
                <DriverInvites meetingId={m.id} driverId={user.id} teams={mine.invite_teams?.split("|") ?? []} />
                <div className="flex flex-wrap gap-2">
                  <Reveal label="Edit or invite people">
                    <DriverForm m={m} current={mine} invites={invites} />
                  </Reveal>
                  <CancelRide
                    m={m}
                    label="Not driving"
                    confirm={myCar.passengers.length ? `${names(myCar.passengers)} will need another ride. They'll get a message. Stop driving?` : undefined}
                  />
                </div>
              </>
            )}
            {mine.kind === "passenger" && myCar && (
              <>
                <div>
                  <div className="font-semibold">Riding with {myCar.driver.name}</div>
                  <div className="text-sm text-slate-600">
                    {!gone
                      ? `Leaving ${leavingLabel(myCar.driver.leave_time)} · to ${rideAreas(myCar.driver).join(", ")}`
                      : myCar.driver.left_at
                        ? `${firstName(myCar.driver.name)} tapped "Leaving now" at ${fmtTime(myCar.driver.left_at)}. Go to the main hallway.`
                        : `${firstName(myCar.driver.name)} was leaving at ${myCar.driver.leave_time}, so the car is off the list.`}
                  </div>
                </div>
                <CarPeople driver={myCar.driver} passengers={myCar.passengers} me={user.id} />
                <p className="text-xs text-slate-500">
                  {gone
                    ? "Missed it? Tap Change to pick another way home."
                    : `You'll get a reminder 30 minutes before you leave, and your phone rings when ${firstName(myCar.driver.name)} taps "Leaving now". Answering "I'm coming" checks you out.`}
                </p>
              </>
            )}
            {mine.kind === "waiting" && (
              <>
                <div className="font-semibold">On the waiting list for {mine.area}</div>
                {offers.length ? (
                  <ul className="divide-y divide-slate-100 rounded-xl border border-brand-200 bg-brand-50/50 px-3">
                    {offers.map((c) => (
                      <li key={c.driver.user_id} className="py-2.5">
                        <CarLine car={c} />
                        <div className="mt-1.5">
                          <CarPeople driver={c.driver} passengers={c.passengers} compact />
                        </div>
                        <div className="mt-2 flex items-start gap-2">
                          <JoinCar m={m} driverId={c.driver.user_id} label="Ride with them" />
                          <ActionForm action={declineOffer}>
                            <MeetingId m={m} />
                            <input type="hidden" name="driver_id" value={c.driver.user_id} />
                            <SubmitButton className="btn btn-ghost btn-sm" pendingText="…">
                              No thanks
                            </SubmitButton>
                          </ActionForm>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-slate-600">
                    No {goingMyWay.length ? "other " : ""}driver going there has a free seat yet. You&apos;ll get a message when one signs up.
                  </p>
                )}
              </>
            )}
            {(mine.kind === "bus_1" || mine.kind === "bus_70") && (
              <div>
                <div className="font-semibold">{BUS_ROUTES[mine.kind]}</div>
                <div className="text-sm text-slate-600">If you&apos;re still checked in at {busTimes[mine.kind]}, you&apos;ll get a reminder to go.</div>
              </div>
            )}

            {mine.kind !== "driver" && (
              <div className="flex flex-wrap gap-2">
                <Reveal label="Change">
                  <div className="w-full rounded-xl border border-slate-200 p-3">
                    <Choices m={m} cars={cars} mine={mine} busTimes={busTimes} invites={invites} />
                  </div>
                </Reveal>
                <CancelRide m={m} label={mine.kind === "passenger" ? "Leave this car" : mine.kind === "waiting" ? "Leave the list" : "Undo"} />
              </div>
            )}
          </div>
        )}
      </Card>
      )}

      {unsigned.length > 0 && (
        <Card title={`Not signed up yet (${unsigned.length})`}>
          <ul className="flex flex-wrap gap-2">
            {unsigned.map((s) => (
              <li key={s.id}>
                <Badge tone="yellow">
                  {s.name}
                  {s.role === "mentor" ? " (mentor)" : ""}
                  {staff && s.subteam ? ` · ${s.subteam}` : ""}
                </Badge>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title={`Cars (${cars.length})`}>
        {cars.length === 0 ? (
          <Empty>{board.cars.length ? "Every car has left." : "No drivers yet."}</Empty>
        ) : (
          <ul className="divide-y divide-slate-100">
            {cars.map((c) => (
              <li key={c.driver.user_id} className="py-3">
                <div className="flex items-start justify-between gap-3">
                  <CarLine car={c} />
                  <span className="flex shrink-0 flex-wrap justify-end gap-1">
                    {c.saved > 0 && <Badge tone="yellow">{c.saved} saved</Badge>}
                    <Badge tone={c.free ? "green" : "gray"}>
                      {c.passengers.length}/{c.driver.seats} seats
                    </Badge>
                  </span>
                </div>
                <div className="mt-3">
                  <CarPeople driver={c.driver} passengers={c.passengers} me={user.id} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Buses">
        <ul className="space-y-2 text-sm">
          {BUSES.map((b) => (
            <li key={b}>
              <span className="font-medium">
                {BUS_ROUTES[b]} ({board.buses[b].length})
              </span>
              {!info && <span className="text-xs text-slate-500"> · reminder at {busTimes[b]}</span>}
              {board.buses[b].length > 0 && <div className="text-slate-700">{names(board.buses[b])}</div>}
            </li>
          ))}
        </ul>
      </Card>

      {board.waiting.length > 0 && (
        <Card title="Waiting for a ride">
          <ul className="space-y-2 text-sm">
            {board.waiting.map((w) => (
              <li key={w.area}>
                <span className="font-medium">
                  {w.area} ({w.people.length})
                </span>
                <div className="text-slate-700">{names(w.people)}</div>
              </li>
            ))}
          </ul>
        </Card>
      )}

    </div>
  );
}
