import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { logout } from "@/actions/auth";
import { cancelSignup } from "@/actions/signups";
import { AuthShell } from "@/components/auth-shell";
import { AutoRefresh, ConfirmButton, SubmitButton } from "@/components/client";
import { ApprovalPrompt } from "@/components/push-toggle";
import { getUser, homeFor } from "@/lib/auth";
import { firstName } from "@/lib/format";
import { vapidPublicKey } from "@/lib/push";
import { roleChoiceLabel } from "@/lib/roles";
import { mySignup } from "@/lib/signups";

export const metadata: Metadata = { title: "Waiting for approval", robots: { index: false } };

/** After signing up. Once they're approved this device is logged in, and the page opens the app by itself. */
export default async function WaitingPage() {
  const user = await getUser();
  if (user) redirect(homeFor(user));
  const mine = await mySignup();
  if (!mine) {
    return (
      <AuthShell
        title="No request is waiting"
        subtitle="If you were approved, log in with your email and password. Otherwise your request was cancelled or not approved: ask a captain, or open the sign-up link again to start over."
      >
        <Link href="/login" className="btn btn-primary w-full">
          Log in
        </Link>
      </AuthShell>
    );
  }
  const asked = [roleChoiceLabel(mine.role), mine.details.subteams.join(", ")].filter(Boolean).join(" · ");
  return (
    <AuthShell
      title={`Almost there, ${firstName(mine.name)}!`}
      subtitle="Your details were sent. Once a captain or lead mentor approves you, this page opens the app by itself. You can also close it and log in later with your email and password."
    >
      <AutoRefresh seconds={10} />
      <dl className="mb-4 rounded-xl bg-slate-50 px-4 py-3 text-sm">
        <dt className="text-xs font-medium text-slate-500">You asked to join as</dt>
        <dd className="font-medium text-slate-900">{asked}</dd>
        <dd className="text-slate-600">{mine.email}</dd>
      </dl>
      <ApprovalPrompt publicKey={await vapidPublicKey()} saved={!!mine.has_push} />
      <div className="mt-4 flex justify-between gap-2 border-t border-slate-100 pt-3">
        <form action={cancelSignup}>
          <ConfirmButton message="Cancel your request? Everything you filled in is deleted, and you can fill in the form again." className="btn btn-ghost btn-sm">
            Cancel request
          </ConfirmButton>
        </form>
        <form action={logout}>
          <SubmitButton className="btn btn-ghost btn-sm">Use another account</SubmitButton>
        </form>
      </div>
    </AuthShell>
  );
}
