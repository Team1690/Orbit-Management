import { cookies } from "next/headers";
import type { Role } from "./auth";
import { PENDING_COOKIE, verifyPendingCheckin } from "./qr";
import { checkIn } from "./visits";

/**
 * Not for the Info center: that's a screen, and never checks in.
 * If this browser scanned a valid QR code before logging in, finishes that check-in.
 * Returns where to send the member next, or null when there was nothing pending.
 * Only callable from Server Actions and Route Handlers (it deletes a cookie).
 */
export async function completePendingCheckin(user: { id: number; role: Role }) {
  const jar = await cookies();
  const pending = jar.get(PENDING_COOKIE)?.value;
  if (!pending) return null;
  jar.delete(PENDING_COOKIE);
  if (user.role === "info") return null;
  if (!(await verifyPendingCheckin(pending))) return "/?ci=expired";
  const { already } = await checkIn(user.id, "qr");
  return already ? "/?ci=already" : "/?ci=ok";
}
