import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { signUp } from "@/actions/signups";
import { AuthShell } from "@/components/auth-shell";
import { ActionForm, SubmitButton } from "@/components/client";
import { SubjectInputs, SubteamCheckboxes, SubteamSelect, TeamCheckboxes } from "@/components/member-fields";
import { RolePicker } from "@/components/role-picker";
import { Field } from "@/components/ui";
import { getUser, homeFor } from "@/lib/auth";
import { GRADES, SHIRT_SIZES } from "@/lib/members";
import { today } from "@/lib/periods";
import { getSettings } from "@/lib/settings";
import { joinToken, mySignup } from "@/lib/signups";

export const metadata: Metadata = { title: "Sign up", robots: { index: false } };

export default async function JoinPage({ params }: PageProps<"/join/[token]">) {
  const { token } = await params;
  const { team_name } = await getSettings();
  const user = await getUser();
  if (user) {
    return (
      <AuthShell title="You're already in" subtitle={`You're logged in as ${user.name}. This link is for people who don't have an account yet.`}>
        <Link href={homeFor(user)} className="btn btn-primary w-full">
          Open the app
        </Link>
      </AuthShell>
    );
  }
  if (await mySignup()) redirect("/join/waiting");
  if (token !== (await joinToken())) {
    return (
      <AuthShell title="This link doesn't work" subtitle="It was turned off or replaced. Ask a captain or lead mentor for the new one.">
        <Link href="/login" className="btn btn-secondary w-full">
          Go to log in
        </Link>
      </AuthShell>
    );
  }

  const thisYear = Number(today().slice(0, 4));
  return (
    <AuthShell
      wide
      title={`Join ${team_name}`}
      subtitle={
        <>
          Fill in your details. A captain or lead mentor approves you, and then you&apos;re in. Already have an account?{" "}
          <Link href="/login" className="link">
            Log in
          </Link>
        </>
      }
    >
      <ActionForm action={signUp.bind(null, token)} keep className="grid gap-4 sm:grid-cols-2">
        <Field label="Full name" className="sm:col-span-2">
          <input name="name" autoComplete="name" maxLength={100} required className="input" />
        </Field>
        <Field label="Email" hint="You'll log in with it.">
          <input name="email" type="email" autoComplete="email" maxLength={200} required className="input" />
        </Field>
        <Field label="Phone">
          <input name="phone" type="tel" autoComplete="tel" maxLength={40} required className="input" />
        </Field>
        <Field label="Password" hint="At least 8 characters.">
          <input name="password" type="password" autoComplete="new-password" minLength={8} maxLength={200} required className="input" />
        </Field>
        <Field label="Repeat password">
          <input name="confirm" type="password" autoComplete="new-password" minLength={8} maxLength={200} required className="input" />
        </Field>
        <RolePicker
          student={
            <>
              <SubteamSelect required />
              <Field label="Grade">
                <select name="grade" defaultValue="" required className="input">
                  <option value="">—</option>
                  {GRADES.map((g) => (
                    <option key={g}>{g}</option>
                  ))}
                </select>
              </Field>
              <SubjectInputs optional className="sm:col-span-2" />
              <Field label="Birthday" className="sm:col-span-2">
                <input name="birthday" type="date" autoComplete="bday" max={today()} required className="input" />
              </Field>
              <Field label="Parent / guardian name" hint="Not needed for alumni.">
                <input name="parent_name" maxLength={100} className="input" />
              </Field>
              <Field label="Parent / guardian phone">
                <input name="parent_phone" type="tel" maxLength={40} className="input" />
              </Field>
            </>
          }
          mentor={
            <>
              <SubteamCheckboxes className="sm:col-span-2" />
              <Field label="Birthday (optional)" className="sm:col-span-2">
                <input name="birthday" type="date" autoComplete="bday" max={today()} className="input" />
              </Field>
            </>
          }
        />
        <TeamCheckboxes className="sm:col-span-2" />
        <Field label="Shirt size">
          <select name="shirt_size" defaultValue="" required className="input">
            <option value="">—</option>
            {SHIRT_SIZES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </Field>
        <Field label="Year you joined the team">
          <input name="joined_year" type="number" inputMode="numeric" min={2000} max={thisYear} defaultValue={thisYear} required className="input" />
        </Field>
        <Field label="Allergies / medical notes (optional)" hint="Only you, captains and lead mentors see this." className="sm:col-span-2">
          <textarea name="medical_notes" rows={2} maxLength={2000} className="input" />
        </Field>
        <div className="sm:col-span-2">
          <SubmitButton className="btn btn-primary w-full" pendingText="Sending…">
            Ask to join
          </SubmitButton>
        </div>
      </ActionForm>
    </AuthShell>
  );
}
