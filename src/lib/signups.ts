import { cache } from "react";
import { saveSession, sessionToken, setSessionToken, type SessionUser } from "./auth";
import { all, one, run, tx } from "./db";
import { firstName } from "./format";
import { setMentorSubteams, setTeams } from "./members";
import { hashPassword, randomToken, sha256, verifyPassword } from "./password";
import { pushToCaptains, pushToUsers, saveSubscription } from "./push";
import { canApproveRole, isMentorChoice, roleChoiceLabel, roleFields, type RoleChoice } from "./roles";
import { getSettings, setSetting } from "./settings";

// The sign-up link: one link for everyone (/join/<token>). People fill in their own details and pick their
// subteam and role, and wait in `signups` until a captain or lead mentor approves them. Only then do they
// become a user, so nobody who's waiting shows up anywhere else in the app.
//
// The phone they signed up on already holds a session token. It opens nothing until the approval turns it
// into a session, so that phone is logged in by itself.

export type SignupDetails = {
  /** Main subteams: one for students, any number for mentors. */
  subteams: string[];
  /** Extra teams. */
  teams: string[];
  phone: string | null;
  grade: string | null;
  subject_1: string | null;
  subject_2: string | null;
  birthday: string | null;
  joined_year: number | null;
  shirt_size: string | null;
  parent_name: string | null;
  parent_phone: string | null;
  medical_notes: string | null;
};
export type NewSignup = { name: string; email: string; role: RoleChoice; details: SignupDetails };
export type Signup = NewSignup & { id: number; created_at: string; has_push: number };

type PushSubscriptionKeys = { endpoint: string; p256dh: string; auth: string };

/** More people than this waiting at once means the link got out. */
const MAX_WAITING = 200;

const COLUMNS = "id, name, email, role, details, created_at, (push IS NOT NULL)::int AS has_push";
const parse = (row: Omit<Signup, "details"> & { details: string }): Signup => ({ ...row, details: JSON.parse(row.details) as SignupDetails });

/** The sign-up link's token, or null while there's no link. */
export async function joinToken() {
  return (await getSettings()).join_token || null;
}

/** Makes a sign-up link; an earlier one stops working. */
export async function newJoinToken() {
  await setSetting("join_token", randomToken(12));
}

export async function stopJoinLink() {
  await setSetting("join_token", "");
}

/** Everyone waiting for approval, first come first. `same_name`: a member already has that name. */
export async function waitingSignups() {
  const rows = await all<Omit<Signup, "details"> & { details: string; same_name: number }>(
    `SELECT ${COLUMNS}, (EXISTS (SELECT 1 FROM users u WHERE lower(u.name) = lower(signups.name)))::int AS same_name
       FROM signups ORDER BY created_at, id`,
  );
  return rows.map((r) => ({ ...parse(r), same_name: r.same_name }));
}

/** The sign-up this device is waiting on. */
export const mySignup = cache(async () => {
  const token = await sessionToken();
  const row = token ? await one<Omit<Signup, "details"> & { details: string }>(`SELECT ${COLUMNS} FROM signups WHERE token_hash = ?`, sha256(token)) : undefined;
  return row ? parse(row) : null;
});

/** Saves someone's details until they're approved. Returns why not, if it can't. */
export async function addSignup(s: NewSignup, password: string): Promise<string | null> {
  const passwordHash = hashPassword(password);
  const token = randomToken();
  const problem = await tx(async () => {
    if (await one("SELECT 1 FROM users WHERE lower(email) = ?", s.email)) {
      return "There's already an account with this email. Log in instead, or ask a captain for a link to set a new password.";
    }
    if (await one("SELECT 1 FROM signups WHERE lower(email) = ?", s.email)) {
      return "This email is already waiting for approval. Log in with it to see where it stands.";
    }
    if ((await one<{ n: number }>("SELECT count(*)::int AS n FROM signups"))!.n >= MAX_WAITING) {
      return "Too many people are waiting for approval right now. Tell a captain, and try again later.";
    }
    await run(
      "INSERT INTO signups (name, email, password_hash, role, details, token_hash) VALUES (?, ?, ?, ?, ?, ?)",
      s.name,
      s.email,
      passwordHash,
      s.role,
      JSON.stringify(s.details),
      sha256(token),
    );
    return null;
  });
  if (!problem) await setSessionToken(token);
  return problem;
}

/** Someone who's still waiting logged in with their email and password: this device waits for them from now on. */
export async function resumeSignup(email: string, password: string) {
  const row = await one<{ id: number; password_hash: string }>("SELECT id, password_hash FROM signups WHERE lower(email) = ?", email);
  if (!row || !verifyPassword(password, row.password_hash)) return false;
  const token = randomToken();
  await run("UPDATE signups SET token_hash = ?, push = NULL WHERE id = ?", sha256(token), row.id);
  await setSessionToken(token);
  return true;
}

/** They want a notification on this device once they're approved. */
export async function saveSignupPush(id: number, sub: PushSubscriptionKeys) {
  await run("UPDATE signups SET push = ? WHERE id = ?", JSON.stringify(sub), id);
}

/** Forgets the sign-up and everything they filled in: declined, or cancelled by themselves. */
export async function deleteSignup(id: number) {
  await run("DELETE FROM signups WHERE id = ?", id);
}

/** Turns a sign-up into a member with `choice` as their role. Returns the new member's id, or why it can't. */
export async function approveSignup(id: number, choice: RoleChoice, by: SessionUser): Promise<{ id: number } | { error: string }> {
  if (!canApproveRole(by, choice)) return { error: `Only a captain can approve a ${roleChoiceLabel(choice).toLowerCase()}.` };
  return tx(async () => {
    const row = await one<{ name: string; email: string; password_hash: string; details: string; token_hash: string; push: string | null }>(
      "SELECT name, email, password_hash, details, token_hash, push FROM signups WHERE id = ?",
      id,
    );
    if (!row) return { error: "Someone already approved or declined them." };
    if (await one("SELECT 1 FROM users WHERE lower(email) = ?", row.email)) {
      return { error: "A member with this email was added in the meantime. Decline this one, and send the member a link from their page." };
    }
    const d = JSON.parse(row.details) as SignupDetails;
    const r = roleFields(choice);
    const mentor = isMentorChoice(choice);
    if (r.subteamLead && !d.subteams[0]) return { error: "A subteam lead needs a subteam. Approve them with another role, and change it on their page." };
    const user = await run(
      `INSERT INTO users (name, email, password_hash, role, lead_mentor, subteam_lead, subteam, grade, phone, subject_1, subject_2, birthday,
         joined_year, shirt_size, parent_name, parent_phone, medical_notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      row.name,
      row.email,
      row.password_hash,
      r.role,
      r.leadMentor,
      r.subteamLead,
      d.subteams[0] ?? null,
      mentor ? null : d.grade,
      d.phone,
      d.subject_1,
      d.subject_2,
      d.birthday,
      d.joined_year,
      d.shirt_size,
      d.parent_name,
      d.parent_phone,
      d.medical_notes,
    );
    await setTeams(user.id, d.teams);
    if (mentor) await setMentorSubteams(user.id, d.subteams);
    await saveSession(row.token_hash, user.id);
    if (row.push) await saveSubscription(user.id, JSON.parse(row.push) as PushSubscriptionKeys);
    await deleteSignup(id);
    return { id: user.id };
  });
}

/** Tells captains and lead mentors someone is waiting. One notification for all of them, so a busy evening isn't a flood. */
export async function notifySignup(s: NewSignup) {
  const { n } = (await one<{ n: number }>("SELECT count(*)::int AS n FROM signups"))!;
  const who = [roleChoiceLabel(s.role), s.details.subteams.join(", ")].filter(Boolean).join(", ");
  const sent = await pushToCaptains({
    title: n > 1 ? `${n} people want to join` : `${s.name} wants to join`,
    body: n > 1 ? `The latest: ${s.name} (${who}). Tap to approve them.` : `${who}. Tap to approve them.`,
    url: "/members",
    tag: "signups",
  });
  console.info(`[orbit] sign-up: ${n} waiting, sent to ${sent} devices`);
}

/** Tells the new member they're in, on the device they asked for it on. */
export async function notifyApproved(userId: number, byName: string) {
  const sent = await pushToUsers([userId], { title: "You're in!", body: `${firstName(byName)} approved you. Tap to open the app.`, url: "/", tag: "signup" });
  console.info(`[orbit] sign-up approved: user ${userId}, sent to ${sent} devices`);
}
