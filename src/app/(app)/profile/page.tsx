import type { Metadata } from "next";
import { changePassword } from "@/actions/auth";
import { updateMyProfile } from "@/actions/members";
import Link from "next/link";
import { setStaffAlerts, setSubteamAlertChoice, setSubteamAlerts } from "@/actions/push";
import { ActionForm, SubmitButton } from "@/components/client";
import { PersonAvatar } from "@/components/person-avatar";
import { Badge, Card, Field } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { MachineBadges, SubjectInputs } from "@/components/member-fields";
import { PushToggle } from "@/components/push-toggle";
import { SHIRT_SIZES, SUBTEAMS, getMember, hasRoleBadge, roleLabel } from "@/lib/members";
import { vapidPublicKey } from "@/lib/push";
import { getSettings } from "@/lib/settings";
import { all } from "@/lib/db";

export const metadata: Metadata = { title: "My profile" };

export default async function ProfilePage() {
  const me = await requireUser();
  const m = (await getMember(me.id))!;
  const { missing_alert_min } = await getSettings();
  const alertChoices = new Set(
    (await all<{ subteam: string }>("SELECT subteam FROM subteam_alert_choices WHERE user_id = ?", me.id)).map((c) => c.subteam),
  );

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex items-center gap-4">
        <PersonAvatar id={m.id} name={m.name} size={72} />
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{m.name}</h1>
          <div className="mt-1 flex flex-wrap gap-1.5 text-sm text-slate-500">
            {hasRoleBadge(m) && <Badge tone={m.role === "mentor" ? "purple" : "blue"}>{roleLabel(m)}</Badge>}
            {m.subteams.map((st) => (
              <Badge key={st}>{st}</Badge>
            ))}
            {m.teams.map((t) => (
              <Badge key={t} tone="gray">
                {t}
              </Badge>
            ))}
            {m.grade && <Badge>Grade {m.grade}</Badge>}
            <MachineBadges tags={m.machines} />
          </div>
        </div>
      </div>

      <Card title="My details">
        <p className="mb-4 text-sm text-slate-500">
          {m.email}. To change your name, email, subteam, teams or grade, ask a captain.
        </p>
        <ActionForm action={updateMyProfile} className="grid gap-4 sm:grid-cols-2">
          {m.role !== "mentor" && <SubjectInputs subject1={m.subject_1} subject2={m.subject_2} className="sm:col-span-2" />}
          <Field label="Phone">
            <input name="phone" type="tel" defaultValue={m.phone ?? ""} className="input" />
          </Field>
          <Field label="Birthday">
            <input name="birthday" type="date" defaultValue={m.birthday ?? ""} className="input" />
          </Field>
          <Field label="Shirt size">
            <select name="shirt_size" defaultValue={m.shirt_size ?? ""} className="input">
              <option value="">—</option>
              {SHIRT_SIZES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </Field>
          <Field label="Parent / guardian name">
            <input name="parent_name" defaultValue={m.parent_name ?? ""} className="input" />
          </Field>
          <Field label="Parent / guardian phone">
            <input name="parent_phone" type="tel" defaultValue={m.parent_phone ?? ""} className="input" />
          </Field>
          <Field label="Allergies / medical notes" className="sm:col-span-2" hint="Only captains can see this.">
            <textarea name="medical_notes" rows={2} defaultValue={m.medical_notes ?? ""} className="input" />
          </Field>
          <div className="sm:col-span-2">
            <SubmitButton pendingText="Saving…">Save</SubmitButton>
          </div>
        </ActionForm>
      </Card>

      <Card title="Notifications">
        <p className="mb-3 text-sm text-slate-600">
          RSVP reminders, meeting and check-in reminders, and rides on this device
          {m.role === "captain" ? ", plus captain alerts" : m.lead_mentor ? ", plus captain alerts if you keep them on below" : ""}.
        </p>
        <PushToggle publicKey={await vapidPublicKey()} what={m.role === "captain" || m.lead_mentor ? "alerts" : "reminders"} />
        {((m.role === "member" && !!m.subteam_lead) || (m.role === "mentor" && !m.lead_mentor)) && (
          <form action={setSubteamAlerts} className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
            <input type="hidden" name="on" value={m.subteam_alerts ? "0" : "1"} />
            <div className="min-w-0 flex-1 text-sm">
              <div className="font-medium text-slate-900">Subteam alerts: {m.subteam_alerts ? "on" : "off"}</div>
              <div className="text-slate-500">
                A notification when a student in {(m.role === "mentor" ? m.subteams.join(" or ") : m.subteam) || "your subteam"} answers Can&apos;t
                come, Late or Leaving early, for a meeting the subteam or the whole team is invited to. Notifications have to be on for this
                device (above).
              </div>
            </div>
            <SubmitButton className={`btn btn-sm ${m.subteam_alerts ? "btn-secondary" : "btn-primary"}`} pendingText="…">
              {m.subteam_alerts ? "Turn off" : "Turn on"}
            </SubmitButton>
          </form>
        )}
        {m.role === "mentor" && !!m.lead_mentor && (
          <>
            <form action={setStaffAlerts} className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
              <input type="hidden" name="on" value={m.staff_alerts ? "0" : "1"} />
              <div className="min-w-0 flex-1 text-sm">
                <div className="font-medium text-slate-900">Captain alerts: {m.staff_alerts ? "on" : "off"}</div>
                <div className="text-slate-500">
                  Who hasn&apos;t checked in {missing_alert_min} minutes after a meeting starts, and who didn&apos;t answer when RSVPs close.
                  Meeting reminders keep coming either way.
                </div>
              </div>
              <SubmitButton className={`btn btn-sm ${m.staff_alerts ? "btn-secondary" : "btn-primary"}`} pendingText="…">
                {m.staff_alerts ? "Turn off" : "Turn on"}
              </SubmitButton>
            </form>
            <div className="mt-4 border-t border-slate-100 pt-4 text-sm">
              <div className="font-medium text-slate-900">Subteam alerts</div>
              <p className="mb-2 text-slate-500">
                A notification when a student in the subteam answers Can&apos;t come, Late or Leaving early, for a meeting the subteam or the whole
                team is invited to. Pick the subteams.
              </p>
              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {SUBTEAMS.map((st) => {
                  const on = alertChoices.has(st);
                  return (
                    <li key={st}>
                      <form action={setSubteamAlertChoice} className="flex items-center justify-between gap-3 px-3 py-2">
                        <input type="hidden" name="subteam" value={st} />
                        <input type="hidden" name="on" value={on ? "0" : "1"} />
                        <span>
                          <span className="font-medium">{st}</span>
                          <span className="text-slate-500">: {on ? "on" : "off"}</span>
                        </span>
                        <SubmitButton className={`btn btn-sm ${on ? "btn-secondary" : "btn-primary"}`} pendingText="…">
                          {on ? "Turn off" : "Turn on"}
                        </SubmitButton>
                      </form>
                    </li>
                  );
                })}
              </ul>
            </div>
          </>
        )}
      </Card>

      <Card title="Away or late?">
        <p className="text-sm text-slate-600">
          Planned absences{m.role === "mentor" ? ", visit periods" : ""} and coming late to a weekly meeting every time are planned in the Calendar.
        </p>
        <Link href="/calendar#plan" className="btn btn-secondary btn-sm mt-3">
          Open the Calendar
        </Link>
      </Card>

      <Card title="Change password">
        <ActionForm action={changePassword} className="grid gap-4 sm:grid-cols-2">
          <Field label="Current password">
            <input name="current" type="password" autoComplete="current-password" required className="input" />
          </Field>
          <Field label="New password" hint="At least 8 characters.">
            <input name="password" type="password" autoComplete="new-password" minLength={8} required className="input" />
          </Field>
          <div className="sm:col-span-2">
            <SubmitButton className="btn btn-secondary" pendingText="Saving…">
              Change password
            </SubmitButton>
          </div>
        </ActionForm>
      </Card>
    </div>
  );
}
