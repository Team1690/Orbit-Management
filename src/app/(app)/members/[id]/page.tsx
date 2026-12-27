import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { addNote, addVisit, deleteNote, deleteVisit, makeInviteLink, updateVisit } from "@/actions/members";
import { captainCheckIn, captainCheckOut } from "@/actions/presence";
import { ActionForm, ConfirmButton, SubmitButton } from "@/components/client";
import { PersonAvatar } from "@/components/person-avatar";
import { AttendanceBadge, Badge, Card, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { ScheduledVisits, VisitRecords } from "@/components/mentor-records";
import { computeAttendance, summaryFor } from "@/lib/attendance";
import { requireStaff } from "@/lib/auth";
import { fmtDate, fmtDateTime, fmtDay, fmtDuration, fmtHours, fmtTime, pct } from "@/lib/format";
import { rsvpDetail } from "@/lib/late-by";
import { WEEKDAY_NAMES, meetingWindow, meetingsBetween } from "@/lib/meetings";
import { mentorRecords, recordTotals, periodTotals } from "@/lib/mentor-attendance";
import { MEETING_CANCELLED, mentorPeriods, mentorPlan, mentorSlots, periodDaysLabel, rowTimes } from "@/lib/mentors";
import { MachineBadges, subjectsText } from "@/components/member-fields";
import { getMember, notesFor, hasRoleBadge, machineTagLabel, roleLabel, type Member } from "@/lib/members";
import { currentPeriod, listSeasons, seasonPeriod, thisWeek, today } from "@/lib/periods";
import { tz } from "@/lib/settings";
import { localParts } from "@/lib/timeutil";
import { openVisit, recentVisits, userHours } from "@/lib/visits";
import { VisitRow } from "@/components/visit-row";
import { TimeInput } from "@/components/time-input";
import { upcomingAbsences } from "@/lib/absences";
import { standingLatesOf } from "@/lib/standing-lates";

export const metadata: Metadata = { title: "Member" };

/** How far ahead a mentor's scheduled visits are listed. */
const SCHEDULED_DAYS = 28;

const METHOD_LABEL: Record<string, string> = {
  auto: "auto check-out",
  manual: "edited by captain",
  rsvp: "from RSVP, no check-in",
  missed: "left without checking out",
  excused: "excused",
};

function Detail({ label, value }: { label: string; value: string | number | null | undefined }) {
  return (
    <div>
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-sm break-words whitespace-pre-line text-slate-900">{value || "—"}</dd>
    </div>
  );
}

/** Whether they can log in, and a link to set a (new) password. */
function LoginCard({ member: m }: { member: Member }) {
  return (
    <Card title="Login">
      <p className="mb-3 text-sm text-slate-600">
        {m.has_password ? "Has set a password." : "Hasn't set a password yet."}
        {m.invite_expires_at && new Date(m.invite_expires_at) > new Date() && ` A link is active until ${fmtDate(m.invite_expires_at.slice(0, 10))}.`}
      </p>
      <ActionForm action={makeInviteLink.bind(null, m.id)}>
        <SubmitButton className="btn btn-secondary btn-sm">{m.has_password ? "Create password reset link" : "Create invite link"}</SubmitButton>
      </ActionForm>
    </Card>
  );
}

/** An Info center's page: it's a screen's account, so there's no attendance, hours or notes. */
function InfoAccount({ member: m }: { member: Member }) {
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader
        title={m.name}
        subtitle={
          <span className="mt-1 flex flex-wrap items-center gap-1.5">
            <Badge>{roleLabel(m)}</Badge>
            {!m.active && <Badge tone="red">Inactive</Badge>}
          </span>
        }
        actions={
          <Link href={`/members/${m.id}/edit`} className="btn btn-primary">
            Edit
          </Link>
        }
      />
      <div className="space-y-5">
        <Card>
          <p className="text-sm text-slate-600">
            A screen&apos;s account, not a person. It shows the check-in code, the open meetings with the mentors who are coming, and the rides, and can&apos;t
            change anything. It isn&apos;t counted in attendance or hours, and gets no notifications.
          </p>
          <p className="mt-2 text-sm text-slate-600">Logs in with {m.email}.</p>
        </Card>
        <LoginCard member={m} />
      </div>
    </div>
  );
}

export default async function MemberPage({ params }: PageProps<"/members/[id]">) {
  const me = await requireStaff();
  /** Settings is captain-only, so lead mentors get plain text there. */
  const captain = me.role === "captain";
  const id = Number((await params).id);
  const m = await getMember(id);
  if (!m) notFound();
  if (m.role === "info") return <InfoAccount member={m} />;

  const zone = tz();
  const t = today();
  const period = await currentPeriod();
  const week = thisWeek();
  const periodHours = await userHours(id, period.from, period.to);
  const weekHours = await userHours(id, week.from, week.to);
  const allTime = await userHours(id, new Date(0), new Date(Date.now() + 86_400_000));
  const periodMeetings = await meetingsBetween(period.startDate, t, false);
  const isMentor = m.role === "mentor";
  // A mentor's attendance is about the visits they planned (mentor-attendance.ts); a student's, the meetings they're expected at.
  const records = isMentor ? ((await mentorRecords(period.startDate, t, [id])).get(id) ?? []) : [];
  const s = summaryFor(isMentor ? recordTotals(records, id) : await periodTotals(period.startDate, t, [id]), id);
  const cantCome = records.filter((r) => r.skipped && r.away !== MEETING_CANCELLED).length;

  const started = isMentor ? [] : periodMeetings.filter((mt) => meetingWindow(mt).start <= new Date());
  const attendance = await computeAttendance(started, [id]);
  // Only meetings they were expected at (the whole team, one of their teams, or picked by name).
  const history = started
    .filter((mt) => attendance.get(mt.id)?.has(id))
    .reverse()
    .slice(0, 20);
  /** Meetings with RSVPs they came to (on time or late) without having answered. */
  const cameWithoutRsvp = new Set(
    started
      .filter((mt) => {
        const e = attendance.get(mt.id)?.get(id);
        return !!mt.rsvp && !!e && !e.rsvp && (e.status === "present" || e.status === "late");
      })
      .map((mt) => mt.id),
  );
  const absences = await upcomingAbsences(id);
  const standingLates = await standingLatesOf(id);
  const missedCheckouts = isMentor
    ? records.filter((r) => r.entry.missedCheckout).length
    : started.filter((mt) => attendance.get(mt.id)?.get(id)?.missedCheckout).length;
  const visit = await openVisit(id);
  const visits = await recentVisits(id, 15);
  const notes = await notesFor(id);
  const seasons = await Promise.all(
    (await listSeasons()).map(async (season) => ({ season, hours: await userHours(id, seasonPeriod(season).from, seasonPeriod(season).to) })),
  );
  const weeklyTimes = isMentor ? await mentorSlots(id) : [];
  const periods = isMentor ? await mentorPeriods(t, id) : [];
  const scheduled = isMentor
    ? (await mentorPlan(t, SCHEDULED_DAYS)).flatMap((d) => d.entries.filter((e) => e.mentorId === id).map((e) => ({ ...e, date: d.date })))
    : [];

  return (
    <div>
      <PageHeader
        title={
          <span className="flex items-center gap-3">
            <PersonAvatar id={m.id} name={m.name} size={72} />
            <span>{m.name}</span>
          </span>
        }
        subtitle={
          <span className="mt-1 flex flex-wrap items-center gap-1.5">
            {hasRoleBadge(m) && <Badge tone={m.role === "mentor" ? "purple" : "blue"}>{roleLabel(m)}</Badge>}
            {m.subteams.map((st) => (
              <Badge key={st}>{st}</Badge>
            ))}
            {m.teams.map((t) => (
              <Badge key={t}>{t}</Badge>
            ))}
            {m.grade && <Badge>Grade {m.grade}</Badge>}
            <MachineBadges tags={m.machines} />
            {!m.active && <Badge tone="red">Inactive</Badge>}
            {visit ? <Badge tone="green">At school since {fmtTime(visit.check_in)}</Badge> : null}
          </span>
        }
        actions={
          <>
            <form action={visit ? captainCheckOut : captainCheckIn}>
              <input type="hidden" name="user_id" value={id} />
              <SubmitButton className="btn btn-secondary">{visit ? "Check out" : "Check in"}</SubmitButton>
            </form>
            <Link href={`/members/${id}/edit`} className="btn btn-primary">
              Edit profile
            </Link>
          </>
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={`Hours · ${period.label}`} value={fmtHours(periodHours.ms)} hint={`${periodHours.visits} visits · ${fmtHours(weekHours.ms)}h this week`} />
        <Stat label="All-time hours" value={fmtHours(allTime.ms)} hint={`${allTime.visits} visits`} />
        <Stat
          label="Attendance"
          value={pct(s.rate)}
          hint={
            <>
              {s.present + s.late + s.plannedLate} of {s.meetings} {isMentor ? "planned visits" : "meetings"} · {s.late} late
              {s.plannedLate > 0 && ` (+${s.plannedLate} late as planned)`}
              {!isMentor && (
                <>
                  {" "}
                  · <span className={cameWithoutRsvp.size ? "font-medium text-rose-600" : ""}>{cameWithoutRsvp.size} checked in without answering the RSVP</span>
                </>
              )}
              {missedCheckouts > 0 && <span className="font-medium text-rose-600"> · {missedCheckouts} left without checking out</span>}
            </>
          }
          tone={s.rate === null ? "default" : s.rate >= 0.85 ? "good" : s.rate >= 0.7 ? "warn" : "bad"}
        />
        <Stat
          label={isMentor ? "Missed visits" : "Absences"}
          value={s.absent}
          hint={isMentor ? `Planned but didn't come · said "can't come" to ${cantCome} more` : `${s.absentNotice} with notice · ${s.noShows} said yes but didn't come`}
          tone={s.absent - s.absentNotice > 0 ? "bad" : "default"}
        />
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <Card title="Captain notes" actions={<Badge tone="purple">Captains only</Badge>}>
            <ActionForm action={addNote.bind(null, id)} className="mb-4 flex flex-col gap-2">
              <textarea name="body" rows={2} required placeholder="Add a private note…" className="input" />
              <div>
                <SubmitButton className="btn btn-primary btn-sm">Add note</SubmitButton>
              </div>
            </ActionForm>
            {notes.length === 0 ? (
              <p className="text-sm text-slate-400">No notes yet.</p>
            ) : (
              <ul className="space-y-3">
                {notes.map((n) => (
                  <li key={n.id} className="rounded-xl bg-slate-50 p-3">
                    <p className="text-sm whitespace-pre-line text-slate-800">{n.body}</p>
                    <div className="mt-1.5 flex items-center justify-between text-xs text-slate-500">
                      <span>
                        {n.author_name ?? "Former captain"} · {fmtDateTime(n.created_at)}
                      </span>
                      <form action={deleteNote}>
                        <input type="hidden" name="id" value={n.id} />
                        <ConfirmButton message="Delete this note?" className="text-rose-600 hover:underline">
                          Delete
                        </ConfirmButton>
                      </form>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {isMentor && (
            <Card title="Scheduled visits" actions={<span className="text-xs text-slate-500">Next 4 weeks</span>}>
              <ScheduledVisits visits={scheduled} empty="No visits scheduled." />
              {(weeklyTimes.length > 0 || periods.length > 0) && (
                <div className="mt-3 border-t border-slate-100 pt-3 text-sm">
                  <div className="mb-1 text-xs font-semibold tracking-wide text-slate-500 uppercase">Every week and longer periods</div>
                  <ul className="space-y-0.5">
                    {weeklyTimes.map((w) => (
                      <li key={w.id}>
                        <span className="font-medium">{WEEKDAY_NAMES[w.weekday]}</span> {rowTimes(w)}
                        {w.note && <span className="text-slate-500"> · {w.note}</span>}
                      </li>
                    ))}
                    {periods.map((p) => (
                      <li key={`p-${p.id}`}>
                        <span className="font-medium">
                          {fmtDate(p.start_date)} – {fmtDate(p.end_date)}
                        </span>{" "}
                        {periodDaysLabel(p.weekdays)} {rowTimes(p)}
                        <span className="text-slate-500">
                          {" "}
                          · Helping {p.team ?? "all subteams"}
                          {p.note && ` · ${p.note}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </Card>
          )}

          <Card title={`${isMentor ? "Planned visits" : "Attendance"} · ${period.label}`} pad={false}>
            {isMentor ? (
              <VisitRecords records={records.filter((r) => r.skipped || r.entry.status !== "upcoming").reverse().slice(0, 30)} link empty="No planned visits in this period yet." />
            ) : history.length === 0 ? (
              <Empty>No meetings in this period yet.</Empty>
            ) : (
              <ul className="divide-y divide-slate-100">
                {history.map((mt) => {
                  const e = attendance.get(mt.id)?.get(id);
                  return (
                    <li key={mt.id} className="flex items-center gap-3 px-4 py-2.5 sm:px-5">
                      <div className="min-w-0 flex-1">
                        <Link href={`/meetings/${mt.id}`} className="text-sm font-medium hover:underline">
                          {mt.title} · {fmtDate(mt.date)}
                        </Link>
                        <div className="line-clamp-2 text-xs text-slate-500">
                          {e?.firstIn ? `Arrived ${fmtTime(e.firstIn)}` : "No check-in"}
                          {e?.rsvp && e.rsvp.response !== "yes" && rsvpDetail(e.rsvp) && ` · "${rsvpDetail(e.rsvp)}"`}
                          {e?.overridden && " · set by captain"}
                          {cameWithoutRsvp.has(mt.id) && <span className="font-medium text-rose-600"> · didn&apos;t answer the RSVP</span>}
                          {e?.missedCheckout && <span className="font-medium text-rose-600"> · left without checking out</span>}
                        </div>
                      </div>
                      <AttendanceBadge entry={e} />
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <Card title={isMentor ? "Check-ins" : "Visits"} pad={false}>
            <div id="visits" />
            {visits.length === 0 ? (
              <Empty>No visits yet.</Empty>
            ) : (
              <ul className="divide-y divide-slate-100">
                {visits.map((v) => {
                  const inLocal = localParts(new Date(v.check_in), zone);
                  const outLocal = v.check_out ? localParts(new Date(v.check_out), zone) : null;
                  const ms = (v.check_out ? Date.parse(v.check_out) : Date.now()) - Date.parse(v.check_in);
                  return (
                    <VisitRow
                      key={v.id}
                      label={`${fmtDay(v.check_in)} · ${fmtTime(v.check_in)}–${v.check_out ? fmtTime(v.check_out) : "now"}`}
                      duration={fmtDuration(ms)}
                      method={v.edited_by === id ? "edited by them" : v.out_method ? (METHOD_LABEL[v.out_method] ?? null) : null}
                      date={inLocal.date}
                      inTime={inLocal.time}
                      outTime={outLocal?.time ?? ""}
                      update={updateVisit.bind(null, v.id)}
                      remove={deleteVisit.bind(null, v.id)}
                    />
                  );
                })}
              </ul>
            )}
            <div className="border-t border-slate-100 px-4 py-3 sm:px-5">
              <div className="mb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">Add a visit</div>
              <ActionForm action={addVisit.bind(null, id)} className="flex flex-wrap items-end gap-2">
                <label className="text-xs">
                  <span className="label text-xs">Date</span>
                  <input type="date" name="date" defaultValue={t} required className="input py-1.5" />
                </label>
                <label className="text-xs">
                  <span className="label text-xs">In</span>
                  <TimeInput name="in" required step={1} />
                </label>
                <label className="text-xs">
                  <span className="label text-xs">Out</span>
                  <TimeInput name="out" step={1} />
                </label>
                <SubmitButton className="btn btn-secondary btn-sm">Add</SubmitButton>
              </ActionForm>
            </div>
          </Card>
        </div>

        <div className="space-y-5">
          <Card title="Profile" actions={<Link href={`/members/${id}/edit`} className="link text-sm">Edit</Link>}>
            <dl className="grid grid-cols-2 gap-4">
              <div className="col-span-2">
                <Detail label="Email" value={m.email} />
              </div>
              {m.role !== "mentor" && (
                <div className="col-span-2">
                  <Detail label="School subjects" value={subjectsText(m)} />
                </div>
              )}
              <div className="col-span-2">
                <Detail label="Teams" value={[...m.subteams, ...m.teams].join(", ")} />
              </div>
              <div className="col-span-2">
                <Detail label="Machines" value={m.machines.map(machineTagLabel).join(", ") || null} />
              </div>
              <Detail label="Phone" value={m.phone} />
              <Detail label="Birthday" value={m.birthday ? fmtDate(m.birthday, true) : null} />
              <Detail label="Joined" value={m.joined_year} />
              <Detail label="Shirt size" value={m.shirt_size} />
              <Detail label="Parent / guardian" value={m.parent_name} />
              <Detail label="Parent phone" value={m.parent_phone} />
              <div className="col-span-2">
                <Detail label="Allergies / medical" value={m.medical_notes} />
              </div>
            </dl>
          </Card>

          {(
            <Card title="Planned absences">
              {standingLates.length > 0 && (
                <ul className="mb-3 space-y-2 border-b border-slate-100 pb-3 text-sm">
                  {standingLates.map((l) => (
                    <li key={l.id}>
                      <div className="font-medium">
                        Late every {WEEKDAY_NAMES[l.weekday]}: comes at {l.arrive_time}
                      </div>
                      <div className="text-slate-500">
                        {l.title} {l.start_time}–{l.end_time} · {l.reason}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {absences.length === 0 ? (
                <p className="text-sm text-slate-400">No absences coming up.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {absences.map((a) => (
                    <li key={a.id}>
                      <div className="font-medium">
                        {a.start_date === a.end_date ? fmtDate(a.start_date) : `${fmtDate(a.start_date)} – ${fmtDate(a.end_date)}`}
                      </div>
                      <div className="text-slate-500">{a.reason}</div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}

          <Card title="Hours by season">
            {seasons.length === 0 ? (
              <p className="text-sm text-slate-400">
                No seasons defined.{" "}
                {captain && (
                  <Link href="/settings" className="link">
                    Add one
                  </Link>
                )}
              </p>
            ) : (
              <ul className="space-y-2 text-sm">
                {seasons.map(({ season, hours }) => (
                  <li key={season.id} className="flex justify-between">
                    <span>
                      {season.name} <span className="text-xs text-slate-400">{season.kind === "in_season" ? "in-season" : "off-season"}</span>
                    </span>
                    <span className="font-semibold tabular-nums">{fmtHours(hours.ms)}h</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <LoginCard member={m} />
        </div>
      </div>
    </div>
  );
}
