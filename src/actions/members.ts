"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requireStaff, requireUser, type Role } from "@/lib/auth";
import { one, run, tx } from "@/lib/db";
import { DATE_RE, EMAIL_RE, int, optStr, str, type FormState } from "@/lib/forms";
import { MACHINES, SUBTEAMS, createInvite, isMachineLevel, normalizeSubteam, setMachineTags, setMentorSubteams, setTeams, type MachineTag } from "@/lib/members";
import { removePhoto, savePhoto } from "@/lib/photos";
import { appOrigin } from "@/lib/qr";
import { INFO_FIELDS, isRoleChoice, roleFields, type RoleFields } from "@/lib/roles";
import { readVisitTimes } from "@/lib/visits";

async function inviteUrl(token: string) {
  return `${appOrigin(await headers())}/invite/${token}`;
}

async function emailTaken(email: string, exceptId?: number) {
  return !!(await one("SELECT 1 FROM users WHERE lower(email) = ? AND id <> ?", email, exceptId ?? 0));
}

/** The Role dropdown. */
function readRole(fd: FormData) {
  const choice = str(fd, "role");
  return roleFields(isRoleChoice(choice) ? choice : "member");
}

// Only captains pick a role here or change one later. (Lead mentors can approve people who signed up for any role: signups.ts.)
const PLAIN_MEMBER: RoleFields = roleFields("member");

const LEAD_NEEDS_SUBTEAM = "A subteam lead needs a subteam: pick one.";

export async function createMember(_: FormState, fd: FormData): Promise<FormState> {
  const me = await requireStaff();
  const name = str(fd, "name");
  const email = str(fd, "email").toLowerCase();
  if (!name) return { error: "Enter a name." };
  if (!EMAIL_RE.test(email)) return { error: "Enter a valid email." };
  if (await emailTaken(email)) return { error: "Someone with that email already exists." };
  const subteam = normalizeSubteam(optStr(fd, "subteam"));
  if (subteam === undefined) return { error: "Pick a subteam from the list." };
  if (me.role === "captain" && str(fd, "role") === "info") {
    // A screen's account: a name, an email and a password, nothing about a person.
    const { id } = await run("INSERT INTO users (name, email, role) VALUES (?, ?, 'info') RETURNING id", name, email);
    const link = await inviteUrl(await createInvite(id));
    revalidatePath("/", "layout");
    return { message: `${name} was added as an Info center. Open this link on its screen to set a password and log in (valid for 14 days):`, link };
  }
  const r = me.role === "captain" ? readRole(fd) : PLAIN_MEMBER;
  if (r.subteamLead && !subteam) return { error: LEAD_NEEDS_SUBTEAM };
  const id = await tx(async () => {
    const { id } = await run(
      "INSERT INTO users (name, email, role, lead_mentor, subteam_lead, subteam, grade, phone, joined_year) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
      name,
      email,
      r.role,
      r.leadMentor,
      r.subteamLead,
      subteam,
      r.role === "mentor" ? null : optStr(fd, "grade"),
      optStr(fd, "phone"),
      new Date().getFullYear(),
    );
    await setTeams(id, fd.getAll("teams").map(String));
    if (r.role === "mentor" && subteam) await setMentorSubteams(id, [subteam]);
    return id;
  });
  const link = await inviteUrl(await createInvite(id));
  revalidatePath("/", "layout");
  return { message: `${name} was added. Send them this link to set their password (valid for 14 days):`, link };
}

/** Adds many members at once from pasted lines of "Name, email, subteam, grade". */
export async function importMembers(_: FormState, fd: FormData): Promise<FormState> {
  await requireStaff();
  const lines = str(fd, "rows")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return { error: "Paste at least one line." };

  const errors: string[] = [];
  const parsed: { name: string; email: string; subteam: string | null; grade: string | null }[] = [];
  const seen = new Set<string>();
  for (const [i, line] of lines.entries()) {
    const [name = "", email = "", subteamText = "", grade = ""] = line.split(/[,\t]/).map((c) => c.trim());
    const e = email.toLowerCase();
    const subteam = normalizeSubteam(subteamText);
    if (!name || !EMAIL_RE.test(e)) errors.push(`Line ${i + 1}: needs a name and a valid email.`);
    else if (seen.has(e) || (await emailTaken(e))) errors.push(`Line ${i + 1}: ${e} already exists.`);
    else if (subteam === undefined) errors.push(`Line ${i + 1}: subteam must be one of ${SUBTEAMS.join(", ")}.`);
    else {
      seen.add(e);
      parsed.push({ name, email: e, subteam, grade: grade || null });
    }
  }
  if (errors.length) return { error: `Nothing was added. ${errors.slice(0, 5).join(" ")}` };

  const origin = appOrigin(await headers());
  const links = await tx(async () => {
    const out: { label: string; value: string }[] = [];
    for (const p of parsed) {
      const { id } = await run(
        "INSERT INTO users (name, email, subteam, grade, joined_year) VALUES (?, ?, ?, ?, ?) RETURNING id",
        p.name,
        p.email,
        p.subteam,
        p.grade,
        new Date().getFullYear(),
      );
      out.push({ label: `${p.name} (${p.email})`, value: `${origin}/invite/${await createInvite(id)}` });
    }
    return out;
  });
  revalidatePath("/", "layout");
  return { message: `Added ${links.length} members. Send each one their link:`, links };
}

export async function updateMember(id: number, _: FormState, fd: FormData): Promise<FormState> {
  const me = await requireStaff();
  const name = str(fd, "name");
  const email = str(fd, "email").toLowerCase();
  if (!name) return { error: "Enter a name." };
  if (!EMAIL_RE.test(email)) return { error: "Enter a valid email." };
  if (await emailTaken(email, id)) return { error: "Someone else already uses that email." };
  const current = await one<{ role: Role; lead_mentor: number; subteam_lead: number; active: number }>(
    "SELECT role, lead_mentor, subteam_lead, active FROM users WHERE id = ?",
    id,
  );
  if (!current) return { error: "Member not found." };
  const captain = me.role === "captain";
  // An Info center stays one, and nobody else becomes one: their attendance, rides and reminders would be left hanging.
  if (current.role !== "info" && str(fd, "role") === "info") return { error: "Add an Info center as a new account, on the Add members page." };
  const r = current.role === "info" ? INFO_FIELDS : captain ? readRole(fd) : { role: current.role, leadMentor: !!current.lead_mentor, subteamLead: !!current.subteam_lead };
  const active = str(fd, "active") !== "0";
  if (id === me.id && captain && (r.role !== "captain" || !active)) return { error: "You can't remove your own captain access." };
  if (id === me.id && !active) return { error: "You can't make yourself inactive." };
  if (!captain && current.role === "captain" && active !== !!current.active) return { error: "Only captains can change a captain's status." };
  const birthday = optStr(fd, "birthday");
  if (birthday && !DATE_RE.test(birthday)) return { error: "Birthday must be a date." };
  // A mentor's form has subteam checkboxes (several allowed); everyone else's has one subteam list.
  let picked: string[];
  if (fd.get("subteams_form")) {
    picked = fd.getAll("subteams").map(String).filter((s) => SUBTEAMS.includes(s));
  } else {
    const one = normalizeSubteam(optStr(fd, "subteam"));
    if (one === undefined) return { error: "Pick a subteam from the list." };
    picked = one ? [one] : [];
  }
  const subteam = picked[0] ?? null;
  if (r.subteamLead && !subteam) return { error: LEAD_NEEDS_SUBTEAM };

  await tx(async () => {
    await run(
      `UPDATE users SET name = ?, email = ?, role = ?, lead_mentor = ?, subteam_lead = ?, active = ?, phone = ?, grade = ?, subteam = ?, subject_1 = ?, subject_2 = ?,
         birthday = ?, joined_year = ?, shirt_size = ?, parent_name = ?, parent_phone = ?, medical_notes = ?
       WHERE id = ?`,
      name,
      email,
      r.role,
      r.leadMentor,
      r.subteamLead,
      active,
      optStr(fd, "phone"),
      optStr(fd, "grade"),
      subteam,
      optStr(fd, "subject_1"),
      optStr(fd, "subject_2"),
      birthday,
      int(fd, "joined_year"),
      optStr(fd, "shirt_size"),
      optStr(fd, "parent_name"),
      optStr(fd, "parent_phone"),
      optStr(fd, "medical_notes"),
      id,
    );
    await setTeams(id, fd.getAll("teams").map(String));
    await setMentorSubteams(id, r.role === "mentor" ? picked : []);
    // One choice per machine on the edit form: "", "capable" or "guide".
    if (fd.get("machines_form")) {
      const tags: MachineTag[] = [];
      for (const machine of MACHINES) {
        const level = str(fd, `machine:${machine}`);
        if (isMachineLevel(level)) tags.push({ machine, level });
      }
      await setMachineTags(id, tags);
    }
  });
  if (!active) await run("DELETE FROM sessions WHERE user_id = ?", id);
  revalidatePath("/", "layout");
  redirect(`/members/${id}`);
}

/** A member's profile picture, already cropped and shrunk to a small JPEG by the browser (photo-editor.tsx). */
export async function saveMemberPhoto(id: number, fd: FormData): Promise<FormState> {
  const me = await requireStaff();
  const file = fd.get("photo");
  if (!(file instanceof File) || !(await one("SELECT 1 FROM users WHERE id = ?", id))) return { error: "Pick a picture first." };
  if (!(await savePhoto(id, new Uint8Array(await file.arrayBuffer()), me.id))) return { error: "Couldn't use that picture. Try another one." };
  revalidatePath("/", "layout");
  return undefined;
}

export async function removeMemberPhoto(id: number) {
  await requireStaff();
  await removePhoto(id);
  revalidatePath("/", "layout");
}

/** Members can edit their own contact details; the rest is managed by captains. */
export async function updateMyProfile(_: FormState, fd: FormData): Promise<FormState> {
  const me = await requireUser();
  const birthday = optStr(fd, "birthday");
  if (birthday && !DATE_RE.test(birthday)) return { error: "Birthday must be a date." };
  await run(
    `UPDATE users SET phone = ?, birthday = ?, shirt_size = ?, parent_name = ?, parent_phone = ?, medical_notes = ? WHERE id = ?`,
    optStr(fd, "phone"),
    birthday,
    optStr(fd, "shirt_size"),
    optStr(fd, "parent_name"),
    optStr(fd, "parent_phone"),
    optStr(fd, "medical_notes"),
    me.id,
  );
  if (me.role !== "mentor") {
    await run("UPDATE users SET subject_1 = ?, subject_2 = ? WHERE id = ?", optStr(fd, "subject_1"), optStr(fd, "subject_2"), me.id);
  }
  revalidatePath("/", "layout");
  return { message: "Saved." };
}

export async function makeInviteLink(memberId: number, _: FormState): Promise<FormState> {
  await requireStaff();
  const member = await one<{ name: string; has_password: number }>(
    "SELECT name, (password_hash IS NOT NULL)::int AS has_password FROM users WHERE id = ?",
    memberId,
  );
  if (!member) return { error: "Member not found." };
  const link = await inviteUrl(await createInvite(memberId));
  revalidatePath(`/members/${memberId}`);
  return {
    message: member.has_password
      ? `Password reset link for ${member.name} (valid 14 days). Their current password keeps working until they use it:`
      : `Invite link for ${member.name} (valid 14 days):`,
    link,
  };
}

export async function addNote(memberId: number, _: FormState, fd: FormData): Promise<FormState> {
  const me = await requireStaff();
  const body = str(fd, "body");
  if (!body) return { error: "Write something first." };
  await run("INSERT INTO captain_notes (member_id, author_id, body) VALUES (?, ?, ?)", memberId, me.id, body.slice(0, 4000));
  revalidatePath(`/members/${memberId}`);
  return undefined;
}

export async function deleteNote(fd: FormData) {
  await requireStaff();
  await run("DELETE FROM captain_notes WHERE id = ?", Number(fd.get("id")));
  revalidatePath("/", "layout");
}

export async function addVisit(memberId: number, _: FormState, fd: FormData): Promise<FormState> {
  const me = await requireStaff();
  const t = readVisitTimes(fd);
  if ("error" in t) return { error: t.error };
  if (!t.checkOut && (await one("SELECT 1 FROM visits WHERE user_id = ? AND check_out IS NULL", memberId))) {
    return { error: "They're already checked in. Add a check-out time." };
  }
  await run(
    "INSERT INTO visits (user_id, check_in, check_out, in_method, out_method, edited_by) VALUES (?, ?, ?, 'manual', ?, ?)",
    memberId,
    t.checkIn,
    t.checkOut,
    t.checkOut ? "manual" : null,
    me.id,
  );
  revalidatePath("/", "layout");
  return { message: "Visit added." };
}

export async function updateVisit(visitId: number, _: FormState, fd: FormData): Promise<FormState> {
  const me = await requireStaff();
  const t = readVisitTimes(fd);
  if ("error" in t) return { error: t.error };
  const current = await one<{ check_out: string | null; out_method: string | null }>("SELECT check_out, out_method FROM visits WHERE id = ?", visitId);
  if (!current) return { error: "Visit not found." };
  const outMethod = t.checkOut ? (t.checkOut === current.check_out ? current.out_method : "manual") : null;
  try {
    await run("UPDATE visits SET check_in = ?, check_out = ?, out_method = ?, edited_by = ? WHERE id = ?", t.checkIn, t.checkOut, outMethod, me.id, visitId);
    // Reopened: an old request to leave doesn't come back.
    if (!t.checkOut) await run("UPDATE visits SET excuse_requested_at = NULL WHERE id = ?", visitId);
  } catch {
    return { error: "They already have another open visit. Add a check-out time." };
  }
  revalidatePath("/", "layout");
  return { message: "Saved." };
}

export async function deleteVisit(visitId: number) {
  await requireStaff();
  await run("DELETE FROM visits WHERE id = ?", visitId);
  revalidatePath("/", "layout");
}
