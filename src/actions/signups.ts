"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { endSession, getUser, homeFor, requireStaff } from "@/lib/auth";
import { DATE_RE, EMAIL_RE, int, optStr, str, type FormState } from "@/lib/forms";
import { GRADES, SHIRT_SIZES, SUBTEAMS, normalizeSubteam } from "@/lib/members";
import { today } from "@/lib/periods";
import { isMentorChoice, isRoleChoice } from "@/lib/roles";
import {
  addSignup,
  approveSignup,
  deleteSignup,
  joinToken,
  mySignup,
  newJoinToken,
  notifyApproved,
  notifySignup,
  stopJoinLink,
  type NewSignup,
} from "@/lib/signups";
import { EXTRA_TEAMS } from "@/lib/teams";

/** Reads the public sign-up form; anyone with the link can send it, so nothing in it is trusted. */
function readSignup(fd: FormData): NewSignup | { error: string } {
  const text = (key: string, max = 100) => optStr(fd, key)?.slice(0, max) ?? null;
  const name = text("name");
  const email = str(fd, "email").toLowerCase();
  const role = str(fd, "role");
  if (!name) return { error: "Enter your name." };
  if (!EMAIL_RE.test(email) || email.length > 200) return { error: "Enter a valid email." };
  if (!isRoleChoice(role)) return { error: "Pick your role." };

  const mentor = isMentorChoice(role);
  const one = normalizeSubteam(optStr(fd, "subteam"));
  const subteams = mentor ? SUBTEAMS.filter((s) => fd.getAll("subteams").includes(s)) : one ? [one] : [];
  if (!mentor && !subteams.length) return { error: "Pick your subteam." };
  const grade = mentor ? null : str(fd, "grade");
  if (grade !== null && !GRADES.includes(grade)) return { error: "Pick your grade." };

  const phone = text("phone", 40);
  if (!phone || phone.replace(/\D/g, "").length < 7) return { error: "Enter your phone number." };
  const birthday = optStr(fd, "birthday");
  if (birthday ? !DATE_RE.test(birthday) || Number.isNaN(Date.parse(birthday)) || birthday >= today() : !mentor) return { error: "Enter your birthday." };
  const shirt = str(fd, "shirt_size");
  if (!SHIRT_SIZES.includes(shirt)) return { error: "Pick your shirt size." };
  const parentName = mentor ? null : text("parent_name");
  const parentPhone = mentor ? null : text("parent_phone", 40);
  if (!mentor && grade !== "Alumni" && (!parentName || !parentPhone)) return { error: "Enter a parent or guardian's name and phone number." };

  const thisYear = Number(today().slice(0, 4));
  const joined = int(fd, "joined_year") ?? thisYear;
  if (joined < 2000 || joined > thisYear) return { error: "Check the year you joined the team." };

  return {
    name,
    email,
    role,
    details: {
      subteams,
      teams: EXTRA_TEAMS.filter((t) => fd.getAll("teams").includes(t)),
      phone,
      grade,
      subject_1: mentor ? null : text("subject_1"),
      subject_2: mentor ? null : text("subject_2"),
      birthday,
      joined_year: joined,
      shirt_size: shirt,
      parent_name: parentName,
      parent_phone: parentPhone,
      medical_notes: text("medical_notes", 2000),
    },
  };
}

/** The form behind the sign-up link: their details wait for a captain or lead mentor. */
export async function signUp(token: string, _: FormState, fd: FormData): Promise<FormState> {
  if (token !== (await joinToken())) return { error: "This link doesn't work anymore. Ask a captain for the new one." };
  if (await getUser()) return { error: "You're already logged in." };
  const signup = readSignup(fd);
  if ("error" in signup) return signup;
  const password = String(fd.get("password") ?? "");
  if (password.length < 8 || password.length > 200) return { error: "Use a password of at least 8 characters." };
  if (password !== String(fd.get("confirm") ?? "")) return { error: "The passwords don't match." };
  const problem = await addSignup(signup, password);
  if (problem) return { error: problem };
  after(() => notifySignup(signup).catch((err) => console.error("[orbit] sign-up notification failed", err)));
  redirect("/join/waiting");
}

/** Someone who's waiting changes their mind, or wants to fix what they filled in. */
export async function cancelSignup() {
  // Approved a moment ago: they're in.
  const user = await getUser();
  if (user) redirect(homeFor(user));
  const mine = await mySignup();
  if (mine) await deleteSignup(mine.id);
  await endSession();
  redirect("/join/waiting");
}

/** Captains and lead mentors, for every role. */
export async function approve(id: number, _: FormState, fd: FormData): Promise<FormState> {
  const me = await requireStaff();
  const role = str(fd, "role");
  if (!isRoleChoice(role)) return { error: "Pick a role." };
  const result = await approveSignup(id, role);
  revalidatePath("/", "layout");
  if ("error" in result) return result;
  after(() => notifyApproved(result.id, me.name).catch((err) => console.error("[orbit] approval notification failed", err)));
  return undefined;
}

export async function decline(id: number) {
  await requireStaff();
  await deleteSignup(id);
  revalidatePath("/", "layout");
}

/** Makes the sign-up link, or replaces it (the old one stops working). */
export async function createJoinLink() {
  await requireStaff();
  await newJoinToken();
  revalidatePath("/members/new");
}

export async function turnOffJoinLink() {
  await requireStaff();
  await stopJoinLink();
  revalidatePath("/members/new");
}
