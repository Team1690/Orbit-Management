import type { Metadata } from "next";
import Link from "next/link";
import { cancelRide, declineOffer, driveRide, goOwnWay, rideWith, takeBus, waitForRide } from "@/actions/rides";
import { ActionForm, ConfirmButton, Reveal, SubmitButton } from "@/components/client";
import { CarIcon } from "@/components/icons";
import { Badge, CHIP_CLASS, Card, Empty, Field, PageHeader } from "@/components/ui";
import { inAudience, parseAudience } from "@/lib/audience";
import { isStaff, requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { fmtDate, relativeDay } from "@/lib/format";
import { type Meeting } from "@/lib/meetings";
import { getMember } from "@/lib/members";
import {
  BUS_ROUTES,
  RIDE_AREAS,
  boardFrom,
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
import { volunteeredMeetingIds } from "@/lib/volunteers";

export const metadata: Metadata = { title: "Rides" };

const BUSES = Object.keys(BUS_ROUTES) as BusKind[];

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const hhmm = (x: number) => `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;

/** Leaving times to pick from: every 15 minutes from the start until 2 hours after the end. */
function leaveTimes(m: Meeting, current: string | null) {
  const times: string[] = [];
  for (let x = Math.ceil(toMin(m.start_time) / 15) * 15; x <= Math.min(toMin(m.end_time) + 120, 23 * 60 + 45); x += 15) times.push(hhmm(x));
  if (current && !times.includes(current)) times.push(current);
  return times.sort();
}

function MeetingId({ m }: { m: Meeting }) {
  return <input type="hidden" name="meeting_id" value={m.id} />;
}

const names = (rides: Ride[]) => rides.map((r) => r.name).join(", ");

function DriverForm({ m, current, mentor }: { m: Meeting; current?: Ride; mentor?: boolean }) {
  const areas = current ? rideAreas(current) : [];
  return (
    <ActionForm action={driveRide} className="space-y-3 rounded-xl bg-slate-50 p-3">
      <MeetingId m={m} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={mentor ? "Seats for students" : "Free seats"}>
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
function Choices({ m, cars, mine, busTimes }: { m: Meeting; cars: Car[]; mine: Ride | undefined; busTimes: Record<BusKind, string> }) {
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
                  <div className="text-xs text-slate-500">
                    {c.free} of {c.driver.seats} seats free
                  </div>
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
              <DriverForm m={m} />
            </Reveal>
          </div>
        </section>
      )}
      {mine?.kind !== "own" && (
        <section>
          <h3 className="text-sm font-semibold text-slate-900">Another way</h3>
          <ActionForm action={goOwnWay} className="mt-1">
            <MeetingId m={m} />
            <SubmitButton className="btn btn-secondary btn-sm" pendingText="…">
              Getting home on my own
            </SubmitButton>
            <span className="mt-1 block text-xs text-slate-500">A parent picking you up, walking…</span>
          </ActionForm>
        </section>
      )}
    </div>
  );
}

export default async function RidesPage({ searchParams }: PageProps<"/rides">) {
  const user = await requireUser();
  const { m: wanted } = await searchParams;
  const me = await getMember(user.id);
  const student = user.role !== "mentor";
  const staff = isStaff(user);
  const lead = user.role === "member" && !!me?.subteam_lead;
  const volunteered = await volunteeredMeetingIds(user.id);
  // Mentors (who can drive) and captains see every rides meeting; members the ones they're invited to or open ones.
  const meetings = (await rideMeetings()).filter(
    (x) => !student || user.role === "captain" || !!x.open_to_all || volunteered.has(x.id) || (!!me && inAudience(parseAudience(x.audience), me)),
  );

  if (meetings.length === 0) {
    return (
      <div className="mx-auto max-w-2xl">
        <PageHeader title="Rides home" />
        <Card>
          <Empty>
            No meetings with rides coming up. When a captain turns on rides for a meeting, you&apos;ll sign up here for how you&apos;re getting home.
          </Empty>
        </Card>
      </div>
    );
  }

  const m = meetings.find((x) => String(x.id) === wanted) ?? meetings[0];
  const rides = await ridesFor(m.id);
  const board = boardFrom(rides);
  const mine = rides.find((r) => r.user_id === user.id);
  const myCar = mine?.kind === "driver" ? board.cars.find((c) => c.driver.user_id === user.id) : mine?.kind === "passenger" ? board.cars.find((c) => c.driver.user_id === mine.driver_id) : undefined;
  const { bus_1_reminder, bus_70_reminder } = await getSettings();
  const busTimes = { bus_1: bus_1_reminder, bus_70: bus_70_reminder };
  const signedUp = new Set((await all<{ meeting_id: number }>("SELECT meeting_id FROM rides WHERE user_id = ?", user.id)).map((r) => r.meeting_id));
  const declined = new Set(
    (await all<{ driver_id: number }>("SELECT driver_id FROM ride_offers WHERE meeting_id = ? AND passenger_id = ? AND declined_at IS NOT NULL", m.id, user.id)).map(
      (r) => r.driver_id,
    ),
  );
  const goingMyWay = mine?.kind === "waiting" ? board.cars.filter((c) => c.free > 0 && rideAreas(c.driver).includes(mine.area ?? "")) : [];
  const offers = goingMyWay.filter((c) => !declined.has(c.driver.user_id));
  // Captains and lead mentors see everyone without a ride; subteam leads their own subteam.
  const unsigned = staff || lead ? (await unsignedRiders(m)).filter((s) => staff || s.subteam === me?.subteam) : [];

  return (
    <div className="mx-auto max-w-2xl space-y-4">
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
                {student && (signedUp.has(x.id) ? " · signed up" : " · sign up")}
              </span>
            </Link>
          ))}
        </nav>
      )}

      {student ? (
        <Card title="Your ride home">
          {!mine ? (
            <>
              <p className="mb-4 text-sm text-slate-600">How are you getting home from this meeting? Pick one.</p>
              <Choices m={m} cars={board.cars} mine={mine} busTimes={busTimes} />
            </>
          ) : (
            <div className="space-y-3">
              {mine.kind === "driver" && myCar && (
                <>
                  <div className="flex items-start gap-3">
                    <CarIcon className="mt-0.5 shrink-0 text-brand-600" />
                    <div>
                      <div className="font-semibold">You&apos;re driving, leaving {leavingLabel(mine.leave_time)}</div>
                      <div className="text-sm text-slate-600">
                        To {rideAreas(mine).join(", ")} · {myCar.passengers.length} of {mine.seats} seats taken
                      </div>
                      <div className="mt-1 text-sm">{myCar.passengers.length ? `With you: ${names(myCar.passengers)}` : "Nobody has joined yet."}</div>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Reveal label="Edit">
                      <DriverForm m={m} current={mine} />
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
                <div className="flex items-start gap-3">
                  <CarIcon className="mt-0.5 shrink-0 text-brand-600" />
                  <div>
                    <div className="font-semibold">Riding with {myCar.driver.name}</div>
                    <div className="text-sm text-slate-600">
                      Leaving {leavingLabel(myCar.driver.leave_time)} · to {rideAreas(myCar.driver).join(", ")}
                    </div>
                    {myCar.passengers.length > 1 && (
                      <div className="mt-1 text-sm">Also in the car: {names(myCar.passengers.filter((p) => p.user_id !== user.id))}</div>
                    )}
                    <div className="mt-1 text-xs text-slate-500">You&apos;ll get a reminder 30 minutes before you leave.</div>
                  </div>
                </div>
              )}
              {mine.kind === "waiting" && (
                <>
                  <div className="font-semibold">On the waiting list for {mine.area}</div>
                  {offers.length ? (
                    <ul className="divide-y divide-slate-100 rounded-xl border border-brand-200 bg-brand-50/50 px-3">
                      {offers.map((c) => (
                        <li key={c.driver.user_id} className="py-2.5">
                          <CarLine car={c} />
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
              {mine.kind === "own" && <div className="font-semibold">Getting home on your own</div>}

              {mine.kind !== "driver" && (
                <div className="flex flex-wrap gap-2">
                  <Reveal label="Change">
                    <div className="w-full rounded-xl border border-slate-200 p-3">
                      <Choices m={m} cars={board.cars} mine={mine} busTimes={busTimes} />
                    </div>
                  </Reveal>
                  <CancelRide m={m} label={mine.kind === "passenger" ? "Leave this car" : mine.kind === "waiting" ? "Leave the list" : "Undo"} />
                </div>
              )}
            </div>
          )}
        </Card>
      ) : (
        <Card title="Drive students home">
          {mine?.kind === "driver" && myCar ? (
            <div className="space-y-3">
              <div>
                <div className="font-semibold">You&apos;re driving, leaving {leavingLabel(mine.leave_time)}</div>
                <div className="text-sm text-slate-600">
                  To {rideAreas(mine).join(", ")} · {myCar.passengers.length} of {mine.seats} seats taken
                </div>
                <div className="mt-1 text-sm">{myCar.passengers.length ? `With you: ${names(myCar.passengers)}` : "Nobody has joined yet."}</div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Reveal label="Edit">
                  <DriverForm m={m} current={mine} mentor />
                </Reveal>
                <CancelRide
                  m={m}
                  label="Not driving"
                  confirm={myCar.passengers.length ? `${names(myCar.passengers)} will need another ride. They'll get a message. Stop driving?` : undefined}
                />
              </div>
            </div>
          ) : (
            <>
              <p className="mb-3 text-sm text-slate-600">Driving students home? Say how many you can take and where; they can join your car here.</p>
              <Reveal label="Offer a ride">
                <DriverForm m={m} mentor />
              </Reveal>
            </>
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
                  {staff && s.subteam ? ` · ${s.subteam}` : ""}
                </Badge>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title={`Cars (${board.cars.length})`}>
        {board.cars.length === 0 ? (
          <Empty>No drivers yet.</Empty>
        ) : (
          <ul className="divide-y divide-slate-100">
            {board.cars.map((c) => (
              <li key={c.driver.user_id} className="py-3">
                <div className="flex items-start justify-between gap-3">
                  <CarLine car={c} />
                  <Badge tone={c.free ? "green" : "gray"}>
                    {c.passengers.length}/{c.driver.seats} seats
                  </Badge>
                </div>
                <div className="mt-1 text-sm text-slate-700">{c.passengers.length ? names(c.passengers) : <span className="text-slate-400">Nobody yet</span>}</div>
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
              <span className="text-xs text-slate-500"> · reminder at {busTimes[b]}</span>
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

      {board.own.length > 0 && (
        <Card title={`On their own (${board.own.length})`}>
          <p className="text-sm text-slate-700">{names(board.own)}</p>
        </Card>
      )}
    </div>
  );
}
