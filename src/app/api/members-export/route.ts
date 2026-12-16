import { NextResponse, type NextRequest } from "next/server";
import { getUser, isStaff } from "@/lib/auth";
import { buildMemberExport } from "@/lib/member-export";
import { periodFromSearch } from "@/lib/periods";

/**
 * The Members → Export list as tab-separated text, for the page to copy to the clipboard.
 * col= picks the columns (Name always comes first); grade, subteam and shirt filter like before
 * (several allowed, none = everyone); season or from/to pick the period for hours and attendance.
 */
export async function GET(request: NextRequest) {
  const user = await getUser();
  if (!isStaff(user)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const sp = request.nextUrl.searchParams;
  const period = await periodFromSearch({ season: sp.get("season") ?? undefined, from: sp.get("from") ?? undefined, to: sp.get("to") ?? undefined });
  const { text, rows } = await buildMemberExport(sp.getAll("col"), { grades: sp.getAll("grade"), teams: sp.getAll("subteam"), shirts: sp.getAll("shirt") }, period);
  return new NextResponse(text, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Rows": String(rows) },
  });
}
