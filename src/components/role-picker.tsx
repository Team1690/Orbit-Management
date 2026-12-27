"use client";

import { useState, type ReactNode } from "react";
import { ROLE_CHOICES, isMentorChoice, type RoleChoice } from "@/lib/roles";

/** The sign-up form's role, followed by the questions for students or for mentors. */
export function RolePicker({ student, mentor }: { student: ReactNode; mentor: ReactNode }) {
  const [role, setRole] = useState<RoleChoice | null>(null);
  return (
    <>
      <fieldset className="sm:col-span-2">
        <legend className="label">Your role</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {ROLE_CHOICES.map((r) => (
            <label
              key={r.value}
              className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-300 px-3 py-2.5 has-[:checked]:border-brand-500 has-[:checked]:bg-brand-50"
            >
              <input type="radio" name="role" value={r.value} required onChange={() => setRole(r.value)} className="mt-1 size-4 accent-brand-600" />
              <span>
                <span className="block text-sm font-medium text-slate-900">{r.label}</span>
                <span className="block text-xs text-slate-500">{r.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {role && (isMentorChoice(role) ? mentor : student)}
    </>
  );
}
