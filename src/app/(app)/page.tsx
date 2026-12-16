import Link from "next/link";
import { deleteMyVisit, updateMyVisit } from "@/actions/mentors";
import { askToLeave, cancelLeaveRequest, checkOutSelf, mentorCheckIn } from "@/actions/presence";
import { volunteer } from "@/actions/volunteers";
import { AutoRefresh, SubmitButton } from "@/components/client";
import { CarIcon, MentorIcon, ScanIcon, UserIcon } from "@/components/icons";
import { InstallPrompt } from "@/components/install-prompt";
import { SubteamNextMeeting } from "@/components/subteam-next-meeting";
import { ReminderPrompt } from "@/components/push-toggle";
import { AttendanceBadge, Avatar, Badge, Banner, Card, Empty, RsvpBadge, Stat } from "@/components/ui";
import { VisitRow } from "@/components/visit-row";
import { computeAttendance, summarize, summaryFor } from "@/lib/attendance";
import { canCheckOutSelf, requireUser } from "@/lib/auth";
import { firstName, fmtDate, fmtDay, fmtDuration, fmtHours, fmtTime, pct, relativeDay } from "@/lib/format";
import { audienceLabel, inAudience, parseAudience } from "@/lib/audience";
import { meetingWindow, meetingsBetween, openRsvpMeetings, rsvpDeadline, rsvpsFor, type Meeting } from "@/lib/meetings";
import { getMember } from "@/lib/members";
import { mentorPlan } from "@/lib/mentors";
import { currentPeriod, thisWeek, today } from "@/lib/periods";
import { vapidPublicKey } from "@/lib/push";
import { getSettings, tz } from "@/lib/settings";
import { runTick } from "@/lib/tick";
import { requestsFor, slotLabel, volunteeredMeetingIds } from "@/lib/volunteers";
import { boardFrom, rideMeetings, rideSummary, ridesFor } from "@/lib/rides";
import { addDays, localParts } from "@/lib/timeutil";
import { memberCheckoutFrom, openVisit, recentVisits, userHours } from "@/lib/visits";
import { RsvpCard } from "./rsvp-card";

const FLASH = {
  ok: { tone: "green", text: "You're checked in. Have a great meeting!" },
  already: { tone: "blue", text: "You were already checked in." },
  expired: { tone: "yellow", text: "That code has expired. Scan the code on the screen again." },
} as const;

export default async function HomePage({ searchParams }: PageProps<"/">) {
  const user = await requireUser();
  await runTick();
  const { ci } = await searchParams;
  const flash = typeof ci === "string" && ci in FLASH ? FLASH[ci as keyof typeof FLASH] : null;

  const visit = await openVisit(user.id);
  // Members check themselves out once the meeting has been over for a while; before that, they ask to be excused.
  const checkoutFrom = visit && !canCheckOutSelf(user) ? await memberCheckoutFrom(visit) : null;
  const canCheckOut = !!visit && (!checkoutFrom || checkoutFrom <= new Date());
  const period = await currentPeriod();
  const week = thisWeek();
  const periodHours = await userHours(user.id, period.from, period.to);
  const weekHours = await userHours(user.id, week.from, week.to);
  const summary = summaryFor(await summarize(await meetingsBetween(period.startDate, period.endDate, false), [user.id]), user.id);

  const { rsvp_close_hours } = await getSettings();
  const publicKey = await vapidPublicKey();
  const me = await getMember(user.id);
  const volunteered = await volunteeredMeetingIds(user.id);
  /** Meetings this member is expected at (the whole team, one of their teams, picked by name, or volunteered). */
  const forMe = (m: Meeting) => !!me && (volunteered.has(m.id) || inAudience(parseAudience(m.audience), me));
  const volunteerRequests = me ? await requestsFor(me) : [];
  const rsvpMeetings = (await openRsvpMeetings()).filter(forMe);
  const myRsvps = new Map((await rsvpsFor(rsvpMeetings.map((m) => m.id))).filter((r) => r.user_id === user.id).map((r) => [r.meeting_id, r]));

  const t = today();
  // Captains and lead mentors see every upcoming meeting; everyone else only the ones they're expected at.
  const seesAll = user.role === "captain" || (user.role === "mentor" && !!me?.lead_mentor);
  const upcoming = (await meetingsBetween(t, addDays(t, 13), false))
    .filter((m) => (seesAll || forMe(m) || !!m.open_to_all) && meetingWindow(m).end > new Date())
    .slice(0, seesAll ? 10 : 6);
  const upcomingRsvps = new Map((await rsvpsFor(upcoming.map((m) => m.id))).filter((r) => r.user_id === user.id).map((r) => [r.meeting_id, r]));

  /** Open meetings in the next two weeks that this person isn't expected at: welcome, not required. */
  const openToMe = (await meetingsBetween(t, addDays(t, 13), false)).filter(
    (m) => !!m.open_to_all && !forMe(m) && meetingWindow(m).start > new Date() && !volunteerRequests.some((r) => r.meeting.id === m.id),
  );

  const past = (await meetingsBetween(addDays(t, -30), t, false))
    .filter((m) => forMe(m) && meetingWindow(m).end <= new Date())
    .reverse()
    .slice(0, 6);
  const pastAttendance = await computeAttendance(past, [user.id]);
  const visits = await recentVisits(user.id, 5);

  const mentor = user.role === "mentor";
  // Today's meeting with rides home: how this student is getting home (not asked of those who can't come).
  const rideMeeting = mentor ? undefined : (await rideMeetings()).find((m) => m.date === t && (user.role === "captain" || forMe(m) || !!m.open_to_all));
  const rideNotComing = rideMeeting ? (await rsvpsFor([rideMeeting.id])).some((r) => r.user_id === user.id && r.response === "no") : true;
  const rides = rideMeeting && !rideNotComing ? await ridesFor(rideMeeting.id) : [];
  const myRide = rideSummary(
    rides.find((r) => r.user_id === user.id),
    boardFrom(rides).cars,
  );
  const plan = await mentorPlan(t, 7);
  const mentorsToday = plan[0].entries.filter((e) => !e.skipped && e.mentorId !== user.id);
  const myVisits = plan.flatMap((d) => d.entries.filter((e) => e.mentorId === user.id).map((e) => ({ date: d.date, ...e })));

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      {flash && <Banner tone={flash.tone}>{flash.text}</Banner>}

      <div className="flex items-end justify-between gap-3">
        <div>
          <p className="text-sm text-slate-500">{fmtDate(t)}</p>
          <h1 className="text-2xl font-bold tracking-tight">Hi, {firstName(user.name)}</h1>
        </div>
        {/* Captains have no Profile tab on phones: their details, notifications and planned absences are here. */}
        {user.role === "captain" && (
          <Link href="/profile" className="btn btn-secondary btn-sm">
            <UserIcon width={16} height={16} /> My profile
          </Link>
        )}
      </div>

      {visit ? (
        <div className="card card-pad flex items-center gap-4 border-emerald-200 bg-emerald-50">
          <span className="relative flex size-3 shrink-0">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex size-3 rounded-full bg-emerald-500" />
          </span>
          <div className="flex-1">
            <div className="font-semibold text-emerald-900">You&apos;re at school</div>
            <div className="text-sm text-emerald-800">
              Since {fmtTime(visit.check_in)} · {fmtDuration(Date.now() - Date.parse(visit.check_in))}
            </div>
          </div>
          {canCheckOut ? (
            <form action={checkOutSelf}>
              <SubmitButton className="btn btn-secondary" pendingText="…">
                Check out
              </SubmitButton>
            </form>
          ) : visit.excuse_requested_at ? (
            <div className="flex shrink-0 flex-col items-end text-right text-xs text-emerald-800">
              {/* Picks up the OK without a manual reload. */}
              <AutoRefresh seconds={20} />
              <span className="font-semibold text-emerald-900">Asked to leave · {fmtTime(visit.excuse_requested_at)}</span>
              <span>Waiting for an OK</span>
              <form action={cancelLeaveRequest}>
                <SubmitButton className="mt-1 font-medium underline" pendingText="…">
                  Cancel
                </SubmitButton>
              </form>
            </div>
          ) : (
            <div className="flex shrink-0 flex-col items-end gap-1 text-right">
              <form action={askToLeave}>
                <SubmitButton className="btn btn-secondary" pendingText="…">
                  Ask to be excused
                </SubmitButton>
              </form>
              {checkoutFrom && <span className="text-[11px] text-emerald-800">or check out yourself from {fmtTime(checkoutFrom)}</span>}
            </div>
          )}
        </div>
      ) : mentor ? (
        <div className="card card-pad flex items-center gap-4">
          <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-brand-600 text-white">
            <MentorIcon width={26} height={26} />
          </span>
          <div className="flex-1">
            <div className="font-semibold">Check in</div>
            <div className="text-sm text-slate-500">Mentors check in with one tap, no QR code needed.</div>
          </div>
          <form action={mentorCheckIn}>
            <SubmitButton className="btn btn-primary" pendingText="…">
              I&apos;m here
            </SubmitButton>
          </form>
        </div>
      ) : (
        <Link href="/scan" className="card card-pad flex items-center gap-4 transition hover:border-brand-300">
          <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-brand-600 text-white">
            <ScanIcon width={26} height={26} />
          </span>
          <div className="flex-1">
            <div className="font-semibold">Check in</div>
            <div className="text-sm text-slate-500">Scan the QR code shown on the meeting slide.</div>
          </div>
          <span className="btn btn-primary">Scan</span>
        </Link>
      )}

      <InstallPrompt />

      {rideMeeting && !rideNotComing && (
        <Link
          href={`/rides?m=${rideMeeting.id}`}
          className={`card card-pad flex items-center gap-4 transition hover:border-brand-300 ${myRide ? "" : "border-amber-300 bg-amber-50"}`}
        >
          <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-brand-600 text-white">
            <CarIcon width={26} height={26} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="font-semibold">{myRide ? "Your ride home" : "How are you getting home today?"}</div>
            <div className="text-sm text-slate-600">{myRide ?? "Sign up for a ride, a bus or the waiting list for your area."}</div>
          </div>
          <span className={myRide ? "btn btn-secondary" : "btn btn-primary"}>{myRide ? "Rides" : "Sign up"}</span>
        </Link>
      )}

      {mentor && (
        <Card
          title="My visits this week"
          actions={
            <Link href="/mentors" className="link text-sm">
              Change
            </Link>
          }
        >
          {myVisits.length === 0 ? (
            <Empty>
              Nothing planned. <Link href="/mentors" className="link">Add your weekly times</Link> so the team knows when you&apos;re coming.
            </Empty>
          ) : (
            <ul className="divide-y divide-slate-100">
              {myVisits.map((v) => (
                <li key={`${v.date}-${v.kind}-${v.slotId ?? v.changeId}`} className="flex items-center justify-between py-2.5 text-sm">
                  <span className={v.skipped ? "text-slate-400 line-through" : ""}>
                    {relativeDay(v.date)} · {v.start}–{v.end}
                  </span>
                  {v.skipped ? <Badge tone="red">Can&apos;t come</Badge> : v.kind === "extra" ? <Badge tone="blue">Extra visit</Badge> : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {/* Mentors see who on their subteam is coming to the next meeting (no full dashboard). */}
      {mentor && me?.subteams.map((st) => <SubteamNextMeeting key={st} subteam={st} title={`${st} · next meeting`} />)}

      {!mentor && mentorsToday.length > 0 && (
        <Card
          title="Mentors coming today"
          actions={
            <Link href="/mentors" className="link text-sm">
              All
            </Link>
          }
        >
          <ul className="space-y-2">
            {mentorsToday.map((e) => (
              <li key={`${e.kind}-${e.slotId ?? e.changeId}`} className="flex items-center gap-3 text-sm">
                <Avatar name={e.name} size={30} />
                <span className="flex-1">
                  <span className="font-medium">{e.name}</span>
                  {e.note && <span className="block text-xs text-slate-500">{e.note}</span>}
                </span>
                <span className="text-slate-600 tabular-nums">
                  {e.start}–{e.end}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {openToMe.length > 0 && (
        <Card title="Open to everyone" className="border-emerald-200">
          <ul className="divide-y divide-slate-100">
            {openToMe.map((m) => {
              const { start, end } = meetingWindow(m);
              return (
                <li key={m.id} className="py-2.5 text-sm first:pt-0 last:pb-0">
                  <div>
                    <span className="font-semibold text-slate-900">{m.title}</span>
                    <span className="text-slate-500">
                      {" "}
                      · {relativeDay(m.date)} {fmtTime(start)}–{fmtTime(end)}
                    </span>
                  </div>
                  {m.notes && <p className="mt-0.5 text-slate-600">{m.notes}</p>}
                  <p className="mt-0.5 text-xs text-slate-500">You&apos;re not required, but you&apos;re welcome to come.</p>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      {volunteerRequests.map(({ meeting: m, open }) => {
        const { start, end } = meetingWindow(m);
        return (
          <Card key={`vol-${m.id}`} title="Volunteers needed" className="border-violet-200">
            <div className="text-sm">
              <span className="font-semibold text-slate-900">{m.title}</span>
              <span className="text-slate-500">
                {" "}
                · {relativeDay(m.date)} {fmtTime(start)}–{fmtTime(end)}
              </span>
            </div>
            {m.notes && <p className="mt-1 text-sm text-slate-600">{m.notes}</p>}
            <p className="mt-2 text-xs text-slate-500">
              {open.map(({ slot, left }) => `${slotLabel(slot.team)}: ${left} of ${slot.wanted} spot${slot.wanted === 1 ? "" : "s"} open`).join(" · ")}
            </p>
            <form action={volunteer} className="mt-3">
              <input type="hidden" name="meeting_id" value={m.id} />
              <SubmitButton className="btn btn-primary w-full" pendingText="…">
                I&apos;ll volunteer
              </SubmitButton>
            </form>
          </Card>
        );
      })}

      {!mentor && rsvpMeetings.map((m) => {
        const { start, end } = meetingWindow(m);
        const r = myRsvps.get(m.id);
        const deadline = rsvpDeadline(m, rsvp_close_hours);
        return (
          <RsvpCard
            key={m.id}
            meetingId={m.id}
            title={m.title}
            when={`${relativeDay(m.date)} · ${fmtTime(start)}–${fmtTime(end)}`}
            current={r?.response ?? null}
            currentNote={r?.note ?? null}
            currentLateBy={r?.late_by_min ?? null}
            currentLeavingEarly={r?.leaving_early ?? null}
            answerBy={deadline ? `${relativeDay(localParts(deadline, tz()).date)} ${fmtTime(deadline)}` : null}
            closed={!!deadline && deadline <= new Date()}
          />
        );
      })}

      {/* Disappears once reminders are on for this device; Profile keeps the switch. */}
      {!mentor && <ReminderPrompt publicKey={publicKey} />}

      <div className={`grid gap-3 ${mentor ? "grid-cols-2" : "grid-cols-3"}`}>
        <Stat label="This week" value={fmtHours(weekHours.ms)} hint="hours" />
        <Stat label="Season" value={fmtHours(periodHours.ms)} hint={`hours · ${period.label}`} />
        {!mentor && (
          <Stat
            label="Attendance"
            value={pct(summary.rate)}
            hint={`${summary.meetings} meetings`}
            tone={summary.rate === null ? "default" : summary.rate >= 0.85 ? "good" : summary.rate >= 0.7 ? "warn" : "bad"}
          />
        )}
      </div>

      <Card
        title="Coming up"
        actions={
          !mentor && (
            <Link href="/profile#absences" className="link text-sm">
              Away? Plan an absence
            </Link>
          )
        }
      >
        {upcoming.length === 0 ? (
          <Empty>No meetings scheduled in the next two weeks.</Empty>
        ) : (
          <ul className="divide-y divide-slate-100">
            {upcoming.map((m) => {
              const { start, end } = meetingWindow(m);
              const forWho = audienceLabel(parseAudience(m.audience));
              return (
                <li key={m.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                      {m.title}
                      {forWho && <Badge tone="blue">For: {forWho}</Badge>}
                      {!!m.open_to_all && <Badge tone="green">Open</Badge>}
                    </div>
                    <div className="text-xs text-slate-500">
                      {relativeDay(m.date)} · {fmtTime(start)}–{fmtTime(end)}
                      {!m.mandatory && " · optional"}
                    </div>
                  </div>
                  {m.rsvp && !mentor && forMe(m) ? (
                    <RsvpBadge
                      response={upcomingRsvps.get(m.id)?.response}
                      lateByMin={upcomingRsvps.get(m.id)?.late_by_min}
                      leavingEarly={upcomingRsvps.get(m.id)?.leaving_early}
                    />
                  ) : !mentor && !forMe(m) ? (
                    <span className="shrink-0 text-xs text-slate-400">{m.open_to_all ? "Open: come if you'd like" : "Not required for you"}</span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card title="My recent attendance" className={mentor ? "hidden" : ""}>
        {past.length === 0 ? (
          <Empty>No past meetings yet.</Empty>
        ) : (
          <ul className="divide-y divide-slate-100">
            {past.map((m) => {
              const entry = pastAttendance.get(m.id)?.get(user.id);
              return (
                <li key={m.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div>
                    <div className="text-sm font-medium">{m.title}</div>
                    <div className="text-xs text-slate-500">
                      {fmtDate(m.date)}
                      {entry?.firstIn && ` · arrived ${fmtTime(entry.firstIn)}`}
                    </div>
                  </div>
                  <AttendanceBadge entry={entry} />
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card title="My recent visits" pad={!mentor}>
        {visits.length === 0 ? (
          <Empty>No visits yet. Scan the code at your next meeting.</Empty>
        ) : mentor ? (
          // Mentors can fix their own times (a forgotten check-out, say).
          <ul className="divide-y divide-slate-100">
            {visits.map((v) => {
              const inLocal = localParts(new Date(v.check_in), tz());
              const outLocal = v.check_out ? localParts(new Date(v.check_out), tz()) : null;
              return (
                <VisitRow
                  key={v.id}
                  label={`${fmtDay(v.check_in)} · ${fmtTime(v.check_in)}–${v.check_out ? fmtTime(v.check_out) : "now"}`}
                  duration={fmtDuration((v.check_out ? Date.parse(v.check_out) : Date.now()) - Date.parse(v.check_in))}
                  method={v.out_method === "auto" ? "auto check-out" : v.out_method === "missed" ? "not checked out" : null}
                  date={inLocal.date}
                  inTime={inLocal.time}
                  outTime={outLocal?.time ?? ""}
                  update={updateMyVisit.bind(null, v.id)}
                  remove={deleteMyVisit.bind(null, v.id)}
                />
              );
            })}
          </ul>
        ) : (
          <ul className="divide-y divide-slate-100">
            {visits.map((v) => (
              <li key={v.id} className="flex items-center justify-between py-2.5 text-sm">
                <span>
                  {fmtDay(v.check_in)} · {fmtTime(v.check_in)}–{v.check_out ? fmtTime(v.check_out) : "now"}
                  {v.out_method === "auto" && <span className="ml-1 text-xs text-amber-600">(auto check-out)</span>}
                  {v.out_method === "missed" && <span className="ml-1 text-xs font-medium text-rose-600">(left without checking out)</span>}
                </span>
                <span className="font-medium tabular-nums">
                  {fmtDuration((v.check_out ? Date.parse(v.check_out) : Date.now()) - Date.parse(v.check_in))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
