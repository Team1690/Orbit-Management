"use client";

import { useState } from "react";
import { EXTRA_TEAMS, SUBTEAMS } from "@/lib/teams";
import { CHIP_CLASS } from "./ui";

export type Invitable = { id: number; name: string; detail: string };

/** In the driver's form: teams and people who get the car's seats first. Everything ticked is sent, also while the search hides it. */
export function InvitePicker({ people, teams, invited }: { people: Invitable[]; teams: string[]; invited: number[] }) {
  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();
  return (
    <fieldset>
      <legend className="label">Invite people (optional)</legend>
      <p className="mb-2 text-xs text-slate-500">
        They get your seats first. Someone waiting for a ride to one of your areas gets a seat right away. Anyone who hasn&apos;t signed up is asked, and
        their seat is saved until they answer.
      </p>
      <div className="flex flex-wrap gap-2">
        {[...SUBTEAMS, ...EXTRA_TEAMS].map((t) => (
          <label key={t} className={CHIP_CLASS}>
            <input type="checkbox" name="invite_team" value={t} defaultChecked={teams.includes(t)} className="size-4 accent-brand-600" />
            {t}
          </label>
        ))}
      </div>
      <details className="mt-2" open={invited.length > 0}>
        <summary className="cursor-pointer text-sm font-medium text-brand-700">Specific people{invited.length ? ` (${invited.length})` : ""}</summary>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
          placeholder="Search by name"
          aria-label="Search people to invite"
          className="input mt-2"
        />
        <div className="mt-2 grid max-h-64 gap-1 overflow-y-auto rounded-xl border border-slate-200 bg-white p-2 sm:grid-cols-2">
          {people.map((p) => (
            <label
              key={p.id}
              className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-sm hover:bg-slate-50 ${p.name.toLowerCase().includes(q) ? "" : "hidden"}`}
            >
              <input type="checkbox" name="invite" value={p.id} defaultChecked={invited.includes(p.id)} className="size-4 shrink-0 accent-brand-600" />
              <span className="min-w-0">
                {p.name}
                {p.detail && <span className="block text-xs text-slate-500">{p.detail}</span>}
              </span>
            </label>
          ))}
        </div>
      </details>
    </fieldset>
  );
}
