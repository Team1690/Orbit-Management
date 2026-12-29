import { all, run, tx } from "./db";
import { DEFAULT_TITLE } from "./meeting-title";

// Season weeks: a stretch of days with a name and its main subteams, like "Prototype week" for Mechanical and CAD.
// Captains and lead mentors add them in the Calendar, where everyone sees the name as a bar across those days.
// Every open weekly meeting in one that has the default name is called after it, numbered in order: "Prototype
// week 1", "Prototype week 2"… One that was given a name, on its slot or its page, keeps it.
// The name is saved as the meeting's title, so it shows everywhere (notifications too); base_title keeps the title
// it had, for when the week goes or moves. Weekly slots for the "Subteam(s) of the week" are for the main subteams
// of the season week each meeting falls in (audience.ts, and syncWeekSubteams in meetings.ts).

export type SeasonWeek = { id: number; name: string; start_date: string; end_date: string; teams: string[] };

const COLUMNS = "id, name, start_date, end_date, teams";
const read = (row: Omit<SeasonWeek, "teams"> & { teams: string }): SeasonWeek => ({ ...row, teams: JSON.parse(row.teams) as string[] });
type Row = Parameters<typeof read>[0];

/** The longest a season week can be: a typo in the year shouldn't name a whole season. */
export const MAX_WEEK_DAYS = 31;

/** The base name of a meeting nobody named. */
const isDefault = (title: string) => `${title} = '${DEFAULT_TITLE}'`;

/** Season weeks with a day in [from, to], in order. */
export async function seasonWeeksBetween(from: string, to: string) {
  return (await all<Row>(`SELECT ${COLUMNS} FROM season_weeks WHERE start_date <= ? AND end_date >= ? ORDER BY start_date, id`, to, from)).map(read);
}

export async function seasonWeekOn(date: string): Promise<SeasonWeek | undefined> {
  return (await seasonWeeksBetween(date, date))[0];
}

/**
 * Brings the titles of weekly meetings in line with the season weeks; call it after either changes. Cancelled and
 * closed meetings aren't counted and have their own title, and so does one that was given a name: on its slot, or by
 * hand on its page (own_title, which also keeps a default name typed there).
 */
export async function nameWeekMeetings() {
  const covered = "EXISTS (SELECT 1 FROM season_weeks w WHERE meetings.date BETWEEN w.start_date AND w.end_date)";
  const open = "open_to_all = 1";
  await tx(async () => {
    await run(`UPDATE meetings SET title = base_title, base_title = NULL WHERE base_title IS NOT NULL AND (cancelled = 1 OR NOT ${open} OR NOT ${covered} OR NOT ${isDefault("base_title")})`);
    await run(`UPDATE meetings SET own_title = 0 WHERE own_title = 1 AND NOT ${covered}`);
    await run(
      `UPDATE meetings SET base_title = COALESCE(meetings.base_title, meetings.title), title = named.title
         FROM (
           SELECT m.id, w.name || ' ' || row_number() OVER (PARTITION BY w.id ORDER BY m.date, m.start_time, m.id) AS title
             FROM meetings m
             JOIN LATERAL (SELECT id, name FROM season_weeks WHERE m.date BETWEEN start_date AND end_date ORDER BY start_date, id LIMIT 1) w ON true
            WHERE (m.schedule_id IS NOT NULL OR m.base_title IS NOT NULL) AND m.cancelled = 0 AND m.own_title = 0 AND ${open}
              AND ${isDefault("COALESCE(m.base_title, m.title)")}
         ) named
        WHERE meetings.id = named.id AND (meetings.base_title IS NULL OR meetings.title <> named.title)`,
    );
  });
}
