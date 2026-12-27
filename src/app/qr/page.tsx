import type { Metadata } from "next";
import Link from "next/link";
import { AuthShell } from "@/components/auth-shell";
import { getUser, showsCode } from "@/lib/auth";
import { getSettings } from "@/lib/settings";
import { nextMeetingLabel } from "./meeting-label";
import { QrDisplay } from "./qr-display";

export const metadata: Metadata = { title: "Check-in code" };

// Full-screen rotating check-in code. Open it on the projector during the meeting slide.
// Captains (and the Info center, which has it on its own page too) can open it directly; a TV or slide embed can use the display link from Settings.
export default async function QrPage({ searchParams }: PageProps<"/qr">) {
  const { k } = await searchParams;
  const key = typeof k === "string" ? k : undefined;
  const settings = await getSettings();
  const user = await getUser();
  if (!showsCode(user) && key !== settings.display_key) {
    return (
      <AuthShell title="Captains only" subtitle="Log in as a captain to show the check-in code, or use the display link from Settings.">
        <Link href="/login" className="btn btn-primary w-full">
          Log in
        </Link>
      </AuthShell>
    );
  }
  return (
    <QrDisplay
      displayKey={showsCode(user) ? undefined : key}
      teamName={settings.team_name}
      meetingLabel={await nextMeetingLabel({ closed: user?.role !== "info" })}
      rotateMin={settings.qr_rotate_min}
    />
  );
}
