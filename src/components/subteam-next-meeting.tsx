import type { ReactNode } from "react";
import { computeAttendance, type AttendanceEntry } from "@/lib/attendance";
import { fmtTime, relativeDay } from "@/lib/format";
import { meetingAccess } from "@/lib/meeting-access";
import { isWeekly, meetingWindow, meetingsBetween } from "@/lib/meetings";
import { listMembers, onTeam } from "@/lib/members";
import { meetingMentors, visitTimes } from "@/lib/mentors";
import { today } from "@/lib/periods";
import { addDays } from "@/lib/timeutil";
import { ChevronRightIcon } from "./icons";
import { MemberPopupButton } from "./member-popup";
import { AttendanceBadge, Badge, Card, Empty, RsvpBadge } from "./ui";

// Who on one team is coming to its next meeting, for its subteam lead and mentors: on /subteam and on Home.
// It lists who needs a look: no answer, can't come, late or leaving early, the team's other mentors included.
// Everyone who's simply coming is behind a button. Read-only, and without RSVP reasons: only the answer and,
// for "late", how late.

/** Groups in the order a lead acts on them: who hasn't answered first. */
const ORDER = { none: 0, no: 1, late: 2, early: 3, coming: 4 } as const;
/** During the meeting: who isn't here yet first. */
const ARRIVAL_ORDER: Record<AttendanceEntry["status"], number> = { missing: 0, absent: 1, late: 2, present: 3, upcoming: 4, not_required: 5 };

type Row = {
  id: number;
  name: string;
  mentor: boolean;
  answer: keyof typeof ORDER;
  entry: AttendanceEntry | null;
  badge: ReactNode;
};

/** A button that shows or hides a list. */
function Fold({ label, className = "", children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <details className={`group/fold ${className}`}>
      <summary className="flex cursor-pointer list-none items-center justify-between rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 [&::-webkit-details-marker]:hidden">
        <span>
          <span className="[[open]>summary_&]:hidden">Show</span>
          <span className="hidden [[open]>summary_&]:inline">Hide</span> {label}
        </span>
        <ChevronRightIcon width={16} height={16} className="shrink-0 rotate-90 text-slate-400 transition [[open]>summary_&]:-rotate-90" />
      </summary>
      <div className="mt-1">{children}</div>
    </details>
  );
}

export async function SubteamNextMeeting({
  team,
  viewerId,
  title = "Next meeting",
  popups = false,
  fold = false,
}: {
  /** A main subteam, or an extra team like Strategy. */
  team: string;
  /** Who's looking: they aren't on the list themselves, and a mentor doesn't see a closed meeting they aren't invited to. */
  viewerId: number;
  title?: string;
  /** Students' names open their profile (MemberPopup has to be on the page). */
  popups?: boolean;
  /** On phones, the list of names is closed until it's tapped. */
  fold?: boolean;
}) {
  const t = today();
  const now = new Date();
  const { me, sees } = await meetingAccess(viewerId);
  const people = (await listMembers()).filter((p) => onTeam(p, team));
  const students = people.filter((p) => p.role !== "mentor");
  const mentors = people.filter((p) => p.role === "mentor" && p.id !== viewerId);

  // The next meeting with RSVPs that any of the team's students is expected at (or the one happening now).
  const upcoming = (await meetingsBetween(t, addDays(t, 14), false)).filter(
    (m) => m.rsvp && meetingWindow(m).end > now && (me?.role !== "mentor" || sees(m)),
  );
  const attendance = await computeAttendance(
    upcoming,
    [...students, ...mentors].map((p) => p.id),
  );
  const next = upcoming.find((m) => students.some((s) => attendance.get(m.id)?.has(s.id)));
  if (!next) {
    return (
      <Card title={title}>
        <Empty>No meeting with RSVPs for {team} in the next two weeks.</Empty>
      </Card>
    );
  }

  const { start, end } = meetingWindow(next);
  const started = now >= start;
  const entries = attendance.get(next.id)!;
  const rows: Row[] = [];
  for (const p of people) {
    const entry = entries.get(p.id);
    if (p.id === viewerId && p.role === "mentor") continue;
    if (!entry || (p.role === "mentor" && isWeekly(next))) continue;
    const r = entry.rsvp;
    rows.push({
      id: p.id,
      name: p.name,
      mentor: p.role === "mentor",
      answer: !r ? "none" : r.response === "yes" ? (r.leaving_early ? "early" : "coming") : r.response,
      entry,
      badge: <RsvpBadge response={r?.response} lateByMin={r?.late_by_min} leavingEarly={r?.leaving_early} />,
    });
  }
  // At weekly meetings mentors don't answer: the visits they planned say it.
  if (isWeekly(next)) {
    const { coming, cant } = (await meetingMentors([next])).get(next.id)!;
    for (const p of mentors) {
      const visit = coming.find((v) => v.mentorId === p.id);
      rows.push({
        id: p.id,
        name: p.name,
        mentor: true,
        answer: visit ? "coming" : cant.some((e) => e.mentorId === p.id) ? "no" : "none",
        entry: visit ? (entries.get(p.id) ?? null) : null,
        badge: visit ? (
          <Badge tone="green">{visitTimes(visit)}</Badge>
        ) : cant.some((e) => e.mentorId === p.id) ? (
          <Badge tone="red">Can&apos;t come</Badge>
        ) : (
          <Badge>No visit marked</Badge>
        ),
      });
    }
  }
  // Before the start, who hasn't answered comes first; once it has started, who isn't here yet.
  const arrival = (r: Row) => (started && r.entry ? ARRIVAL_ORDER[r.entry.status] : 0);
  rows.sort((a, b) => arrival(a) - arrival(b) || ORDER[a.answer] - ORDER[b.answer] || Number(a.mentor) - Number(b.mentor) || a.name.localeCompare(b.name));

  /** Said they're coming, and nothing is off: once the meeting has started, someone who still isn't here needs a look too. */
  const fine = (r: Row) => r.answer === "coming" && !(r.entry && (r.entry.status === "missing" || r.entry.status === "absent"));
  const coming = rows.filter(fine);
  const others = rows.filter((r) => !fine(r));
  const count = (answer: Row["answer"]) => rows.filter((r) => r.answer === answer).length;
  const counts = [
    { label: "Coming", n: count("coming"), tone: "text-emerald-600" },
    { label: "Late", n: count("late"), tone: "text-amber-600" },
    { label: "Leaving early", n: count("early"), tone: "text-amber-600" },
    { label: "Can't come", n: count("no"), tone: "text-rose-600" },
    { label: "No answer", n: count("none"), tone: "text-slate-700" },
  ].filter((c) => c.n > 0 || c.label !== "Leaving early");

  const list = (shown: Row[]) => (
    <ul className="divide-y divide-slate-100">
      {shown.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2 text-sm">
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            {popups && !r.mentor ? (
              <MemberPopupButton id={r.id} className="text-left hover:underline">
                {r.name}
              </MemberPopupButton>
            ) : (
              r.name
            )}
            {r.mentor && <Badge tone="purple">Mentor</Badge>}
          </span>
          <span className="ml-auto flex flex-wrap items-center justify-end gap-1">
            {started && r.entry && <AttendanceBadge entry={r.entry} />}
            {r.badge}
          </span>
        </li>
      ))}
    </ul>
  );
  const body = (
    <div className="space-y-2">
      {others.length > 0 ? list(others) : <p className="py-2 text-sm text-slate-500">Everyone said they&apos;re coming.</p>}
      {coming.length > 0 && <Fold label={`who's coming (${coming.length})`}>{list(coming)}</Fold>}
    </div>
  );

  return (
    <Card title={title}>
      <div className="mb-3 flex flex-wrap items-center gap-1.5 text-sm">
        <span className="font-semibold text-slate-900">{next.title}</span>
        <span className="text-slate-500">
          · {relativeDay(next.date)} {fmtTime(start)}–{fmtTime(end)}
        </span>
        {started && <Badge tone="green">Happening now</Badge>}
      </div>
      <div className={`mb-3 grid gap-2 text-center ${counts.length === 5 ? "grid-cols-5" : "grid-cols-4"}`}>
        {counts.map((c) => (
          <div key={c.label} className="rounded-xl bg-slate-50 px-0.5 py-2">
            <div className={`text-xl font-bold tabular-nums ${c.tone}`}>{c.n}</div>
            <div className="text-[11px] leading-tight font-medium text-slate-500">{c.label}</div>
          </div>
        ))}
      </div>
      {fold ? (
        <>
          <Fold label={`the list (${rows.length})`} className="md:hidden">
            {body}
          </Fold>
          <div className="hidden md:block">{body}</div>
        </>
      ) : (
        body
      )}
    </Card>
  );
}
