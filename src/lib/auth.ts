import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { nowIso, one, run } from "./db";
import { randomToken, sha256 } from "./password";

/** "info" is the Info center: a screen's account, not a person. It only looks (requireViewer), and no list of people has it. */
export type Role = "member" | "captain" | "mentor" | "info";
/**
 * lead_mentor: a mentor with the captains' Dashboard, Members and Hours (not Settings or Meetings).
 * subteam_lead: a member who can view their own subteam's attendance (see /subteam), like a mentor can.
 */
export type SessionUser = { id: number; name: string; email: string; role: Role; lead_mentor: number; subteam_lead: number };

const SESSION_COOKIE = "orbit_session";
const SESSION_DAYS = 180;

export async function secureCookies() {
  const h = await headers();
  return h.get("x-forwarded-proto") === "https" || process.env.COOKIE_SECURE === "true";
}

export const getUser = cache(async (): Promise<SessionUser | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const user = await one<SessionUser>(
    `SELECT u.id, u.name, u.email, u.role, u.lead_mentor, u.subteam_lead
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`,
    sha256(token),
    nowIso(),
  );
  return user ?? null;
});

/** Any account, the Info center's too: only for the pages it may look at (its code, the Calendar and Rides). */
export async function requireViewer(): Promise<SessionUser> {
  const user = await getUser();
  if (!user) redirect("/login");
  return user;
}

/** Someone on the team. The Info center is sent back to its own page, from every other page and every action. */
export async function requireUser(): Promise<SessionUser> {
  const user = await requireViewer();
  if (user.role === "info") redirect(homeFor(user));
  return user;
}

/** Settings: captains only. */
export async function requireCaptain(): Promise<SessionUser> {
  const user = await requireUser();
  if (user.role !== "captain") redirect("/");
  return user;
}

/** Captains and lead mentors: the Dashboard, Members, Meetings and Hours, editing included (not Settings). */
export function isStaff(user: Pick<SessionUser, "role" | "lead_mentor"> | null | undefined) {
  return !!user && (user.role === "captain" || (user.role === "mentor" && !!user.lead_mentor));
}

/** Who has the My subteam page: subteam leads, and mentors who aren't lead mentors (those have the captains' pages). */
export function viewsSubteam(user: Pick<SessionUser, "role" | "lead_mentor" | "subteam_lead">) {
  return user.role === "mentor" ? !user.lead_mentor : user.role === "member" && !!user.subteam_lead;
}

/** Who can check themselves out: mentors, captains and lead mentors, and subteam leads. Members can't. */
export function canCheckOutSelf(user: Pick<SessionUser, "role" | "lead_mentor" | "subteam_lead">) {
  return user.role === "mentor" || isStaff(user) || (user.role === "member" && !!user.subteam_lead);
}

export async function requireStaff(): Promise<SessionUser> {
  const user = await requireUser();
  if (!isStaff(user)) redirect("/");
  return user;
}

const sessionExpiry = () => new Date(Date.now() + SESSION_DAYS * 86_400_000);

/** This device's session token, whether or not it opens anything. */
export async function sessionToken() {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

/** Keeps a session token on this device. Only callable from Server Actions and Route Handlers (it sets a cookie). */
export async function setSessionToken(token: string) {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: await secureCookies(),
    path: "/",
    expires: sessionExpiry(),
  });
}

/** Logs in the device that holds the token with this hash. */
export async function saveSession(tokenHash: string, userId: number) {
  await run("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)", tokenHash, userId, sessionExpiry().toISOString());
}

/** Only callable from Server Actions and Route Handlers (it sets a cookie). */
export async function startSession(userId: number) {
  const token = randomToken();
  await saveSession(sha256(token), userId);
  await setSessionToken(token);
}

export async function endSession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await run("DELETE FROM sessions WHERE token_hash = ?", sha256(token));
  jar.delete(SESSION_COOKIE);
}

export function homeFor(user: { role: Role }) {
  return user.role === "captain" ? "/dashboard" : user.role === "info" ? "/code" : "/";
}

/** Who can show the check-in code: captains, lead mentors and the Info center. */
export function showsCode(user: Pick<SessionUser, "role" | "lead_mentor"> | null | undefined) {
  return isStaff(user) || user?.role === "info";
}

export async function hasAnyUsers() {
  return !!(await one("SELECT 1 FROM users LIMIT 1"));
}
