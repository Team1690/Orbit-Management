import { summarize, summaryFor } from "./attendance";
import { all } from "./db";
import { meetingsBetween } from "./meetings";
import { NOT_SET, listStudents, machineTagLabel, type Member } from "./members";
import { today, type Period } from "./periods";
import { hoursByUser } from "./visits";

// The Members → Export list: active students (captains and members) with the columns the captain ticks,
// copied as tab-separated text so it pastes straight into Google Sheets or Excel, one value per cell.

export type ExportColumn = { key: string; label: string; /** Ticked at first. */ on?: boolean; /** Counted over the chosen period. */ period?: boolean };

export const EXPORT_GROUPS: { title: string; columns: ExportColumn[] }[] = [
  {
    title: "Details",
    columns: [
      { key: "phone", label: "Phone", on: true },
      { key: "email", label: "Email" },
      { key: "grade", label: "Grade", on: true },
      { key: "subteam", label: "Subteam", on: true },
      { key: "teams", label: "Extra teams" },
      { key: "machines", label: "Machines" },
      { key: "subjects", label: "School subjects", on: true },
      { key: "birthday", label: "Birthday" },
      { key: "joined", label: "Joined" },
      { key: "shirt", label: "Shirt size", on: true },
    ],
  },
  {
    title: "Parents and health",
    columns: [
      { key: "parent_name", label: "Parent name", on: true },
      { key: "parent_phone", label: "Parent phone", on: true },
      { key: "medical", label: "Medical notes" },
    ],
  },
  {
    title: "Hours and attendance",
    columns: [
      { key: "hours", label: "Hours", period: true },
      { key: "visits", label: "Visits", period: true },
      { key: "attendance", label: "Attendance %", period: true },
      { key: "present", label: "On time", period: true },
      { key: "late", label: "Late", period: true },
      { key: "absent", label: "Absent", period: true },
      { key: "no_shows", label: "No-shows", period: true },
      { key: "missed", label: "Left without checking out", period: true },
    ],
  },
];

const COLUMNS = new Map(EXPORT_GROUPS.flatMap((g) => g.columns).map((c) => [c.key, c]));

/** One cell: on one line, and text a spreadsheet would run as a formula (= + - @) gets a leading '. */
function cell(value: string | number | null | undefined) {
  const s = value == null ? "" : String(value).replace(/[\t\r\n]+/g, " ").trim();
  return /^[=+\-@]/.test(s) ? `'${s}` : s;
}

/**
 * A phone number a sheet would misread is kept as text: all digits ("0501234567" would lose its 0) or a
 * leading + ("+972 …" would be a sum). Others, like "050-1234567", already paste as text and stay clean.
 */
function phoneCell(value: string | null | undefined) {
  if (!value) return "";
  return /^(\+[0-9 \-()]*|[0-9]+)$/.test(value) ? `="${value}"` : cell(value);
}

export type ExportFilters = { grades: string[]; teams: string[]; shirts: string[] };

/** The list as tab-separated lines (header first) and how many students are in it. */
export async function buildMemberExport(keys: string[], filters: ExportFilters, period: Period) {
  const columns = [...new Set(keys)].map((k) => COLUMNS.get(k)).filter((c): c is ExportColumn => !!c);
  const { grades, teams, shirts } = filters;
  const members = (await listStudents()).filter(
    (m) =>
      (!grades.length || grades.includes(m.grade ?? NOT_SET)) &&
      // A subteam matches the main subteam or any extra team (Strategy, Drive team, …).
      (!teams.length || teams.includes(m.subteam ?? NOT_SET) || m.teams.some((t) => teams.includes(t))) &&
      (!shirts.length || shirts.includes(m.shirt_size ?? NOT_SET)),
  );

  const needsPeriod = columns.some((c) => c.period);
  const hours = needsPeriod ? await hoursByUser(period.from, period.to) : new Map<number, { ms: number; visits: number }>();
  const lastDay = period.endDate < today() ? period.endDate : today();
  const totals = columns.some((c) => ["attendance", "present", "late", "absent", "no_shows"].includes(c.key))
    ? await summarize(await meetingsBetween(period.startDate, lastDay, false))
    : null;
  const missed = columns.some((c) => c.key === "missed")
    ? new Map(
        (
          await all<{ user_id: number; n: number }>(
            "SELECT user_id, count(*)::int AS n FROM visits WHERE out_method = 'missed' AND check_in >= ? AND check_in < ? GROUP BY user_id",
            period.from.toISOString(),
            period.to.toISOString(),
          )
        ).map((r) => [r.user_id, r.n]),
      )
    : null;

  const value = (m: Member, key: string): string => {
    const h = hours.get(m.id);
    const s = totals ? summaryFor(totals, m.id) : null;
    switch (key) {
      case "phone":
        return phoneCell(m.phone);
      case "email":
        return cell(m.email);
      case "grade":
        return cell(m.grade);
      case "subteam":
        return cell(m.subteam);
      case "teams":
        return cell(m.teams.join(", "));
      case "machines":
        return cell(m.machines.map(machineTagLabel).join(", "));
      case "subjects":
        return cell([m.subject_1, m.subject_2].filter(Boolean).join(", "));
      case "birthday":
        return cell(m.birthday);
      case "joined":
        return cell(m.joined_year);
      case "shirt":
        return cell(m.shirt_size);
      case "parent_name":
        return cell(m.parent_name);
      case "parent_phone":
        return phoneCell(m.parent_phone);
      case "medical":
        return cell(m.medical_notes);
      case "hours":
        return ((h?.ms ?? 0) / 3_600_000).toFixed(1);
      case "visits":
        return String(h?.visits ?? 0);
      case "attendance":
        return s?.rate == null ? "" : `${Math.round(s.rate * 100)}%`;
      case "present":
        return String(s?.present ?? 0);
      case "late":
        return String(s?.late ?? 0);
      case "absent":
        return String(s?.absent ?? 0);
      case "no_shows":
        return String(s?.noShows ?? 0);
      case "missed":
        return String(missed?.get(m.id) ?? 0);
      default:
        return "";
    }
  };

  const header = ["Name", ...columns.map((c) => (c.period ? `${c.label} (${period.label})` : c.label))].map(cell);
  const lines = [header.join("\t"), ...members.map((m) => [cell(m.name), ...columns.map((c) => value(m, c.key))].join("\t"))];
  return { text: lines.join("\n"), rows: members.length };
}
