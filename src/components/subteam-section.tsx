import { leadCheckOut } from "@/actions/presence";
import { computeAttendance, summaryFor, totalsFrom, type AttendanceEntry } from "@/lib/attendance";
import { fmtTime, pct } from "@/lib/format";
import { meetingAccess } from "@/lib/meeting-access";
import { meetingWindow, meetingsBetween, type Meeting } from "@/lib/meetings";
import { listStudents, onTeam } from "@/lib/members";
import { currentPeriod, today } from "@/lib/periods";
import { getSettings } from "@/lib/settings";
import { addDays } from "@/lib/timeutil";
import { presentNow } from "@/lib/visits";
import { SubmitButton } from "./client";
import { ChevronRightIcon } from "./icons";
import { ExcuseButton, LeaveTag } from "./leave-request";
import { FlagBadges, MemberPopup, MemberPopupButton, rateTone } from "./member-popup";
import { PersonAvatar } from "./person-avatar";
import { SubteamNextMeeting } from "./subteam-next-meeting";
import { Card, Empty } from "./ui";

// One team on the My subteam page (a main subteam, or an extra team like Strategy): who's at school, who is coming to the next meeting, who is flagged
// (the captains' thresholds from Settings) and each member's attendance. Tapping a name opens their profile.

const HISTORY = 8;

export async function SubteamSection({ team: name, viewerId }: { team: string; viewerId: number }) {
  const t = today();
  const now = new Date();
  const monthStart = addDays(t, -29);
  const [period, settings, students] = await Promise.all([currentPeriod(), getSettings(), listStudents()]);
  const team = students.filter((s) => onTeam(s, name));
  const teamIds = new Set(team.map((s) => s.id));
  const here = (await presentNow()).filter((p) => teamIds.has(p.user_id));
  const { me, sees } = await meetingAccess(viewerId);
  const from = period.startDate < monthStart ? period.startDate : monthStart;

  // One attendance lookup for everything finished: the season's totals, the last 30 days' flags and the history.
  const finished = (await meetingsBetween(from, t, false)).filter((m) => meetingWindow(m).end <= now);
  const attendance = await computeAttendance(
    finished,
    team.map((s) => s.id),
  );
  const rows = (pick: (date: string) => boolean) =>
    finished.filter((m) => m.mandatory && pick(m.date)).map((m) => attendance.get(m.id) ?? new Map<number, AttendanceEntry>());
  const season = totalsFrom(rows((d) => d >= period.startDate && d <= period.endDate));
  const month = totalsFrom(rows((d) => d >= monthStart));

  /** The member's latest meetings this season, newest first; optional meetings only when they came. Mentors don't get the names of closed meetings they weren't invited to. */
  const history = (id: number) =>
    finished
      .filter((m) => m.date >= period.startDate && (me?.role !== "mentor" || sees(m)))
      .map((m) => ({ m, e: attendance.get(m.id)?.get(id) }))
      .filter((h): h is { m: Meeting; e: AttendanceEntry } => !!h.e && h.e.status !== "not_required")
      .reverse()
      .slice(0, HISTORY);

  const { flag_absences, flag_lates } = settings;
  const flagged = team
    .map((s) => {
      const m = summaryFor(month, s.id);
      return { s, absent: flag_absences > 0 && m.absent >= flag_absences ? m.absent : 0, late: flag_lates > 0 && m.late >= flag_lates ? m.late : 0 };
    })
    .filter((f) => f.absent || f.late)
    .sort((a, b) => b.absent - a.absent || b.late - a.late);
  const flags = new Map(flagged.map((f) => [f.s.id, f]));
  const thresholds = [flag_absences > 0 && `${flag_absences}+ absences`, flag_lates > 0 && `${flag_lates}+ late arrivals`].filter(Boolean).join(" or ");

  return (
    <div className="space-y-4">
      <Card title={`At school now (${here.length})`}>
        {here.length === 0 ? (
          <Empty>Nobody from {name} is checked in.</Empty>
        ) : (
          <>
            <p className="mb-2 text-xs text-slate-500">Members ask to be excused: tap OK to let them go. Check out anyone who leaves without asking.</p>
            <ul className="divide-y divide-slate-100">
              {here.map((p) => (
                <li key={p.user_id} className="flex items-center justify-between gap-2 py-2 text-sm">
                  <MemberPopupButton id={p.user_id} className="group flex min-w-0 items-center gap-3 text-left">
                    <PersonAvatar id={p.user_id} name={p.name} size={32} />
                    <span className="min-w-0">
                      <span className="block truncate">
                        <span className="group-hover:underline">{p.name}</span> <span className="text-xs text-slate-500">since {fmtTime(p.check_in)}</span>
                      </span>
                      {p.excuse_requested_at && <LeaveTag at={p.excuse_requested_at} />}
                    </span>
                  </MemberPopupButton>
                  {p.excuse_requested_at ? (
                    <ExcuseButton userId={p.user_id} />
                  ) : (
                    <form action={leadCheckOut} className="shrink-0">
                      <input type="hidden" name="user_id" value={p.user_id} />
                      <SubmitButton className="btn btn-secondary btn-sm" pendingText="…">
                        Check out
                      </SubmitButton>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>

      <SubteamNextMeeting team={name} viewerId={viewerId} popups />

      {flagged.length > 0 && (
        <Card title="Needs attention">
          <p className="mb-2 text-xs text-slate-500">Last 30 days · flagged at {thresholds}, as set by the captains.</p>
          <ul className="divide-y divide-slate-100">
            {flagged.map((f) => (
              <li key={f.s.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                <MemberPopupButton id={f.s.id} className="min-w-0 truncate text-left hover:underline">
                  {f.s.name}
                </MemberPopupButton>
                <span className="flex shrink-0 gap-1">
                  <FlagBadges flags={f} />
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title={`Attendance · ${period.label}`} pad={false}>
        {team.length === 0 ? (
          <Empty>No active members on {name}.</Empty>
        ) : (
          <ul className="divide-y divide-slate-100">
            {team.map((s) => {
              const sum = summaryFor(season, s.id);
              const f = flags.get(s.id);
              return (
                <li key={s.id}>
                  <MemberPopupButton id={s.id} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-slate-50 sm:px-5">
                    <PersonAvatar id={s.id} name={s.name} size={36} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-slate-900">{s.name}</span>
                      {f && (
                        <span className="mt-0.5 flex gap-1">
                          <FlagBadges flags={f} />
                        </span>
                      )}
                    </span>
                    <span className={`text-sm font-semibold tabular-nums ${rateTone(sum.rate)}`}>{pct(sum.rate)}</span>
                    <ChevronRightIcon width={16} height={16} className="shrink-0 text-slate-400" />
                  </MemberPopupButton>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {team.map((s) => (
        <MemberPopup
          key={s.id}
          member={s}
          period={period.label}
          summary={summaryFor(season, s.id)}
          flags={flags.get(s.id)}
          recent={history(s.id)}
          here={here.find((p) => p.user_id === s.id)?.check_in}
        />
      ))}
    </div>
  );
}
