import { revalidatePath } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { getUser } from "@/lib/auth";
import { getMeeting } from "@/lib/meetings";
import { getMember } from "@/lib/members";
import { today } from "@/lib/periods";
import { answerCall } from "@/lib/ride-calls";
import { declineInvite, joinCar } from "@/lib/ride-signups";
import { canRide } from "@/lib/rides";

/**
 * Answers from a notification's buttons (public/sw.js) and the full-screen alarm: a driver's invite, or their
 * "Leaving now" call. Only JSON is read, so another site can't send one with the visitor's session.
 */
export async function POST(request: NextRequest) {
  const user = await getUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!request.headers.get("content-type")?.startsWith("application/json")) return NextResponse.json({ error: "bad request" }, { status: 415 });
  const body = (await request.json().catch(() => null)) as { kind?: unknown; meeting_id?: unknown; driver_id?: unknown; yes?: unknown } | null;
  const [meetingId, driverId] = [Number(body?.meeting_id), Number(body?.driver_id)];
  if (!Number.isSafeInteger(meetingId) || !Number.isSafeInteger(driverId)) return NextResponse.json({ error: "bad request" }, { status: 400 });
  const yes = Number(body?.yes) === 1;

  const m = await getMeeting(meetingId);
  if (!m || !m.rides || m.cancelled || m.date < today() || !(await canRide(user, m, await getMember(user.id)))) {
    return NextResponse.json({ message: "This meeting's rides are closed." });
  }
  let message = "";
  if (body?.kind === "call") {
    const checkedOut = await answerCall(user, m, driverId, yes);
    message = !yes ? "Your driver knows you're not coming." : `Your driver knows you're on your way.${checkedOut ? " You're checked out." : ""}`;
  } else if (body?.kind === "invite") {
    if (yes) {
      const result = await joinCar(user, m, driverId);
      message = result?.message ?? result?.error ?? "";
    } else {
      await declineInvite(m, user.id, driverId);
      message = "Okay, your seat goes to someone else.";
    }
  } else {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  revalidatePath("/", "layout");
  return NextResponse.json({ message });
}
