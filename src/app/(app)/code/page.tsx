import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { nextMeetingLabel } from "@/app/qr/meeting-label";
import { QrDisplay } from "@/app/qr/qr-display";
import { AutoRefresh } from "@/components/client";
import { requireViewer, showsCode } from "@/lib/auth";
import { getSettings } from "@/lib/settings";

export const metadata: Metadata = { title: "Check-in code" };

/** The Info center's home: the check-in code, like the captains' /qr, with the app's tabs around it. */
export default async function CodePage() {
  const user = await requireViewer();
  if (user.role !== "info") redirect(showsCode(user) ? "/qr" : "/");
  const settings = await getSettings();
  return (
    <>
      {/* The next meeting's name, on a screen that stays open all day. The code refreshes itself. */}
      <AutoRefresh seconds={60} />
      <QrDisplay embedded teamName={settings.team_name} meetingLabel={await nextMeetingLabel({ closed: false })} rotateMin={settings.qr_rotate_min} />
    </>
  );
}
