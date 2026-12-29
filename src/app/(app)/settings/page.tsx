import type { Metadata } from "next";
import { headers } from "next/headers";
import { addSeason, deleteSeason, regenerateDisplayKey, saveSettings, saveSlack, sendSlackTest, updateSeason, wipeHistory } from "@/actions/settings";
import { ActionForm, ConfirmButton, CopyField, SubmitButton } from "@/components/client";
import { PushToggle } from "@/components/push-toggle";
import { Badge, Card, Field, PageHeader } from "@/components/ui";
import { requireCaptain } from "@/lib/auth";
import { fmtDate } from "@/lib/format";
import { listSeasons, today } from "@/lib/periods";
import { vapidPublicKey } from "@/lib/push";
import { appOrigin } from "@/lib/qr";
import { getSettings } from "@/lib/settings";
import { TimeInput } from "@/components/time-input";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  await requireCaptain();
  const s = await getSettings();
  const seasons = await listSeasons();
  const t = today();
  const displayUrl = `${appOrigin(await headers())}/qr?k=${s.display_key}`;
  const publicKey = await vapidPublicKey();

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader title="Settings" />

      <Card title="Team and attendance rules">
        <ActionForm action={saveSettings} className="grid gap-4 sm:grid-cols-2">
          <Field label="Team name">
            <input name="team_name" defaultValue={s.team_name} required className="input" />
          </Field>
          <Field label="Time zone">
            <input name="timezone" defaultValue={s.timezone} required className="input" />
          </Field>
          <Field label="Late after (minutes)" hint="Check-ins more than this long after the start count as late.">
            <input name="late_grace_min" type="number" min={0} max={120} defaultValue={s.late_grace_min} className="input" />
          </Field>
          <Field label="Missing-members alert (minutes after start)" hint="Captains get a list of everyone who hasn't checked in yet.">
            <input name="missing_alert_min" type="number" min={1} max={120} defaultValue={s.missing_alert_min} className="input" />
          </Field>
          <Field label="Ask for RSVPs (hours before)" hint="When the question appears on members' home screens.">
            <input name="rsvp_open_hours" type="number" min={1} max={336} defaultValue={s.rsvp_open_hours} className="input" />
          </Field>
          <Field
            label="Remind who hasn't answered every (hours)"
            hint="A phone notification, repeated this often until they answer or answers close. None between 22:00 and 07:00. 0 turns it off."
          >
            <input name="rsvp_reminder_hours" type="number" min={0} max={168} defaultValue={s.rsvp_reminder_hours} className="input" />
          </Field>
          <Field
            label="Close answers (hours before)"
            hint="After this, members who didn't answer can't, and captains get the list. “Coming” can still switch to “Late” until the start. 0 = no deadline."
          >
            <input name="rsvp_close_hours" type="number" min={0} max={335} defaultValue={s.rsvp_close_hours} className="input" />
          </Field>
          <Field
            label="Members check themselves out from (minutes after the meeting ends)"
            hint="Before that, members tap Ask to be excused and their subteam lead or a captain OKs it. 0: as soon as the meeting ends."
          >
            <input name="member_self_checkout_min" type="number" min={0} max={240} defaultValue={s.member_self_checkout_min} className="input" />
          </Field>
          <Field
            label="Remind leads to check out their members (minutes before the end)"
            hint="Before every meeting ends, the captains, lead mentors and subteam leads who are there get which of their subteam's members are still checked in. 0 turns it off."
          >
            <input name="lead_checkout_reminder_min" type="number" min={0} max={60} defaultValue={s.lead_checkout_reminder_min} className="input" />
          </Field>
          <Field
            label="Remind who's still checked in every (hours)"
            hint="After the day's last meeting ends, captains and subteam leads get who still needs checking out, this often. 0 turns it off."
          >
            <input name="checkout_remind_every_hours" type="number" min={0} max={24} defaultValue={s.checkout_remind_every_hours} className="input" />
          </Field>
          <Field
            label="Mark as left without checking out after (hours)"
            hint="This long after the meeting ends, anyone still checked in is checked out at the meeting's end time and marked as not checked out. Captains and subteam leads get the list."
          >
            <input name="missed_checkout_hours" type="number" min={1} max={48} defaultValue={s.missed_checkout_hours} className="input" />
          </Field>
          <Field
            label="Mentor visit reminder (hours before)"
            hint="Each mentor gets a reminder this long before each visit they planned, so they can say if they can't make it. Not 22:00–07:00. 0 turns it off."
          >
            <input name="mentor_reminder_hours" type="number" min={0} max={24} defaultValue={s.mentor_reminder_hours} className="input" />
          </Field>
          <Field
            label="No mentor until close: alert (hours before)"
            hint="A weekly meeting where no mentor's visit is marked Until close, or goes on for more than an hour after it ends, is flagged red for captains and lead mentors, and for mentors in the Calendar. Meetings that end before 16:00 on Sunday to Thursday don't need one. Captains and lead mentors also get an alert this long before it, or as soon as the last such mentor cancels. Not 22:00–07:00. 0 turns the alert off."
          >
            <input name="closing_alert_hours" type="number" min={0} max={168} defaultValue={s.closing_alert_hours} className="input" />
          </Field>
          <Field
            label="Check-in reminder, repeat every (hours)"
            hint="Mentors with a planned visit, and members coming late to a weekly meeting every time, get a check-in reminder when they said they'd arrive, then again this often until they check in, their visit is over or the meeting ends. 0 sends just the first."
          >
            <input name="checkin_remind_every_hours" type="number" min={0} max={24} defaultValue={s.checkin_remind_every_hours} className="input" />
          </Field>
          <Field
            label="Rides: who has no ride, hours before the end"
            hint="For meetings with rides home: captains and subteam leads get who hasn't signed up for a ride (or is still on a waiting list) this long before the meeting ends. 0 turns it off."
          >
            <input name="rides_alert_hours" type="number" min={0} max={12} defaultValue={s.rides_alert_hours} className="input" />
          </Field>
          <Field
            label="Rides: remind who hasn't signed up every (hours)"
            hint="Everyone who answered Coming or Late to a meeting with rides home, and mentors with a visit during it, but haven't signed up for a ride: this long after they answered (or when the meeting starts, if that's sooner), then this often until they sign up or the meeting ends. None between 22:00 and 07:00. 0 turns it off."
          >
            <input name="rides_remind_every_hours" type="number" min={0} max={48} defaultValue={s.rides_remind_every_hours} className="input" />
          </Field>
          <Field label="Bus reminders" hint="Students signed up for each bus who haven't checked out yet get a reminder to go at this time.">
            <span className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              <span className="inline-flex items-center gap-2">
                Route 1 <TimeInput name="bus_1_reminder" defaultValue={s.bus_1_reminder} required aria-label="Bus route 1 reminder" />
              </span>
              <span className="inline-flex items-center gap-2">
                Route 70 <TimeInput name="bus_70_reminder" defaultValue={s.bus_70_reminder} required aria-label="Bus route 70 reminder" />
              </span>
            </span>
          </Field>
          <Field
            label="Create off-season meetings (days ahead)"
            hint="For weekly meetings. In-season ones are created up to the end of the season, and daily ones for all their dates."
          >
            <input name="schedule_days_ahead" type="number" min={7} max={90} defaultValue={s.schedule_days_ahead} className="input" />
          </Field>
          <Field label="QR code changes every (minutes)" hint="A scan still works for 45 seconds after the code changes.">
            <input name="qr_rotate_min" type="number" min={1} max={60} defaultValue={s.qr_rotate_min} className="input" />
          </Field>
          <Field label="Flag after this many absences" hint="In the last 30 days, with or without notice. Shown under Needs attention. 0 turns it off.">
            <input name="flag_absences" type="number" min={0} max={30} defaultValue={s.flag_absences} className="input" />
          </Field>
          <Field label="Flag after this many late arrivals" hint="In the last 30 days. 0 turns it off.">
            <input name="flag_lates" type="number" min={0} max={30} defaultValue={s.flag_lates} className="input" />
          </Field>
          <div className="sm:col-span-2">
            <SubmitButton pendingText="Saving…">Save settings</SubmitButton>
          </div>
        </ActionForm>
      </Card>

      <Card title="Alerts on this device">
        <p className="mb-3 text-sm text-slate-600">
          Get a notification {s.missing_alert_min} minutes after each meeting starts, listing everyone who hasn&apos;t checked in. Turn this on
          for each phone or computer you want alerts on. On iPhone it works in the app installed on the Home Screen.
        </p>
        <PushToggle publicKey={publicKey} />
      </Card>

      <Card title="Slack" actions={s.slack_webhook_url ? <Badge tone="green">Connected</Badge> : <Badge>Off</Badge>}>
        <p className="mb-3 text-sm text-slate-600">
          Before each meeting, post who can&apos;t come and who will be late (with how late) to a Slack channel. Reasons stay in the app. Paste the
          channel&apos;s incoming webhook address; the README explains how to create one.
        </p>
        <ActionForm action={saveSlack} className="grid gap-4 sm:grid-cols-3">
          <Field label="Webhook address" className="sm:col-span-2" hint="Starts with https://hooks.slack.com/. Leave empty to turn Slack off.">
            <input name="slack_webhook_url" type="url" defaultValue={s.slack_webhook_url ?? ""} placeholder="https://hooks.slack.com/services/…" className="input" />
          </Field>
          <Field label="Send (hours before)">
            <input name="slack_lead_hours" type="number" min={1} max={24} defaultValue={s.slack_lead_hours} className="input" />
          </Field>
          <div className="sm:col-span-3">
            <SubmitButton className="btn btn-secondary" pendingText="Saving…">
              Save
            </SubmitButton>
          </div>
        </ActionForm>
        {s.slack_webhook_url && (
          <ActionForm action={sendSlackTest} className="mt-3">
            <SubmitButton className="btn btn-secondary btn-sm" pendingText="Sending…">
              Send a test message
            </SubmitButton>
          </ActionForm>
        )}
      </Card>

      <Card title="Seasons" actions={<span className="text-xs text-slate-500">Used for hour totals and attendance</span>}>
        <ul className="mb-5 space-y-3">
          {seasons.map((season) => {
            const current = season.start_date <= t && season.end_date >= t;
            return (
              <li key={season.id} className="rounded-xl border border-slate-200 p-3">
                <div className="mb-2 flex items-center gap-2 text-sm">
                  <span className="font-semibold">{season.name}</span>
                  <Badge tone={season.kind === "in_season" ? "blue" : "gray"}>{season.kind === "in_season" ? "In-season" : "Off-season"}</Badge>
                  {current && <Badge tone="green">Current</Badge>}
                  <span className="ml-auto text-xs text-slate-500">
                    {fmtDate(season.start_date, true)} – {fmtDate(season.end_date, true)}
                  </span>
                </div>
                <ActionForm action={updateSeason.bind(null, season.id)} className="flex flex-wrap items-end gap-2">
                  <input name="name" defaultValue={season.name} required className="input w-40 py-1.5" aria-label="Name" />
                  <select name="kind" defaultValue={season.kind} className="input w-auto py-1.5" aria-label="Kind">
                    <option value="off_season">Off-season</option>
                    <option value="in_season">In-season</option>
                  </select>
                  <input name="start_date" type="date" defaultValue={season.start_date} className="input w-auto py-1.5" aria-label="Start" />
                  <input name="end_date" type="date" defaultValue={season.end_date} className="input w-auto py-1.5" aria-label="End" />
                  <SubmitButton className="btn btn-secondary btn-sm">Save</SubmitButton>
                </ActionForm>
                <form action={deleteSeason} className="mt-2">
                  <input type="hidden" name="id" value={season.id} />
                  <ConfirmButton message={`Delete ${season.name}? Hours and check-ins are kept.`} className="text-xs text-rose-600 hover:underline">
                    Delete season
                  </ConfirmButton>
                </form>
              </li>
            );
          })}
        </ul>
        <div className="mb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">Add a season</div>
        <ActionForm action={addSeason} className="flex flex-wrap items-end gap-2">
          <input name="name" placeholder="e.g. 2027 Season" required className="input w-40 py-1.5" aria-label="Name" />
          <select name="kind" className="input w-auto py-1.5" aria-label="Kind" defaultValue="in_season">
            <option value="off_season">Off-season</option>
            <option value="in_season">In-season</option>
          </select>
          <input name="start_date" type="date" required className="input w-auto py-1.5" aria-label="Start" />
          <input name="end_date" type="date" required className="input w-auto py-1.5" aria-label="End" />
          <SubmitButton className="btn btn-primary btn-sm">Add</SubmitButton>
        </ActionForm>
      </Card>

      <Card title="Check-in screen link">
        <p className="text-sm text-slate-600">
          Opens the rotating check-in code without logging in. Use it on a TV in the workshop, or embed it in the meeting slide (for example
          with PowerPoint&apos;s Web Viewer add-in). Anyone with this link can show the code, so share it only with captains.
        </p>
        <CopyField value={displayUrl} />
        <form action={regenerateDisplayKey} className="mt-3">
          <ConfirmButton message="Make a new link? The old link stops working immediately." className="btn btn-secondary btn-sm">
            Make a new link
          </ConfirmButton>
        </form>
      </Card>

      <Card title="Clear history" className="border-rose-200">
        <p className="text-sm text-slate-600">
          Deletes every meeting that has already ended, with its RSVPs and attendance, and every finished check-in, which resets
          everyone&apos;s hours. Members and their details, captain notes, settings, seasons, the weekly schedule, upcoming meetings
          and anyone checked in right now are kept. This can&apos;t be undone, so download the{" "}
          <a href="/hours" className="link">
            hours CSV
          </a>{" "}
          first if you want a copy.
        </p>
        <ActionForm action={wipeHistory} className="mt-4 flex flex-wrap items-end gap-2">
          <Field label="Your password" className="min-w-0 flex-1 sm:max-w-xs">
            <input name="password" type="password" autoComplete="current-password" required className="input" />
          </Field>
          <ConfirmButton message="Delete all past meetings, RSVPs, attendance and hours? This can't be undone." className="btn btn-danger">
            Clear history
          </ConfirmButton>
        </ActionForm>
      </Card>
    </div>
  );
}
