import { all, one, run, tx } from "./db";

// Season weeks: a stretch of days with a name, like "Prototype week". Captains and lead mentors add them in the
// Calendar, where everyone sees the name as a bar across those days. Every weekly meeting in one is called after
// it, numbered in order: "Prototype week 1", "Prototype week 2"… The name is saved as the meeting's title, so it
// shows everywhere (notifications too); base_title keeps the title it had, for when the week goes or moves.

export type SeasonWeek = { id: number; name: string; start_date: string; end_date: string };

/** The longest a season week can be: a typo in the year shouldn't name a whole season. */
export const MAX_WEEK_DAYS = 31;

/** Season weeks with a day in [from, to], in order. */
export function seasonWeeksBetween(from: string, to: string) {
  return all<SeasonWeek>("SELECT id, name, start_date, end_date FROM season_weeks WHERE start_date <= ? AND end_date >= ? ORDER BY start_date, id", to, from);
}

export function seasonWeekOn(date: string) {
  return one<SeasonWeek>("SELECT id, name, start_date, end_date FROM season_weeks WHERE start_date <= ? AND end_date >= ? ORDER BY start_date, id LIMIT 1", date, date);
}

/**
 * Brings the titles of weekly meetings in line with the season weeks; call it after either changes. Cancelled
 * meetings aren't counted and have their own title, and so does one a captain renamed by hand (own_title).
 * Meetings that lost their weekly slot keep the name they got.
 */
export async function nameWeekMeetings() {
  const covered = "EXISTS (SELECT 1 FROM season_weeks w WHERE meetings.date BETWEEN w.start_date AND w.end_date)";
  await tx(async () => {
    await run(`UPDATE meetings SET title = base_title, base_title = NULL WHERE base_title IS NOT NULL AND (cancelled = 1 OR NOT ${covered})`);
    await run(`UPDATE meetings SET own_title = 0 WHERE own_title = 1 AND NOT ${covered}`);
    await run(
      `UPDATE meetings SET base_title = COALESCE(meetings.base_title, meetings.title), title = named.title
         FROM (
           SELECT m.id, w.name || ' ' || row_number() OVER (PARTITION BY w.id ORDER BY m.date, m.start_time, m.id) AS title
             FROM meetings m
             JOIN LATERAL (SELECT id, name FROM season_weeks WHERE m.date BETWEEN start_date AND end_date ORDER BY start_date, id LIMIT 1) w ON true
            WHERE (m.schedule_id IS NOT NULL OR m.base_title IS NOT NULL) AND m.cancelled = 0 AND m.own_title = 0
         ) named
        WHERE meetings.id = named.id AND (meetings.base_title IS NULL OR meetings.title <> named.title)`,
    );
  });
}
