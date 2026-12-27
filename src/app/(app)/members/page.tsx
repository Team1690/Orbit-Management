import type { Metadata } from "next";
import Link from "next/link";
import { AutoRefresh } from "@/components/client";
import { ClockIcon, CopyIcon, PlusIcon } from "@/components/icons";
import { ExcuseButton, LeaveTag } from "@/components/leave-request";
import { MachineBadges } from "@/components/member-fields";
import { FILTER_FORM_CLASS, MemberFilterFields } from "@/components/member-filter";
import { PersonAvatar } from "@/components/person-avatar";
import { Badge, Card, Empty, PageHeader } from "@/components/ui";
import { summaryFor } from "@/lib/attendance";
import { SignupRequests } from "@/components/signup-requests";
import { requireStaff } from "@/lib/auth";
import { fmtHours, fmtTime, pct } from "@/lib/format";
import { matchesFilter, param, rank, readMemberFilter } from "@/lib/member-filter";
import { GRADES, SUBTEAMS, listInfoAccounts, listMembers, roleLabel, type Member } from "@/lib/members";
import { periodTotals } from "@/lib/mentor-attendance";
import { currentPeriod, today } from "@/lib/periods";
import { hoursByUser, presentNow } from "@/lib/visits";

export const metadata: Metadata = { title: "Members" };

const FILTERS = [
  { value: "", label: "Active" },
  { value: "captains", label: "Captains" },
  { value: "mentors", label: "Mentors" },
  { value: "here", label: "At school now" },
  { value: "not_joined", label: "No password yet" },
  { value: "inactive", label: "Inactive" },
  { value: "info", label: "Info center" },
];

const SORTS = [
  { value: "", label: "Sort: name" },
  { value: "hours", label: "Sort: most hours" },
  { value: "attendance", label: "Sort: lowest attendance" },
  { value: "absences", label: "Sort: most no-notice absences" },
  { value: "grade", label: "Sort: grade" },
  { value: "subteam", label: "Sort: subteam" },
];

export default async function MembersPage({ searchParams }: PageProps<"/members">) {
  await requireStaff();
  const sp = await searchParams;
  const f = readMemberFilter(sp);
  const sort = SORTS.some((o) => o.value === sp.sort) ? param(sp, "sort") : "";

  const period = await currentPeriod();
  const hours = await hoursByUser(period.from, period.to);
  const summaries = await periodTotals(period.startDate, today());
  const present = await presentNow();
  const here = new Set(present.map((p) => p.user_id));
  const askingToLeave = present.filter((p) => p.excuse_requested_at);
  const asking = new Map(askingToLeave.map((p) => [p.user_id, p.excuse_requested_at!]));

  const everyone = f.filter === "info" ? await listInfoAccounts() : await listMembers({ includeInactive: f.filter === "inactive" });
  const members = everyone.filter((m) => matchesFilter(m, f, here));

  // The list comes sorted by name, which also breaks ties.
  const hoursOf = (m: Member) => hours.get(m.id)?.ms ?? 0;
  const noNotice = (m: Member) => summaryFor(summaries, m.id).absent - summaryFor(summaries, m.id).absentNotice;
  const compare: Record<string, (a: Member, b: Member) => number> = {
    hours: (a, b) => hoursOf(b) - hoursOf(a),
    // No attendance yet (null) goes last.
    attendance: (a, b) => (summaryFor(summaries, a.id).rate ?? 2) - (summaryFor(summaries, b.id).rate ?? 2),
    absences: (a, b) => noNotice(b) - noNotice(a),
    grade: (a, b) => rank(GRADES, a.grade) - rank(GRADES, b.grade),
    subteam: (a, b) => rank(SUBTEAMS, a.subteam) - rank(SUBTEAMS, b.subteam),
  };
  if (compare[sort]) members.sort(compare[sort]);

  /** The same list sorted another way: a column heading's link. */
  const sortHref = (value: string) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
    if (value) p.set("sort", value);
    return `/members${p.size ? `?${p}` : ""}`;
  };
  const SortHeading = ({ value, children }: { value: string; children: string }) => (
    <Link href={sortHref(value)} className={sort === value ? "text-brand-700" : "hover:text-slate-800"}>
      {children}
      {sort === value && " ↓"}
    </Link>
  );

  return (
    <div>
      <AutoRefresh seconds={30} />
      <PageHeader
        title="Members"
        subtitle={`${members.length} shown · hours and attendance for ${period.label}`}
        actions={
          <>
            <Link href="/hours" className="btn btn-secondary">
              <ClockIcon /> Hours report
            </Link>
            <Link href="/members/export" className="btn btn-secondary">
              <CopyIcon /> Export list
            </Link>
            <Link href="/members/new" className="btn btn-primary">
              <PlusIcon /> Add members
            </Link>
          </>
        }
      />

      <SignupRequests />

      <form className={`mb-4 ${FILTER_FORM_CLASS}`}>
        <MemberFilterFields value={f} people={FILTERS} />
        <select name="sort" defaultValue={sort} className="input sm:w-auto" aria-label="Sort">
          {SORTS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <button className="btn btn-secondary col-span-2 sm:col-span-1">Apply</button>
      </form>

      {askingToLeave.length > 0 && (
        <Card title={`Asking to leave (${askingToLeave.length})`} className="mb-4" pad={false}>
          <ul className="divide-y divide-slate-100">
            {askingToLeave.map((p) => (
              <li key={p.user_id} className="flex items-center gap-3 px-4 py-2.5 sm:px-5">
                <PersonAvatar id={p.user_id} name={p.name} size={32} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-slate-900">{p.name}</div>
                  <div className="text-xs text-slate-500">
                    {p.subteam ?? "No subteam"} · asked at {fmtTime(p.excuse_requested_at!)} · here since {fmtTime(p.check_in)}
                  </div>
                </div>
                <ExcuseButton userId={p.user_id} />
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card pad={false}>
        {members.length === 0 ? (
          <Empty>No members match.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>
                    <SortHeading value="">Name</SortHeading>
                  </th>
                  <th className="hidden sm:table-cell">
                    <SortHeading value="subteam">Subteam</SortHeading>
                  </th>
                  <th className="hidden md:table-cell">
                    <SortHeading value="grade">Grade</SortHeading>
                  </th>
                  <th className="text-right">
                    <SortHeading value="hours">Hours</SortHeading>
                  </th>
                  <th className="text-right">
                    <SortHeading value="attendance">Attendance</SortHeading>
                  </th>
                  <th className="hidden text-right sm:table-cell">
                    <SortHeading value="absences">No-notice absences</SortHeading>
                  </th>
                </tr>
              </thead>
              <tbody>
                {members.map((m) => {
                  const s = summaryFor(summaries, m.id);
                  const unexcused = s.absent - s.absentNotice;
                  return (
                    <tr key={m.id} className="hover:bg-slate-50">
                      <td>
                        <div className="flex items-center justify-between gap-2">
                        <Link href={`/members/${m.id}`} className="flex min-w-0 items-center gap-3">
                          <PersonAvatar id={m.id} name={m.name} size={32} />
                          <span className="min-w-0">
                            <span className="flex items-center gap-1.5 font-medium text-slate-900">
                              {m.name}
                              {here.has(m.id) && <span className="size-2 rounded-full bg-emerald-500" title="At school now" />}
                            </span>
                            <span className="flex gap-1">
                              {m.role === "captain" && <Badge tone="blue">Captain</Badge>}
                              {m.role === "mentor" && <Badge tone="purple">{roleLabel(m)}</Badge>}
                              {m.role === "info" && <Badge tone="gray">{roleLabel(m)}</Badge>}
                              {m.role === "member" && !!m.subteam_lead && <Badge tone="blue">Subteam lead</Badge>}
                              {!m.has_password && <Badge tone="yellow">No password</Badge>}
                              {!m.active && <Badge>Inactive</Badge>}
                            </span>
                            {m.machines.length > 0 && (
                              <span className="mt-1 flex flex-wrap gap-1">
                                <MachineBadges tags={m.machines} />
                              </span>
                            )}
                            {/* Phones hide the Subteam and Grade columns, so show them here. */}
                            <span className="block text-xs text-slate-500 md:hidden">
                              {[m.subteams.join(", "), m.grade && (m.grade === "Alumni" ? "Alumni" : `Grade ${m.grade}`)].filter(Boolean).join(" · ")}
                            </span>
                            {asking.has(m.id) && (
                              <span className="mt-0.5 block">
                                <LeaveTag at={asking.get(m.id)!} />
                              </span>
                            )}
                          </span>
                        </Link>
                        {asking.has(m.id) && <ExcuseButton userId={m.id} />}
                        </div>
                      </td>
                      <td className="hidden text-slate-600 sm:table-cell">
                        {m.subteams.join(", ") || "—"}
                        {m.teams.length > 0 && <div className="text-xs text-slate-400">+ {m.teams.join(", ")}</div>}
                      </td>
                      <td className="hidden text-slate-600 md:table-cell">{m.grade ?? "—"}</td>
                      <td className="text-right font-medium tabular-nums">{fmtHours(hours.get(m.id)?.ms ?? 0)}</td>
                      <td className="text-right tabular-nums">
                        <span className={s.rate === null ? "text-slate-400" : s.rate >= 0.85 ? "text-emerald-600" : s.rate >= 0.7 ? "text-amber-600" : "text-rose-600"}>
                          {pct(s.rate)}
                        </span>
                      </td>
                      <td className="hidden text-right tabular-nums sm:table-cell">{unexcused > 0 ? <Badge tone="red">{unexcused}</Badge> : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
