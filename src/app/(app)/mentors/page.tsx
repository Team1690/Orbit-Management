import { redirect } from "next/navigation";

/** The Mentors page moved into the Calendar; this keeps older links and notifications working. */
export default function MentorsPage() {
  redirect("/calendar");
}
