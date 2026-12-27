import { NextResponse } from "next/server";
import { getUser } from "@/lib/auth";
import { incomingCall } from "@/lib/ride-calls";

/** Whether the signed-in person's driver is calling them now (ride-call.tsx). */
export async function GET() {
  const user = await getUser();
  if (!user) return NextResponse.json({ call: null, watch: false }, { status: 401 });
  if (user.role === "info") return NextResponse.json({ call: null, watch: false });
  return NextResponse.json(await incomingCall(user.id), { headers: { "Cache-Control": "no-store" } });
}
