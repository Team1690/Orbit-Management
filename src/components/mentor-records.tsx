import Link from "next/link";
import { AttendanceBadge, Badge, Empty, RsvpBadge } from "@/components/ui";
import { fmtDate, fmtTime, minutesLate, relativeDay } from "@/lib/format";
import { MEETING_CANCELLED, visitTimes, type PlanEntry } from "@/lib/mentors";
import type { VisitRecord } from "@/lib/mentor-attendance";
import { tz } from "@/lib/settings";
import { zonedToUtc } from "@/lib/timeutil";
import { EntryActions, EntryBadges, skipLabel } from "./mentor-visits";

/** How each planned visit went (lib/mentor-attendance.ts): when they came, against when they said they would. */
export function VisitRecords({ records, link = false, empty }: { records: VisitRecord[]; /** Link to the meetings' pages (captains and lead mentors). */ link?: boolean; empty: string }) {
  if (records.length === 0) return <Empty>{empty}</Empty>;
  return (
    <ul className="divide-y divide-slate-100">
      {records.map((r) => {
        const e = r.entry;
        const what = r.meeting ? r.meeting.title : "Visit";
        return (
          <li key={r.key} className="flex items-center gap-3 px-4 py-2.5 sm:px-5">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">
                {link && r.meeting ? (
                  <Link href={`/meetings/${r.meeting.id}`} className="hover:underline">
                    {what}
                  </Link>
                ) : (
                  what
                )}{" "}
                · {fmtDate(r.date)}
              </div>
              <div className="text-xs text-slate-500">
                <span className="font-medium text-slate-700 tabular-nums">{r.fromRsvp ? `${r.start}–${r.end}` : visitTimes(r)}</span>
                {!r.skipped && (
                  <>
                    {" · "}
                    {e.firstIn
                      ? `arrived ${fmtTime(e.firstIn)}${e.status === "late" && !r.fromRsvp ? ` (+${minutesLate(e.firstIn, zonedToUtc(r.date, r.start, tz()))} min)` : ""}${r.lastOut ? `, left ${fmtTime(r.lastOut)}` : ""}`
                      : "no check-in"}
                  </>
                )}
                {e.overridden && " · set by captain"}
                {r.skipped && r.away && r.away !== MEETING_CANCELLED && ` · ${r.away}`}
                {r.note && ` · ${r.note}`}
                {e.missedCheckout && <span className="font-medium text-rose-600"> · left without checking out</span>}
              </div>
            </div>
            <span className="flex flex-wrap items-center justify-end gap-1">
              {e.rsvp && <RsvpBadge response={e.rsvp.response} lateByMin={e.rsvp.late_by_min} leavingEarly={e.rsvp.leaving_early} />}
              {r.skipped ? <Badge tone="purple">{skipLabel(r)}</Badge> : <AttendanceBadge entry={e} />}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** A mentor's upcoming visits, one line each. With mentorId, captains and lead mentors can change them. */
export function ScheduledVisits({ visits, empty, mentorId }: { visits: (PlanEntry & { date: string })[]; empty: React.ReactNode; mentorId?: number }) {
  if (visits.length === 0) return <Empty>{empty}</Empty>;
  return (
    <ul className="divide-y divide-slate-100">
      {visits.map((v) => (
        <li key={`${v.date}-${v.key}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className={v.skipped ? "text-slate-400 line-through" : ""}>
              {relativeDay(v.date)} · <span className="tabular-nums">{visitTimes(v)}</span>
            </span>
            <EntryBadges entry={v} />
          </span>
          {mentorId !== undefined && <EntryActions entry={v} date={v.date} mentorId={mentorId} />}
        </li>
      ))}
    </ul>
  );
}
