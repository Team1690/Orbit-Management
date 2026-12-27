import type { Role } from "./auth";

// The roles people can have, on their own so client components can use them without the database code.

export type RoleChoice = "member" | "subteam_lead" | "captain" | "mentor" | "lead_mentor";

export const ROLE_CHOICES: { value: RoleChoice; label: string; hint: string }[] = [
  { value: "member", label: "Member", hint: "A student on the team" },
  { value: "subteam_lead", label: "Subteam lead", hint: "A student who leads a subteam" },
  { value: "captain", label: "Captain", hint: "A student who runs the team" },
  { value: "mentor", label: "Mentor", hint: "Helps the students" },
  { value: "lead_mentor", label: "Lead mentor", hint: "A mentor who runs the team with the captains" },
];

export const isRoleChoice = (v: string): v is RoleChoice => ROLE_CHOICES.some((r) => r.value === v);
export const roleChoiceLabel = (v: RoleChoice) => ROLE_CHOICES.find((r) => r.value === v)!.label;
export const isMentorChoice = (v: RoleChoice) => v === "mentor" || v === "lead_mentor";

export type RoleFields = { role: Role; leadMentor: boolean; subteamLead: boolean };

/** How a choice is stored: "lead_mentor" is a mentor with the lead flag, "subteam_lead" a member with theirs. */
export function roleFields(choice: RoleChoice): RoleFields {
  return {
    role: choice === "captain" ? "captain" : isMentorChoice(choice) ? "mentor" : "member",
    leadMentor: choice === "lead_mentor",
    subteamLead: choice === "subteam_lead",
  };
}

/**
 * Whether this captain or lead mentor can let someone in with that role. Captains and lead mentors run the team's
 * data, so only a captain adds more of them (a lead mentor could otherwise make themselves a captain).
 */
export function canApproveRole(me: { role: Role }, choice: RoleChoice) {
  return me.role === "captain" || (choice !== "captain" && choice !== "lead_mentor");
}
