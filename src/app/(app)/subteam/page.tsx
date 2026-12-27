import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AutoRefresh } from "@/components/client";
import { SubteamSection } from "@/components/subteam-section";
import { Card, Empty, PageHeader } from "@/components/ui";
import { isStaff, requireUser, viewsSubteam } from "@/lib/auth";
import { getMember, listStudents } from "@/lib/members";

export const metadata: Metadata = { title: "My subteam" };

// For subteam leads (their own subteam) and mentors (every main subteam they mentor, one under the other),
// made for a quick look on a phone. Captains and lead mentors have the Dashboard and Members instead.
// No RSVP reasons or contact details. The only actions: checking out and excusing (OK) the subteam's
// students who are at school.

export default async function SubteamPage() {
  const user = await requireUser();
  if (!viewsSubteam(user)) redirect(isStaff(user) ? "/dashboard" : "/");
  const subteams = (await getMember(user.id))?.subteams ?? [];
  if (subteams.length === 0) {
    return (
      <div className="mx-auto max-w-2xl">
        <PageHeader title="My subteam" />
        <Card>
          <Empty>You don&apos;t have a subteam yet. Ask a captain to set it.</Empty>
        </Card>
      </div>
    );
  }

  const students = await listStudents();
  const size = (subteam: string) => {
    const n = students.filter((s) => s.subteam === subteam).length;
    return `${n} member${n === 1 ? "" : "s"}`;
  };

  return (
    <div className="mx-auto max-w-2xl">
      <AutoRefresh seconds={20} />
      {subteams.length === 1 ? (
        <>
          <PageHeader title={subteams[0]} subtitle={size(subteams[0])} />
          <SubteamSection subteam={subteams[0]} />
        </>
      ) : (
        <>
          <h1 className="sr-only">My subteams</h1>
          {subteams.map((st, i) => (
            <section key={st} aria-label={st} className={i > 0 ? "mt-10 border-t-4 border-slate-200 pt-8" : ""}>
              <div className="mb-4">
                <h2 className="text-2xl font-bold tracking-tight">{st}</h2>
                <p className="mt-1 text-sm text-slate-500">{size(st)}</p>
              </div>
              <SubteamSection subteam={st} />
            </section>
          ))}
        </>
      )}
    </div>
  );
}
