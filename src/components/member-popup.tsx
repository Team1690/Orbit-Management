import type { ReactNode } from "react";
import type { AttendanceEntry, AttendanceSummary } from "@/lib/attendance";
import { fmtDate, fmtTime, pct } from "@/lib/format";
import type { Meeting } from "@/lib/meetings";
import { hasRoleBadge, roleLabel, type Member } from "@/lib/members";
import { Dialog, DialogButton } from "./dialog";
import { MachineBadges } from "./member-fields";
import { PersonAvatar } from "./person-avatar";
import { AttendanceBadge, Badge } from "./ui";

// A member's profile in a pop-up, for the My subteam page: picture, subteams, machines and attendance.
// No contact details, notes or RSVP reasons: those are for captains and lead mentors (/members/[id]).

const popupId = (memberId: number) => `member-${memberId}`;

/** Opens a member's pop-up (MemberPopup has to be on the same page). */
export function MemberPopupButton({ id, children, className }: { id: number; children: ReactNode; className?: string }) {
  return (
    <DialogButton dialog={popupId(id)} className={className}>
      {children}
    </DialogButton>
  );
}

export type Flags = { absent: number; late: number };

/** Over the captains' thresholds in the last 30 days. */
export function FlagBadges({ flags }: { flags: Flags }) {
  return (
    <>
      {flags.absent > 0 && <Badge tone="red">{flags.absent}× absent</Badge>}
      {flags.late > 0 && <Badge tone="yellow">{flags.late}× late</Badge>}
    </>
  );
}

export function rateTone(rate: number | null) {
  return rate === null ? "text-slate-400" : rate >= 0.85 ? "text-emerald-600" : rate >= 0.7 ? "text-amber-600" : "text-rose-600";
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-4">
      <h3 className="mb-1.5 text-xs font-semibold tracking-wide text-slate-500 uppercase">{title}</h3>
      {children}
    </section>
  );
}

export function MemberPopup({
  member: m,
  period,
  summary: s,
  flags,
  recent,
  here,
}: {
  member: Member;
  /** The season the attendance is for. */
  period: string;
  summary: AttendanceSummary;
  flags?: Flags;
  /** Their latest meetings, newest first. */
  recent: { m: Meeting; e: AttendanceEntry }[];
  /** When they checked in, if they're at school now. */
  here?: string;
}) {
  return (
    <Dialog id={popupId(m.id)} label={m.name}>
      <div className="flex items-center gap-4 pr-8">
        <PersonAvatar id={m.id} name={m.name} size={88} />
        <div className="min-w-0">
          <h2 className="text-xl font-bold tracking-tight break-words">{m.name}</h2>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {hasRoleBadge(m) && <Badge tone="blue">{roleLabel(m)}</Badge>}
            {here && <Badge tone="green">At school since {fmtTime(here)}</Badge>}
          </div>
        </div>
      </div>

      <Section title={m.teams.length ? "Subteams" : "Subteam"}>
        <div className="flex flex-wrap gap-1.5">
          {[...m.subteams, ...m.teams].map((t) => (
            <Badge key={t}>{t}</Badge>
          ))}
        </div>
      </Section>

      <Section title="Machines">
        {m.machines.length ? (
          <div className="flex flex-wrap gap-1.5">
            <MachineBadges tags={m.machines} />
          </div>
        ) : (
          <p className="text-sm text-slate-500">No machine tags yet.</p>
        )}
      </Section>

      <Section title={`Attendance · ${period}`}>
        <div className="grid grid-cols-4 gap-2 text-center">
          {[
            { label: "Attendance", value: pct(s.rate), tone: rateTone(s.rate) },
            { label: "On time", value: s.present, tone: "text-emerald-600" },
            { label: "Late", value: s.late, tone: "text-amber-600" },
            { label: "Absent", value: s.absent, tone: "text-rose-600" },
          ].map((c) => (
            <div key={c.label} className="rounded-xl bg-slate-50 py-2">
              <div className={`text-lg font-bold tabular-nums ${c.tone}`}>{c.value}</div>
              <div className="text-[11px] font-medium text-slate-500">{c.label}</div>
            </div>
          ))}
        </div>
        <p className="mt-2 text-xs text-slate-500">
          {s.meetings} required meeting{s.meetings === 1 ? "" : "s"}
          {s.plannedLate > 0 && ` · ${s.plannedLate} late as planned`}
          {s.absentNotice > 0 && ` · ${s.absentNotice} absent with notice`}
        </p>
        {flags && (flags.absent > 0 || flags.late > 0) && (
          <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
            Last 30 days: <FlagBadges flags={flags} />
          </p>
        )}
      </Section>

      <Section title="Latest meetings">
        {recent.length === 0 ? (
          <p className="text-sm text-slate-500">No meetings yet this season.</p>
        ) : (
          <ul className="space-y-1.5">
            {recent.map(({ m: meeting, e }) => (
              <li key={meeting.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 truncate text-slate-600">
                  {fmtDate(meeting.date)} · {meeting.title}
                </span>
                <AttendanceBadge entry={e} />
              </li>
            ))}
          </ul>
        )}
      </Section>
    </Dialog>
  );
}
