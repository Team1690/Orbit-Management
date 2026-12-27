import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AutoRefresh } from "@/components/client";
import { ChevronLeftIcon, ChevronRightIcon } from "@/components/icons";
import { SubteamSection } from "@/components/subteam-section";
import { Card, Empty, PageHeader } from "@/components/ui";
import { isStaff, requireUser, viewsSubteam } from "@/lib/auth";
import { getMember, listStudents, onTeam } from "@/lib/members";
import { teamsViewed } from "@/lib/subteam-view";
import { presentNow } from "@/lib/visits";

export const metadata: Metadata = { title: "My subteam" };

// For subteam leads (their own subteam) and mentors (every team they're on, extra teams like Strategy too),
// made for a quick look on a phone. With more than one team there's a box for each, which opens it. Captains
// and lead mentors have the Dashboard and Members instead. No RSVP reasons or contact details. The only
// actions: checking out and excusing (OK) the team's students who are at school.

export default async function SubteamPage({ searchParams }: PageProps<"/subteam">) {
  const user = await requireUser();
  if (!viewsSubteam(user)) redirect(isStaff(user) ? "/dashboard" : "/");
  const me = await getMember(user.id);
  const teams = me ? teamsViewed(me) : [];
  if (teams.length === 0) {
    return (
      <div className="mx-auto max-w-2xl">
        <PageHeader title="My subteam" />
        <Card>
          <Empty>You don&apos;t have a subteam yet. Ask a captain to set it.</Empty>
        </Card>
      </div>
    );
  }

  const { team: wanted } = await searchParams;
  const team = teams.length === 1 ? teams[0] : teams.find((t) => t === wanted);
  const students = await listStudents();
  const size = (t: string) => {
    const n = students.filter((s) => onTeam(s, t)).length;
    return `${n} member${n === 1 ? "" : "s"}`;
  };

  if (team) {
    return (
      <div className="mx-auto max-w-2xl">
        <AutoRefresh seconds={20} />
        {teams.length > 1 && (
          <Link href="/subteam" className="link mb-2 inline-flex items-center gap-1 text-sm">
            <ChevronLeftIcon width={16} height={16} /> All my subteams
          </Link>
        )}
        <PageHeader title={team} subtitle={size(team)} />
        <SubteamSection team={team} viewerId={user.id} />
      </div>
    );
  }

  const here = new Set((await presentNow()).map((p) => p.user_id));
  return (
    <div className="mx-auto max-w-2xl">
      <AutoRefresh seconds={30} />
      <PageHeader title="My subteams" subtitle="Tap one to open it." />
      <ul className="grid gap-3 sm:grid-cols-2">
        {teams.map((t) => {
          const present = students.filter((s) => onTeam(s, t) && here.has(s.id)).length;
          return (
            <li key={t}>
              <Link href={`/subteam?team=${encodeURIComponent(t)}`} className="card card-pad flex h-full items-center gap-3 transition hover:border-brand-300">
                <span className="min-w-0 flex-1">
                  <span className="block text-lg font-semibold text-slate-900">{t}</span>
                  <span className="block text-sm text-slate-500">
                    {size(t)} · {present ? <span className="font-medium text-emerald-700">{present} at school now</span> : "nobody at school now"}
                  </span>
                </span>
                <ChevronRightIcon width={20} height={20} className="shrink-0 text-slate-400" />
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
