"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { requireViewer } from "@/lib/auth";
import { MEETINGS_ONLY_COOKIE } from "@/lib/calendar-view";

/** The Calendar's "Meetings only" button; the choice stays on this device. */
export async function setMeetingsOnly(fd: FormData) {
  await requireViewer();
  const jar = await cookies();
  if (fd.get("on") === "1") jar.set(MEETINGS_ONLY_COOKIE, "1", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 365 * 86_400 });
  else jar.delete(MEETINGS_ONLY_COOKIE);
  revalidatePath("/calendar");
}
