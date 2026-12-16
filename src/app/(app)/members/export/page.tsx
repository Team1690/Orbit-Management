import type { Metadata } from "next";
import Link from "next/link";
import { CHIP_CLASS, Card, PageHeader } from "@/components/ui";
import { requireStaff } from "@/lib/auth";
import { EXPORT_GROUPS } from "@/lib/member-export";
import { EXTRA_TEAMS, GRADES, NOT_SET, SHIRT_SIZES, SUBTEAMS } from "@/lib/members";
import { currentPeriod, listSeasons } from "@/lib/periods";
import { CopyExportForm } from "./copy-form";

export const metadata: Metadata = { title: "Export members" };

/** One row of checkbox chips; each ticked chip adds `name=value` to the request. */
function Choices({ legend, name, options }: { legend: string; name: string; options: { value: string; label: string; on?: boolean }[] }) {
  return (
    <fieldset>
      <legend className="label">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <label key={o.value} className={CHIP_CLASS}>
            <input type="checkbox" name={name} value={o.value} defaultChecked={o.on} className="size-4 accent-brand-600" />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const withNotSet = (values: string[]) => [...values.map((v) => ({ value: v, label: v })), { value: NOT_SET, label: "Not set" }];

export default async function ExportMembersPage() {
  await requireStaff();
  const [period, seasons] = await Promise.all([currentPeriod(), listSeasons()]);
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Export members"
        subtitle="Copies a list of active students (captains and members). Paste it into Google Sheets or Excel: every value lands in its own cell."
        actions={
          <Link href="/members" className="btn btn-secondary">
            Back to members
          </Link>
        }
      />
      <CopyExportForm>
        <Card title="What to include">
          <div className="space-y-4">
            <p className="text-sm text-slate-500">The name always comes first. Tick the columns you want after it.</p>
            {EXPORT_GROUPS.map((g) => (
              <Choices key={g.title} legend={g.title} name="col" options={g.columns.map((c) => ({ value: c.key, label: c.label, on: c.on }))} />
            ))}
            <fieldset>
              <legend className="label">Hours and attendance for</legend>
              <div className="grid gap-3 sm:grid-cols-3">
                <select name="season" defaultValue="" className="input sm:col-span-3">
                  <option value="">{period.label} (now)</option>
                  {seasons.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <label className="text-sm text-slate-600 sm:col-span-3">Or pick dates (both, to use them instead):</label>
                <input name="from" type="date" aria-label="From" className="input" />
                <input name="to" type="date" aria-label="To" className="input" />
              </div>
            </fieldset>
          </div>
        </Card>
        <Card title="Who to include">
          <div className="space-y-4">
            <p className="text-sm text-slate-500">
              Tick any mix of choices. A group left empty includes everyone; ticking several in one group includes members matching any of them.
            </p>
            <Choices legend="Grade" name="grade" options={withNotSet(GRADES)} />
            <Choices legend="Subteam or team" name="subteam" options={withNotSet([...SUBTEAMS, ...EXTRA_TEAMS])} />
            <Choices legend="Shirt size" name="shirt" options={withNotSet(SHIRT_SIZES)} />
          </div>
        </Card>
      </CopyExportForm>
    </div>
  );
}
