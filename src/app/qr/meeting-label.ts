import { fmtTime, relativeDay } from "@/lib/format";
import { currentOrNextMeeting, meetingWindow } from "@/lib/meetings";

/** The meeting named above the check-in code: "Build meeting · Today 16:30–20:00". */
export async function nextMeetingLabel({ closed }: { /** Closed meetings can be named too. */ closed: boolean }) {
  const meeting = await currentOrNextMeeting({ closed });
  if (!meeting) return null;
  const { start, end } = meetingWindow(meeting);
  return `${meeting.title} · ${relativeDay(meeting.date)} ${fmtTime(start)}–${fmtTime(end)}`;
}
