"use server";

import { revalidatePath } from "next/cache";
import { requireCaptain } from "@/lib/auth";
import { all, one, run, tx } from "@/lib/db";
import { DATE_RE, TIME_RE, int, str, type FormState } from "@/lib/forms";
import { randomToken, verifyPassword } from "@/lib/password";
import { meetingWindow, resyncSchedule, type Meeting } from "@/lib/meetings";
import { saveMentorPlans } from "@/lib/mentors";
import { today } from "@/lib/periods";
import { getSettings, setSetting } from "@/lib/settings";
import { isSlackWebhook, postToSlack } from "@/lib/slack";
import { isValidTimeZone } from "@/lib/timeutil";

export async function saveSettings(_: FormState, fd: FormData): Promise<FormState> {
  await requireCaptain();
  const teamName = str(fd, "team_name");
  const timezone = str(fd, "timezone");
  const grace = int(fd, "late_grace_min");
  const rsvpHours = int(fd, "rsvp_open_hours");
  const remindHours = int(fd, "rsvp_reminder_hours");
  const closeHours = int(fd, "rsvp_close_hours");
  const selfCheckout = int(fd, "member_self_checkout_min");
  const leadCheckout = int(fd, "lead_checkout_reminder_min");
  const remindEvery = int(fd, "checkout_remind_every_hours");
  const missedAfter = int(fd, "missed_checkout_hours");
  const mentorRemind = int(fd, "mentor_reminder_hours");
  const closingAlert = int(fd, "closing_alert_hours");
  const checkinEvery = int(fd, "checkin_remind_every_hours");
  const ridesAlert = int(fd, "rides_alert_hours");
  const ridesRemind = int(fd, "rides_remind_every_hours");
  const bus1 = str(fd, "bus_1_reminder");
  const bus70 = str(fd, "bus_70_reminder");
  const daysAhead = int(fd, "schedule_days_ahead");
  const alertMin = int(fd, "missing_alert_min");
  const rotate = int(fd, "qr_rotate_min");
  const flagAbsences = int(fd, "flag_absences");
  const flagLates = int(fd, "flag_lates");

  if (!teamName) return { error: "Enter a team name." };
  if (!isValidTimeZone(timezone)) return { error: "Unknown time zone. Use a name like Asia/Jerusalem." };
  if (grace === null || grace < 0 || grace > 120) return { error: "Late grace must be 0–120 minutes." };
  if (alertMin === null || alertMin < 1 || alertMin > 120) return { error: "The missing-members alert must be 1–120 minutes after the start." };
  if (rsvpHours === null || rsvpHours < 1 || rsvpHours > 336) return { error: "RSVP window must be 1–336 hours." };
  if (remindHours === null || remindHours < 0 || remindHours > 168) {
    return { error: "Remind every 1–168 hours, or 0 to turn reminders off." };
  }
  if (closeHours === null || closeHours < 0 || closeHours >= rsvpHours) {
    return { error: `Answers must close 0 (never) or fewer hours before than the RSVP window (${rsvpHours}).` };
  }
  if (selfCheckout === null || selfCheckout < 0 || selfCheckout > 240) return { error: "Members can check themselves out 0–240 minutes after the meeting ends." };
  if (leadCheckout === null || leadCheckout < 0 || leadCheckout > 60) {
    return { error: "Remind leads to check out their members 1–60 minutes before the meeting ends, or 0 to turn it off." };
  }
  if (remindEvery === null || remindEvery < 0 || remindEvery > 24) return { error: "Remind about check-outs every 1–24 hours, or 0 to turn it off." };
  if (missedAfter === null || missedAfter < 1 || missedAfter > 48) return { error: "Mark a missed check-out 1–48 hours after the meeting ends." };
  if (mentorRemind === null || mentorRemind < 0 || mentorRemind > 24) return { error: "Remind mentors 1–24 hours before their visit, or 0 to turn it off." };
  if (closingAlert === null || closingAlert < 0 || closingAlert > 168) {
    return { error: "Alert about a meeting with no mentor until close 1–168 hours before it, or 0 to turn it off." };
  }
  if (checkinEvery === null || checkinEvery < 0 || checkinEvery > 24) return { error: "Repeat the check-in reminder every 1–24 hours, or 0 for just one." };
  if (ridesAlert === null || ridesAlert < 0 || ridesAlert > 12) return { error: "Send who has no ride 1–12 hours before the meeting ends, or 0 to turn it off." };
  if (ridesRemind === null || ridesRemind < 0 || ridesRemind > 48) return { error: "Remind about signing up for a ride every 1–48 hours, or 0 to turn it off." };
  if (!TIME_RE.test(bus1) || !TIME_RE.test(bus70)) return { error: "Pick a reminder time for each bus route." };
  if (daysAhead === null || daysAhead < 7 || daysAhead > 90) return { error: "Plan meetings 7–90 days ahead." };
  if (rotate === null || rotate < 1 || rotate > 60) return { error: "The QR code must change every 1–60 minutes." };
  if (flagAbsences === null || flagAbsences < 0 || flagAbsences > 30) return { error: "Absences to flag must be 0–30 (0 turns it off)." };
  if (flagLates === null || flagLates < 0 || flagLates > 30) return { error: "Late arrivals to flag must be 0–30 (0 turns it off)." };

  await setSetting("team_name", teamName);
  await setSetting("timezone", timezone);
  await setSetting("late_grace_min", grace);
  await setSetting("missing_alert_min", alertMin);
  await setSetting("rsvp_open_hours", rsvpHours);
  await setSetting("rsvp_reminder_hours", remindHours);
  await setSetting("rsvp_close_hours", closeHours);
  await setSetting("member_self_checkout_min", selfCheckout);
  await setSetting("lead_checkout_reminder_min", leadCheckout);
  await setSetting("checkout_remind_every_hours", remindEvery);
  await setSetting("missed_checkout_hours", missedAfter);
  await setSetting("mentor_reminder_hours", mentorRemind);
  await setSetting("closing_alert_hours", closingAlert);
  await setSetting("checkin_remind_every_hours", checkinEvery);
  await setSetting("rides_alert_hours", ridesAlert);
  await setSetting("rides_remind_every_hours", ridesRemind);
  await setSetting("bus_1_reminder", bus1);
  await setSetting("bus_70_reminder", bus70);
  await setSetting("schedule_days_ahead", daysAhead);
  await setSetting("qr_rotate_min", rotate);
  await setSetting("flag_absences", flagAbsences);
  await setSetting("flag_lates", flagLates);
  revalidatePath("/", "layout");
  return { message: "Settings saved." };
}

export async function saveSlack(_: FormState, fd: FormData): Promise<FormState> {
  await requireCaptain();
  const url = str(fd, "slack_webhook_url");
  const hours = int(fd, "slack_lead_hours");
  if (url && !isSlackWebhook(url)) return { error: "That isn't a Slack webhook address. It starts with https://hooks.slack.com/" };
  if (hours === null || hours < 1 || hours > 24) return { error: "Send the summary 1–24 hours before the meeting." };
  await setSetting("slack_webhook_url", url);
  await setSetting("slack_lead_hours", hours);
  revalidatePath("/settings");
  return { message: url ? "Saved. Use “Send a test message” to check it." : "Saved. Slack messages are off." };
}

export async function sendSlackTest(): Promise<FormState> {
  await requireCaptain();
  const { slack_webhook_url, slack_lead_hours, team_name } = await getSettings();
  if (!slack_webhook_url) return { error: "Save a Slack webhook address first." };
  try {
    await postToSlack(
      slack_webhook_url,
      `:wave: ${team_name} is connected. ${slack_lead_hours} hours before each meeting, this channel gets a list of who can't come and who will be late.`,
    );
  } catch (err) {
    console.error("[orbit] Slack test failed", err);
    return { error: "Slack didn't accept the message. Check the webhook address." };
  }
  return { message: "Sent. Check the Slack channel." };
}

function readSeason(fd: FormData) {
  const name = str(fd, "name");
  const kind = str(fd, "kind") === "in_season" ? "in_season" : "off_season";
  const start = str(fd, "start_date");
  const end = str(fd, "end_date");
  if (!name) return { error: "Name the season." } as const;
  if (!DATE_RE.test(start) || !DATE_RE.test(end) || end < start) return { error: "Pick a start date and a later end date." } as const;
  return { name, kind, start, end };
}

export async function addSeason(_: FormState, fd: FormData): Promise<FormState> {
  await requireCaptain();
  const s = readSeason(fd);
  if ("error" in s) return { error: s.error };
  await run("INSERT INTO seasons (name, kind, start_date, end_date) VALUES (?, ?, ?, ?)", s.name, s.kind, s.start, s.end);
  await resyncSchedule();
  revalidatePath("/", "layout");
  return { message: "Season added." };
}

export async function updateSeason(id: number, _: FormState, fd: FormData): Promise<FormState> {
  await requireCaptain();
  const s = readSeason(fd);
  if ("error" in s) return { error: s.error };
  await run("UPDATE seasons SET name = ?, kind = ?, start_date = ?, end_date = ? WHERE id = ?", s.name, s.kind, s.start, s.end, id);
  await resyncSchedule();
  revalidatePath("/", "layout");
  return { message: "Saved." };
}

export async function deleteSeason(fd: FormData) {
  await requireCaptain();
  await run("DELETE FROM seasons WHERE id = ?", Number(fd.get("id")));
  await resyncSchedule();
  revalidatePath("/", "layout");
}

export async function regenerateDisplayKey() {
  await requireCaptain();
  await setSetting("display_key", randomToken());
  revalidatePath("/settings");
}

/**
 * Clears the team's history: every meeting that has ended (with its RSVPs, attendance corrections and
 * volunteers, which go with it), every finished check-in (all hours), mentors' past visits, and captain alerts. Members and
 * their details and notes, settings, seasons, the weekly schedule, upcoming meetings and anyone checked
 * in right now are kept. Needs the captain's own password.
 */
export async function wipeHistory(_: FormState, fd: FormData): Promise<FormState> {
  const me = await requireCaptain();
  const row = await one<{ password_hash: string | null }>("SELECT password_hash FROM users WHERE id = ?", me.id);
  if (!verifyPassword(str(fd, "password"), row?.password_hash)) return { error: "That password isn't right. Nothing was deleted." };

  const now = new Date();
  // Past days stay saved, as empty: without their check-ins, mentors' old visits would all look missed.
  await saveMentorPlans(now);
  const ended = (await all<Meeting>("SELECT * FROM meetings WHERE date <= ?", today())).filter((m) => meetingWindow(m).end <= now).map((m) => m.id);
  const counts = await tx(async () => {
    let meetings = 0;
    for (let i = 0; i < ended.length; i += 500) {
      const ids = ended.slice(i, i + 500);
      meetings += (await run(`DELETE FROM meetings WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids)).changes;
    }
    const visits = (await run("DELETE FROM visits WHERE check_out IS NOT NULL")).changes;
    await run("DELETE FROM mentor_visit_log");
    await run("DELETE FROM alerts");
    return { meetings, visits };
  });
  console.info(`[orbit] history cleared by user ${me.id}: ${counts.meetings} meetings, ${counts.visits} check-ins`);
  revalidatePath("/", "layout");
  return {
    message: `History cleared: ${counts.meetings} past meetings (with their RSVPs and attendance) and ${counts.visits} check-ins were deleted. Members, settings and upcoming meetings were kept.`,
  };
}
