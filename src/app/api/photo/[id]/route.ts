import type { NextRequest } from "next/server";
import { getUser } from "@/lib/auth";
import { readPhoto } from "@/lib/photos";

/** A member's profile picture, for anyone signed in. */
export async function GET(request: NextRequest, { params }: RouteContext<"/api/photo/[id]">) {
  if (!(await getUser())) return new Response(null, { status: 401 });
  const id = Number((await params).id);
  const photo = Number.isSafeInteger(id) ? await readPhoto(id) : undefined;
  if (!photo) return new Response(null, { status: 404 });
  // The address changes with every new picture, so the right version never goes stale.
  const current = request.nextUrl.searchParams.get("v") === photo.version;
  return new Response(photo.bytes, {
    headers: {
      "Content-Type": "image/jpeg",
      "Cache-Control": current ? "private, max-age=31536000, immutable" : "private, no-cache",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
