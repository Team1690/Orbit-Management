"use server";

import { revalidatePath } from "next/cache";
import { getUser, requireUser } from "@/lib/auth";
import { run } from "@/lib/db";
import { SUBTEAMS } from "@/lib/members";
import { pushToUsers, saveSubscription } from "@/lib/push";
import { mySignup, saveSignupPush } from "@/lib/signups";

type SubscriptionJSON = { endpoint?: string; keys?: { p256dh?: string; auth?: string } };

// Anyone can turn on notifications for their own devices: captains get alerts, members get RSVP reminders.

export async function savePushSubscription(sub: SubscriptionJSON) {
  if (!sub.endpoint?.startsWith("https://") || !sub.keys?.p256dh || !sub.keys.auth) return { ok: false };
  const keys = { endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth };
  // Someone who signed up and waits for approval: kept with their sign-up until then.
  const signup = (await getUser()) ? null : await mySignup();
  if (signup) await saveSignupPush(signup.id, keys);
  else await saveSubscription((await requireUser()).id, keys);
  return { ok: true };
}

export async function removePushSubscription(endpoint: string) {
  const me = await requireUser();
  await run("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?", endpoint, me.id);
}

/** Lead mentors: turn the captains' alerts on or off (meeting reminders keep coming either way). */
export async function setStaffAlerts(fd: FormData) {
  const me = await requireUser();
  if (me.role !== "mentor" || !me.lead_mentor) return;
  await run("UPDATE users SET staff_alerts = ? WHERE id = ?", fd.get("on") === "1", me.id);
  revalidatePath("/profile");
}

/**
 * Subteam leads (their subteam) and mentors (every subteam they mentor): turn on or off the notification
 * when a student in it can't come, is late or leaves early.
 */
export async function setSubteamAlerts(fd: FormData) {
  const me = await requireUser();
  if (!((me.role === "member" && me.subteam_lead) || (me.role === "mentor" && !me.lead_mentor))) return;
  await run("UPDATE users SET subteam_alerts = ? WHERE id = ?", fd.get("on") === "1", me.id);
  revalidatePath("/profile");
}

/** Lead mentors: the same notification, switched on or off for each main subteam. */
export async function setSubteamAlertChoice(fd: FormData) {
  const me = await requireUser();
  const subteam = String(fd.get("subteam") ?? "");
  if (me.role !== "mentor" || !me.lead_mentor || !SUBTEAMS.includes(subteam)) return;
  if (fd.get("on") === "1") {
    await run("INSERT INTO subteam_alert_choices (user_id, subteam) VALUES (?, ?) ON CONFLICT DO NOTHING", me.id, subteam);
  } else {
    await run("DELETE FROM subteam_alert_choices WHERE user_id = ? AND subteam = ?", me.id, subteam);
  }
  revalidatePath("/profile");
}

/** Sends a test to the caller's own devices. */
export async function sendTestPush() {
  const me = await requireUser();
  const sent = await pushToUsers([me.id], {
    title: "Test notification",
    body: "Notifications from Orbit are working on this device.",
    url: me.role === "captain" ? "/dashboard" : "/",
    tag: "test",
  });
  return { sent };
}
