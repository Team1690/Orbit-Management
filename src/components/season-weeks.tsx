import Link from "next/link";
import { removeSeasonWeek } from "@/actions/season-weeks";
import { ConfirmButton, Reveal } from "@/components/client";
import { SeasonWeekForm } from "@/components/season-week-form";
import { Card } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { DEFAULT_TITLE } from "@/lib/meeting-title";
import type { SeasonWeek } from "@/lib/season-weeks";
import { addDays } from "@/lib/timeutil";

// Season weeks in the Calendar (season-weeks.ts): the bar everyone sees across a week's days, and the card where
// captains and lead mentors add and change them.

const DAY = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const weekDates = (w: SeasonWeek) => (w.start_date === w.end_date ? fmtDate(w.start_date) : `${fmtDate(w.start_date)} – ${fmtDate(w.end_date)}`);
const weekHref = (w: SeasonWeek) => `/calendar?view=week&date=${w.start_date}`;

export const inWeek = (weeks: SeasonWeek[], date: string) => weeks.find((w) => w.start_date <= date && date <= w.end_date);

const BAR = "bg-brand-600 font-semibold text-white";

/** Starts on the left like the rest of the page, but a Hebrew name reads (and is cut) from its own side. */
function WeekName({ week }: { week: SeasonWeek }) {
  return (
    <span className="inline-block max-w-full truncate align-top" dir="auto">
      {week.name}
    </span>
  );
}

/** The name with the week's main subteams after it, which are cut first. */
function WeekTitle({ week }: { week: SeasonWeek }) {
  return (
    <span className="flex min-w-0 gap-1.5">
      <span className="max-w-full shrink-0 truncate" dir="auto">
        {week.name}
      </span>
      {week.teams.length > 0 && <span className="min-w-0 truncate font-normal">{week.teams.join(", ")}</span>}
    </span>
  );
}

/**
 * The bars over one Sunday–Saturday row, like an all-day event: put them first in a seven-column grid whose day
 * cells are all placed in row 1. `className` sets how far down they sit; the cells leave the room.
 */
export function SeasonWeekBars({ weeks, from, className }: { weeks: SeasonWeek[]; from: string; className: string }) {
  const to = addDays(from, 6);
  return weeks
    .filter((w) => w.start_date <= to && w.end_date >= from)
    .map((w) => {
      const start = w.start_date > from ? w.start_date : from;
      const end = w.end_date < to ? w.end_date : to;
      return (
        <Link
          key={w.id}
          href={weekHref(w)}
          title={[w.name, weekDates(w), w.teams.join(", ")].filter(Boolean).join(" · ")}
          style={{ gridRow: 1, gridColumn: `${daysBetween(from, start) + 1} / span ${daysBetween(start, end) + 1}` }}
          // Square where the week goes on in the row before or after.
          className={`z-10 self-start border-0 px-2 hover:bg-brand-700 ${BAR} ${start === w.start_date ? "ml-0.5 rounded-l-md" : ""} ${end === w.end_date ? "mr-0.5 rounded-r-md" : ""} ${className}`}
        >
          <WeekTitle week={w} />
        </Link>
      );
    });
}

/** The same bar over a list of days: with its dates, since it can't show them by its width. */
export function SeasonWeekBanner({ week, className = "" }: { week: SeasonWeek; className?: string }) {
  return (
    <Link href={weekHref(week)} className={`flex items-baseline gap-2 rounded-lg px-3 py-1.5 text-sm hover:bg-brand-700 ${BAR} ${className}`}>
      <WeekTitle week={week} />
      <span className="ml-auto shrink-0 text-xs font-medium">{weekDates(week)}</span>
    </Link>
  );
}

/** Captains and lead mentors add season weeks here; `suggest` is the Sunday the form starts with. */
export function SeasonWeeksCard({ weeks, suggest }: { weeks: SeasonWeek[]; suggest: string }) {
  return (
    <section id="season-weeks" className="mt-6 scroll-mt-20">
      <Card title="Season weeks">
        <p className="mb-3 text-sm text-slate-600">
          Give a week a name, like &quot;Prototype week&quot;, and its main subteams. Everyone sees it across the top of those days, and the open weekly and daily
          meetings in it that are just called &quot;{DEFAULT_TITLE}&quot; are named Prototype week 1, Prototype week 2 and so on. Meetings you gave another name keep it,
          and so do closed, one-off and cancelled ones. For a meeting just for
          the main subteams, add a weekly or daily one for &quot;Subteam(s) of the week&quot; in{" "}
          <Link href="/meetings#new-slot" className="link">
            Meetings
          </Link>
          .
        </p>
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
          <SeasonWeekForm start={suggest} end={addDays(suggest, 6)} />
          {weeks.length > 0 && (
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {weeks.map((w) => (
                <li key={w.id} className="px-3 py-2 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <span className="min-w-0">
                      <Link href={weekHref(w)} className="block font-medium hover:underline">
                        <WeekName week={w} />
                      </Link>
                      <span className="block text-slate-500">{weekDates(w)}</span>
                      <span className={`block ${w.teams.length ? "text-slate-500" : "text-amber-700"}`}>
                        {w.teams.length ? `Main: ${w.teams.join(", ")}` : "No main subteam yet"}
                      </span>
                    </span>
                    <form action={removeSeasonWeek} className="shrink-0">
                      <input type="hidden" name="id" value={w.id} />
                      <ConfirmButton message={`Remove ${w.name}? Its weekly meetings go back to their own names, and meetings for its main subteams that nobody has answered yet are deleted.`} className="btn btn-ghost btn-sm text-rose-600">
                        Remove
                      </ConfirmButton>
                    </form>
                  </div>
                  <Reveal label="Edit" className="mt-1 text-xs font-medium text-brand-700 hover:underline">
                    <div className="mt-2 rounded-xl bg-slate-50 p-3">
                      <SeasonWeekForm week={w} start={w.start_date} end={w.end_date} />
                    </div>
                  </Reveal>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>
    </section>
  );
}
