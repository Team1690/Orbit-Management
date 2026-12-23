import { all, run } from "./db";
import { fmtTime } from "./format";
import { meetingWindow, meetingsOn } from "./meetings";
import { mentorPlan, type PlanEntry } from "./mentors";
import { pushToCaptains, pushToUsers } from "./push";
import { getSettings } from "./settings";
import { localParts, zonedToUtc } from "./timeutil";

// Members don't check themselves out: captains, lead mentors and subteam leads do. For everyone still
// checked in after the day's last meeting ended (the "reference end"; for a visit on a day without a
// meeting, its check-in time):
//   every `checkout_remind_every_hours` hours: captains (and lead mentors with alerts on) get the list,
//                and each subteam lead gets their own subteam's part of it;
//   after `missed_checkout_hours` hours: the visit is closed at the reference end and marked 'missed'
//                ("left without checking out", shown on the member's page and the meeting sheet), and
//                the same people get that final list.
// Someone who asked to be excused is marked "(asked to leave)" in the reminders; if nobody OKs it by
// then, they're excused as of the time they asked instead of being marked missed.
// Mentors check themselves out, so they also get their own "still checked in?" with every reminder until
// they do, and a note when they're marked missed; their announced visit's end counts as a reference end too.
// In the lists captains get, mentors come last under "Mentors".
// visits.checkout_reminders counts the reminders already sent for a visit. Called every minute.

const HOUR = 3_600_000;

type OpenVisit = {
  id: number;
  user_id: number;
  check_in: string;
  checkout_reminders: number;
  excuse_requested_at: string | null;
  name: string;
  role: string;
  subteam: string | null;
};

/**
 * The end of the last meeting on the visit's day that ends after the check-in, or else the check-in itself.
 * For a mentor, the end of a visit they announced for that day counts too, so a mentor who forgets to
 * check out on a day without a meeting is still credited until they said they'd leave.
 */
async function referenceEnds(visits: OpenVisit[], timezone: string) {
  const endsByDay = new Map<string, number[]>();
  const plans = new Map<string, PlanEntry[]>();
  const out = new Map<number, number>();
  for (const v of visits) {
    const checkIn = Date.parse(v.check_in);
    const day = localParts(new Date(checkIn), timezone).date;
    if (!endsByDay.has(day)) endsByDay.set(day, (await meetingsOn(day)).map((m) => meetingWindow(m).end.getTime()));
    let ends = endsByDay.get(day)!;
    if (v.role === "mentor") {
      if (!plans.has(day)) plans.set(day, (await mentorPlan(day, 1))[0].entries);
      const announced = plans.get(day)!.filter((e) => e.mentorId === v.user_id && !e.skipped);
      ends = [...ends, ...announced.map((e) => zonedToUtc(day, e.end, timezone).getTime())];
    }
    const after = ends.filter((end) => end > checkIn);
    out.set(v.id, after.length ? Math.max(...after) : checkIn);
  }
  return out;
}

/** Mentors check themselves out, so they hear about it themselves: with each reminder while still checked in, and when it's done for them. */
async function tellMentor(v: OpenVisit, ref: number, closed: boolean) {
  const checkedIn = fmtTime(v.check_in);
  const payload = !closed
    ? {
        title: "Still checked in?",
        body: `You checked in at ${checkedIn}. Check out on your home screen when you leave.`,
      }
    : ref === Date.parse(v.check_in)
      ? {
          title: "You were checked out",
          body: `You were still checked in from ${checkedIn}, with no meeting or visit planned that day, so no hours were counted. Add your leave time on your home screen.`,
        }
      : {
          title: "You were checked out",
          body: `You were still checked in, so you were checked out at ${fmtTime(new Date(ref))}. If you left at another time, fix it on your home screen.`,
        };
  await pushToUsers([v.user_id], { ...payload, url: "/", tag: `checkout-${v.id}` }).catch((err) => console.error("[orbit] mentor check-out push failed", err));
}

/** Sends a list to captains, and to each subteam lead the part of it that is their own subteam (students only). */
async function notify(people: OpenVisit[], title: (n: number) => string, body: (names: string) => string, kind: string, now: Date) {
  const names = (list: OpenVisit[]) =>
    [...list]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((p) => (p.excuse_requested_at ? `${p.name} (asked to leave)` : p.name))
      .join(", ");
  const t = title(people.length);
  // Students first, then mentors under their own heading.
  const mentors = people.filter((p) => p.role === "mentor");
  const b = body([names(people.filter((p) => p.role !== "mentor")), mentors.length ? `Mentors: ${names(mentors)}` : ""].filter(Boolean).join(". "));
  await run("INSERT INTO alerts (kind, title, body, created_at) VALUES (?, ?, ?, ?)", kind, t, b, now.toISOString());
  await pushToCaptains({ title: t, body: b, url: "/dashboard", tag: kind }).catch((err) => console.error(`[orbit] ${kind} push failed`, err));

  const bySubteam = new Map<string, OpenVisit[]>();
  for (const p of people) if (p.role !== "mentor" && p.subteam) bySubteam.set(p.subteam, [...(bySubteam.get(p.subteam) ?? []), p]);
  for (const [subteam, list] of bySubteam) {
    const leads = (
      await all<{ id: number }>("SELECT id FROM users WHERE active = 1 AND role = 'member' AND subteam_lead = 1 AND subteam = ?", subteam)
    ).map((u) => u.id);
    if (leads.length === 0) continue;
    await pushToUsers(leads, { title: `${subteam}: ${title(list.length)}`, body: body(names(list)), url: "/subteam", tag: `${kind}-${subteam}` }).catch((err) =>
      console.error(`[orbit] ${kind} push to subteam leads failed`, err),
    );
  }
}

export async function sendCheckoutFollowUps(now = new Date()) {
  const { checkout_remind_every_hours: every, missed_checkout_hours: missedAfter, timezone } = await getSettings();
  const open = await all<OpenVisit>(
    `SELECT v.id, v.user_id, v.check_in, v.checkout_reminders, v.excuse_requested_at, u.name, u.role, u.subteam
       FROM visits v JOIN users u ON u.id = v.user_id WHERE v.check_out IS NULL`,
  );
  if (open.length === 0) return;
  const refs = await referenceEnds(open, timezone);

  const missed: OpenVisit[] = [];
  const remind: OpenVisit[] = [];
  for (const v of open) {
    const ref = refs.get(v.id)!;
    const elapsed = now.getTime() - ref;
    if (elapsed <= 0) continue;
    if (elapsed >= missedAfter * HOUR && v.excuse_requested_at) {
      // They asked to be excused but nobody OK'd it: excused as of the time they asked.
      await run("UPDATE visits SET check_out = ?, out_method = 'excused' WHERE id = ? AND check_out IS NULL", v.excuse_requested_at, v.id);
    } else if (elapsed >= missedAfter * HOUR) {
      // Left without being checked out: credited until the meeting ended, and marked so.
      const closed = await run("UPDATE visits SET check_out = ?, out_method = 'missed' WHERE id = ? AND check_out IS NULL", new Date(ref).toISOString(), v.id);
      if (closed.changes > 0) {
        missed.push(v);
        if (v.role === "mentor") await tellMentor(v, ref, true);
      }
    } else if (every > 0 && elapsed >= every * HOUR) {
      const due = Math.floor(elapsed / (every * HOUR));
      const claimed = await run("UPDATE visits SET checkout_reminders = ? WHERE id = ? AND checkout_reminders < ? AND check_out IS NULL", due, v.id, due);
      if (claimed.changes > 0) {
        remind.push(v);
        if (v.role === "mentor") await tellMentor(v, ref, false);
      }
    }
  }

  if (remind.length) {
    await notify(
      remind,
      (n) => `${n} still checked in`,
      (names) => `The meeting is over. Check them out when they leave: ${names}.`,
      "checkout_reminder",
      now,
    );
  }
  if (missed.length) {
    await notify(
      missed,
      (n) => `${n} left without being checked out`,
      (names) => `${names}. Marked "left without checking out" and credited until the meeting ended.`,
      "missed_checkout",
      now,
    );
  }
  if (remind.length || missed.length) console.info(`[orbit] check-out follow-up: ${remind.length} reminded, ${missed.length} marked missed`);
}
