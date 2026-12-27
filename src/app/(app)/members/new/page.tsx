import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { createMember, importMembers } from "@/actions/members";
import { ActionForm, SubmitButton } from "@/components/client";
import { Card, Field, PageHeader } from "@/components/ui";
import { requireStaff } from "@/lib/auth";
import { SubteamSelect, TeamCheckboxes } from "@/components/member-fields";
import { SignupLinkCard } from "@/components/signup-requests";
import { GRADES, SUBTEAMS } from "@/lib/members";
import { appOrigin } from "@/lib/qr";
import { getSettings } from "@/lib/settings";
import { joinToken } from "@/lib/signups";

export const metadata: Metadata = { title: "Add members" };

export default async function NewMemberPage() {
  const me = await requireStaff();
  const token = await joinToken();
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Add members"
        subtitle="Send everyone the sign-up link, or add people yourself: each of them gets a link to set a password."
        actions={
          <Link href="/members" className="btn btn-secondary">
            Back to members
          </Link>
        }
      />
      <div className="space-y-5">
        <SignupLinkCard link={token && `${appOrigin(await headers())}/join/${token}`} teamName={(await getSettings()).team_name} />

        <Card title="One member">
          <ActionForm action={createMember} className="grid gap-4 sm:grid-cols-2">
            <Field label="Full name">
              <input name="name" required className="input" />
            </Field>
            <Field label="Email">
              <input name="email" type="email" required className="input" />
            </Field>
            <SubteamSelect />
            <Field label="Grade">
              <select name="grade" className="input" defaultValue="">
                <option value="">—</option>
                {GRADES.map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </select>
            </Field>
            <Field label="Phone">
              <input name="phone" type="tel" className="input" />
            </Field>
            {me.role === "captain" ? (
              <Field label="Role">
                <select name="role" className="input" defaultValue="member">
                  <option value="member">Member</option>
                  <option value="subteam_lead">Subteam lead (sees their subteam&apos;s attendance)</option>
                  <option value="captain">Captain</option>
                  <option value="mentor">Mentor</option>
                  <option value="lead_mentor">Lead mentor (Dashboard, Members and Hours, like a captain)</option>
                  <option value="info">Info center (a screen: check-in code, open meetings and rides, view only)</option>
                </select>
              </Field>
            ) : (
              <Field label="Role" hint="New members join as members. A captain can change their role.">
                <input readOnly value="Member" className="input bg-slate-50 text-slate-600" />
              </Field>
            )}
            <TeamCheckboxes className="sm:col-span-2" />
            <div className="sm:col-span-2">
              <SubmitButton pendingText="Adding…">Add member</SubmitButton>
            </div>
          </ActionForm>
        </Card>

        <Card title="Many at once">
          <ActionForm action={importMembers} className="space-y-3">
            <Field
              label="One member per line: name, email, subteam, grade"
              hint={`Subteam (${SUBTEAMS.join(", ")}) and grade are optional. You can paste straight from a spreadsheet. Set extra teams and mentors one by one.`}
            >
              <textarea
                name="rows"
                rows={8}
                className="input font-mono text-sm"
                placeholder={"Noa Levi, noa@example.com, Mechanical, 10\nAmit Cohen, amit@example.com, Robot software, 11"}
              />
            </Field>
            <SubmitButton pendingText="Adding…">Add all</SubmitButton>
          </ActionForm>
        </Card>
      </div>
    </div>
  );
}
