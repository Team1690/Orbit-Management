import { cache } from "react";
import { all, one, run } from "./db";
import { randomToken } from "./password";

// Members' profile pictures: a small square JPEG each, cropped and shrunk in the browser of the captain or
// lead mentor who uploads it (photo-editor.tsx) and kept in the database. Served by /api/photo/[id] to
// signed-in people only.

/** Far more than the uploader ever sends (about 30 KB). */
const MAX_BYTES = 400_000;

const url = (userId: number, version: string) => `/api/photo/${userId}?v=${version}`;

/** Everyone's picture address, by user id; looked up once per page. */
export const photoUrls = cache(async () => {
  const rows = await all<{ user_id: number; version: string }>("SELECT user_id, version FROM member_photos");
  return new Map(rows.map((r) => [r.user_id, url(r.user_id, r.version)]));
});

/** One person's picture address, or null without one. */
export async function photoUrl(userId: number) {
  const row = await one<{ version: string }>("SELECT version FROM member_photos WHERE user_id = ?", userId);
  return row ? url(userId, row.version) : null;
}

export async function readPhoto(userId: number) {
  const row = await one<{ jpeg: string; version: string }>("SELECT jpeg, version FROM member_photos WHERE user_id = ?", userId);
  return row && { bytes: new Uint8Array(Buffer.from(row.jpeg, "base64")), version: row.version };
}

/** Saves a JPEG as someone's picture; false when it isn't one, or is too big. */
export async function savePhoto(userId: number, bytes: Uint8Array, byId: number) {
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (!jpeg || bytes.length > MAX_BYTES) return false;
  await run(
    `INSERT INTO member_photos (user_id, jpeg, version, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET jpeg = EXCLUDED.jpeg, version = EXCLUDED.version, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
    userId,
    Buffer.from(bytes).toString("base64"),
    randomToken(9),
    byId,
    new Date().toISOString(),
  );
  return true;
}

export async function removePhoto(userId: number) {
  await run("DELETE FROM member_photos WHERE user_id = ?", userId);
}
