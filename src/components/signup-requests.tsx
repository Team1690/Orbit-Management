import { approve, createJoinLink, decline, turnOffJoinLink } from "@/actions/signups";
import type { SessionUser } from "@/lib/auth";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { ROLE_CHOICES, canApproveRole, isMentorChoice, roleChoiceLabel } from "@/lib/roles";
import { waitingSignups } from "@/lib/signups";
import { ActionForm, ConfirmButton, CopyField, ShareButton, SubmitButton } from "./client";
import { Dialog, DialogButton } from "./dialog";
import { subjectsText } from "./member-fields";
import { Avatar, Badge, Card, Field } from "./ui";

type Request = Awaited<ReturnType<typeof waitingSignups>>[number];

function Detail({ label, value, wide }: { label: string; value: string | number | null; wide?: boolean }) {
  return (
    <div className={wide ? "col-span-2" : ""}>
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-sm break-words whitespace-pre-line text-slate-900">{value || "—"}</dd>
    </div>
  );
}

function RequestDialog({ request: s, me, id }: { request: Request; me: SessionUser; id: string }) {
  const d = s.details;
  const mentor = isMentorChoice(s.role);
  const allowed = canApproveRole(me, s.role);
  return (
    <Dialog id={id} label={s.name}>
      <h2 className="pr-8 text-lg font-bold text-slate-900">{s.name}</h2>
      <p className="text-sm text-slate-500">
        Asked to join as {roleChoiceLabel(s.role).toLowerCase()} on {fmtDateTime(s.created_at)}
      </p>
      {!!s.same_name && <p className="mt-2 text-sm font-medium text-amber-700">Someone with this name is already in the app. Check that this isn&apos;t a second account.</p>}
      <dl className="mt-4 grid grid-cols-2 gap-3">
        <Detail label="Email" value={s.email} wide />
        <Detail label={mentor ? "Subteams" : "Subteam"} value={d.subteams.join(", ")} />
        <Detail label="Also on" value={d.teams.join(", ")} />
        <Detail label="Phone" value={d.phone} />
        {!mentor && <Detail label="Grade" value={d.grade} />}
        <Detail label="Birthday" value={d.birthday && fmtDate(d.birthday, true)} />
        <Detail label="Joined the team" value={d.joined_year} />
        <Detail label="Shirt size" value={d.shirt_size} />
        {!mentor && (
          <>
            <Detail label="School subjects" value={subjectsText(d)} />
            <Detail label="Parent / guardian" value={d.parent_name} />
            <Detail label="Parent phone" value={d.parent_phone} />
          </>
        )}
        <Detail label="Allergies / medical notes" value={d.medical_notes} wide />
      </dl>
      <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
        {allowed ? (
          <ActionForm action={approve.bind(null, s.id)} className="space-y-3">
            <Field label="Role" hint="What they asked for. Change it if it's wrong. Approve only people you know.">
              <select name="role" defaultValue={s.role} className="input">
                {ROLE_CHOICES.filter((r) => canApproveRole(me, r.value)).map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </Field>
            <SubmitButton className="btn btn-primary w-full" pendingText="Approving…">
              Approve
            </SubmitButton>
          </ActionForm>
        ) : (
          <p className="text-sm text-slate-600">Only a captain can approve a {roleChoiceLabel(s.role).toLowerCase()}.</p>
        )}
        <form action={decline.bind(null, s.id)}>
          <ConfirmButton message={`Decline ${s.name}? Everything they filled in is deleted.`} className="btn btn-ghost btn-sm w-full">
            Decline
          </ConfirmButton>
        </form>
      </div>
    </Dialog>
  );
}

/** People who signed up with the team's link: tap one to see their details, or approve them right away. Nothing when nobody waits. */
export async function SignupRequests({ me }: { me: SessionUser }) {
  const requests = await waitingSignups();
  if (requests.length === 0) return null;
  return (
    <Card title={`Waiting for approval (${requests.length})`} className="mb-4 border-brand-300" pad={false}>
      <ul className="divide-y divide-slate-100">
        {requests.map((s) => {
          const dialog = `signup-${s.id}`;
          const grade = s.details.grade && (s.details.grade === "Alumni" ? "Alumni" : `Grade ${s.details.grade}`);
          return (
            <li key={s.id} className="flex items-center gap-3 px-4 py-2.5 sm:px-5">
              <DialogButton dialog={dialog} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                <Avatar name={s.name} size={32} />
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-slate-900">
                    {s.name}
                    <Badge tone={isMentorChoice(s.role) ? "purple" : s.role === "member" ? "gray" : "blue"}>{roleChoiceLabel(s.role)}</Badge>
                    {!!s.same_name && <Badge tone="yellow">Name already in the app</Badge>}
                  </span>
                  <span className="block text-xs text-slate-500">{[s.details.subteams.join(", ") || "No subteam", grade].filter(Boolean).join(" · ")}</span>
                  <span className="block text-xs font-medium text-brand-700">See details</span>
                </span>
              </DialogButton>
              {canApproveRole(me, s.role) ? (
                <ActionForm action={approve.bind(null, s.id)} className="max-w-48 shrink-0 text-right">
                  <input type="hidden" name="role" value={s.role} />
                  <SubmitButton className="btn btn-primary btn-sm" pendingText="…">
                    Approve
                  </SubmitButton>
                </ActionForm>
              ) : (
                <span className="shrink-0 text-xs text-slate-500">Needs a captain</span>
              )}
              <RequestDialog request={s} me={me} id={dialog} />
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** The team's sign-up link: make it, send it, replace it or turn it off. */
export function SignupLinkCard({ link, teamName }: { link: string | null; teamName: string }) {
  return (
    <Card title="Sign-up link">
      <p className="text-sm text-slate-600">
        One link for everyone. People fill in their own details, pick their subteam and role, and choose a password. They get in once a captain or lead mentor
        approves them on the <strong>Dashboard</strong> or in <strong>Members</strong>.
      </p>
      {link ? (
        <>
          <CopyField value={link} />
          <div className="mt-3 flex flex-wrap gap-2">
            <ShareButton url={link} title={`Join ${teamName}`} />
            <form action={createJoinLink}>
              <ConfirmButton message="Make a new link? The current one stops working. People who already signed up keep waiting for approval.">Replace link</ConfirmButton>
            </form>
            <form action={turnOffJoinLink}>
              <ConfirmButton message="Turn the link off? Nobody can sign up with it anymore. People who already signed up keep waiting for approval.">Turn off</ConfirmButton>
            </form>
          </div>
          <p className="mt-2 text-xs text-slate-500">It works until you replace it or turn it off.</p>
        </>
      ) : (
        <form action={createJoinLink} className="mt-3">
          <SubmitButton pendingText="Creating…">Create sign-up link</SubmitButton>
        </form>
      )}
    </Card>
  );
}
