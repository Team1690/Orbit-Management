import { randomToken } from "./password";
import { all, run } from "./db";

export type Settings = {
  team_name: string;
  timezone: string;
  /** Minutes after the start time before a check-in counts as late. */
  late_grace_min: number;
  /** Minutes after the start when captains get an alert listing everyone not checked in yet. */
  missing_alert_min: number;
  /** How many hours before a meeting members are asked to RSVP. */
  rsvp_open_hours: number;
  /** Members who haven't answered get a reminder every this many hours until answers close (0 = off). */
  rsvp_reminder_hours: number;
  /** Hours before a meeting when answers close and captains get the list of who didn't answer (0 = no deadline). */
  rsvp_close_hours: number;
  /** Members can check themselves out this many minutes after their meeting ends; before that they ask to be excused. */
  member_self_checkout_min: number;
  /** This many minutes before each meeting ends, the captains, lead mentors and subteam leads there are reminded to check out their members (0 = off). */
  lead_checkout_reminder_min: number;
  /** Every this many hours after the day's last meeting ends, captains and subteam leads get who's still checked in (0 = off). */
  checkout_remind_every_hours: number;
  /** This many hours after the day's last meeting ends, anyone still checked in is marked "left without checking out". */
  missed_checkout_hours: number;
  /** Mentors get a reminder this many hours before each visit they announced (0 = off). */
  mentor_reminder_hours: number;
  /** Hours before a weekly meeting when captains and lead mentors hear that no mentor stays until close (0 = off). */
  closing_alert_hours: number;
  /** Mentors with a planned visit, and members who always arrive late to a weekly meeting, get "time to check in" when they're due and every this many hours after (0 = off). */
  checkin_remind_every_hours: number;
  /** Hours before a rides meeting ends when captains and subteam leads get who has no ride home yet (0 = off). */
  rides_alert_hours: number;
  /** People who are coming to a rides meeting but haven't signed up get a reminder this often (0 = off). */
  rides_remind_every_hours: number;
  /** "HH:MM": students signed up for bus route 1 who haven't checked out yet get a reminder then. */
  bus_1_reminder: string;
  /** "HH:MM": the same for bus route 70. */
  bus_70_reminder: string;
  /** How many days ahead off-season meetings are created from the weekly schedule; in-season ones are up to the end of the season. */
  schedule_days_ahead: number;
  /** How often the check-in QR code changes, in minutes. */
  qr_rotate_min: number;
  /** Flag members absent at least this many times in the last 30 days (0 = off). */
  flag_absences: number;
  /** Flag members late at least this many times in the last 30 days (0 = off). */
  flag_lates: number;
  /** Slack incoming webhook that gets the pre-meeting summary; empty = off. */
  slack_webhook_url?: string;
  /** How many hours before each meeting the Slack summary is posted. */
  slack_lead_hours: number;
  /** Mentors count at meetings from this date on (YYYY-MM-DD; set by migration 22); "" = always. */
  mentors_expected_from: string;
  qr_secret: string;
  /** Lets a projector or TV show the check-in QR without a captain logging in. */
  display_key: string;
  /** The secret part of the sign-up link (/join/…); empty = no link. */
  join_token?: string;
  /** Web Push keys, created the first time a captain turns on alerts. */
  vapid_public?: string;
  vapid_private?: string;
};

const DEFAULTS: Omit<Settings, "qr_secret" | "display_key"> = {
  team_name: "Orbit 1690",
  timezone: "Asia/Jerusalem",
  late_grace_min: 1,
  missing_alert_min: 5,
  rsvp_open_hours: 72,
  rsvp_reminder_hours: 24,
  rsvp_close_hours: 6,
  member_self_checkout_min: 15,
  lead_checkout_reminder_min: 10,
  checkout_remind_every_hours: 1,
  missed_checkout_hours: 4,
  mentor_reminder_hours: 3,
  closing_alert_hours: 48,
  checkin_remind_every_hours: 1,
  rides_alert_hours: 2,
  rides_remind_every_hours: 12,
  bus_1_reminder: "20:10",
  bus_70_reminder: "22:00",
  schedule_days_ahead: 21,
  qr_rotate_min: 1,
  flag_absences: 3,
  flag_lates: 3,
  slack_lead_hours: 2,
  mentors_expected_from: "",
};

const NUMERIC = new Set([
  "late_grace_min",
  "missing_alert_min",
  "rsvp_open_hours",
  "rsvp_reminder_hours",
  "rsvp_close_hours",
  "schedule_days_ahead",
  "qr_rotate_min",
  "flag_absences",
  "flag_lates",
  "slack_lead_hours",
  "member_self_checkout_min",
  "lead_checkout_reminder_min",
  "checkout_remind_every_hours",
  "missed_checkout_hours",
  "mentor_reminder_hours",
  "closing_alert_hours",
  "checkin_remind_every_hours",
  "rides_alert_hours",
  "rides_remind_every_hours",
]);

// The last settings read, so tz() can stay synchronous for the date helpers. Refreshed by every
// getSettings() call and loaded at startup (instrumentation.ts). Kept on globalThis because
// instrumentation and the pages load separate copies of this module.
const g = globalThis as typeof globalThis & { __orbitSettings?: Settings };

export async function getSettings(): Promise<Settings> {
  const rows = await all<{ key: string; value: string }>("SELECT key, value FROM settings");
  const stored = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const missing = (["qr_secret", "display_key"] as const).filter((key) => !stored[key]);
  if (missing.length) {
    // Another server instance may be creating them at the same moment: keep whichever is saved first.
    for (const key of missing) {
      await run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING", key, randomToken());
    }
    return getSettings();
  }
  const out: Record<string, string | number> = { ...DEFAULTS };
  for (const [key, value] of Object.entries(stored)) {
    out[key] = NUMERIC.has(key) ? Number(value) : value;
  }
  return (g.__orbitSettings = out as Settings);
}

export async function setSetting(key: keyof Settings, value: string | number) {
  await run(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    key,
    String(value),
  );
  if (g.__orbitSettings) g.__orbitSettings = { ...g.__orbitSettings, [key]: NUMERIC.has(key) ? Number(value) : value };
}

/** The team's time zone, from the most recently read settings. */
export function tz() {
  return g.__orbitSettings?.timezone ?? DEFAULTS.timezone;
}
