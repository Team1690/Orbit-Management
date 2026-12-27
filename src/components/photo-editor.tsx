"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { removeMemberPhoto, saveMemberPhoto } from "@/actions/members";
import { Avatar } from "./ui";

/** The round frame's width on screen, and the saved picture's width in pixels. */
const FRAME = 240;
const SAVED = 384;
const MAX_ZOOM = 4;

type Picked = { img: HTMLImageElement; url: string };

const clamp = (v: number, max: number) => Math.min(max, Math.max(-max, v));

/**
 * Uploads a member's profile picture: pick a photo, drag and zoom until the face fills the circle, save.
 * The browser sends only that square, small, so a big phone photo is fine (and its location data stays behind).
 */
export function PhotoEditor({ memberId, name, photo }: { memberId: number; name: string; photo: string | null }) {
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [zoom, setZoom] = useState(1);
  /** How far the photo's middle is from the frame's middle, on screen. */
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  const drag = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => () => void (picked && URL.revokeObjectURL(picked.url)), [picked]);

  const scale = picked ? (FRAME / Math.min(picked.img.naturalWidth, picked.img.naturalHeight)) * zoom : 1;
  /** Keeps the photo covering the whole frame. */
  const within = (o: { x: number; y: number }, s = scale) =>
    picked
      ? { x: clamp(o.x, (picked.img.naturalWidth * s - FRAME) / 2), y: clamp(o.y, (picked.img.naturalHeight * s - FRAME) / 2) }
      : { x: 0, y: 0 };

  async function pick(file: File | undefined) {
    if (!file) return;
    setError(null);
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch {
      URL.revokeObjectURL(url);
      setError("That file can't be opened as a picture here. Use a JPG or PNG.");
      return;
    }
    setPicked({ img, url });
    setZoom(1);
    setOffset({ x: 0, y: 0 });
  }

  function changeZoom(next: number) {
    if (!picked) return;
    const grow = next / zoom;
    setZoom(next);
    setOffset(within({ x: offset.x * grow, y: offset.y * grow }, scale * grow));
  }

  function save() {
    if (!picked) return;
    const { img } = picked;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SAVED;
    const ctx = canvas.getContext("2d")!;
    // See-through pictures get a white background.
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, SAVED, SAVED);
    ctx.imageSmoothingQuality = "high";
    const side = FRAME / scale;
    ctx.drawImage(img, (img.naturalWidth - side) / 2 - offset.x / scale, (img.naturalHeight - side) / 2 - offset.y / scale, side, side, 0, 0, SAVED, SAVED);
    startTransition(async () => {
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.85));
      if (!blob) return setError("Couldn't save that picture. Try another one.");
      const fd = new FormData();
      fd.set("photo", blob, "photo.jpg");
      const result = await saveMemberPhoto(memberId, fd).catch(() => ({ error: "Couldn't save the picture. Check your connection and try again." }));
      if (result?.error) return setError(result.error);
      setPicked(null);
    });
  }

  return (
    <div>
      <input
        ref={input}
        type="file"
        accept="image/*"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          void pick(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {picked ? (
        <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-center sm:gap-6">
          <div
            data-no-swipe
            className="relative shrink-0 cursor-grab touch-none overflow-hidden rounded-full bg-slate-100 ring-2 ring-brand-500 active:cursor-grabbing"
            style={{ width: FRAME, height: FRAME }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = { x: e.clientX - offset.x, y: e.clientY - offset.y };
            }}
            onPointerMove={(e) => drag.current && setOffset(within({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y }))}
            onPointerUp={() => (drag.current = null)}
            onPointerCancel={() => (drag.current = null)}
          >
            <img
              src={picked.url}
              alt="The new picture"
              draggable={false}
              className="absolute top-1/2 left-1/2 max-w-none select-none"
              style={{
                width: picked.img.naturalWidth * scale,
                height: picked.img.naturalHeight * scale,
                transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px))`,
              }}
            />
          </div>
          <div className="w-full max-w-60 space-y-3">
            <p className="text-sm text-slate-600">Drag the photo until the face is in the middle of the circle.</p>
            <label className="block text-sm">
              <span className="label">Zoom</span>
              <input
                type="range"
                min={1}
                max={MAX_ZOOM}
                step={0.01}
                value={zoom}
                onChange={(e) => changeZoom(Number(e.target.value))}
                className="w-full accent-brand-600"
              />
            </label>
            <div className="flex gap-2">
              <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={busy}>
                {busy ? "Saving…" : "Save picture"}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPicked(null)} disabled={busy}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-4">
          <Avatar name={name} photo={photo} size={88} />
          <div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => input.current?.click()} disabled={busy}>
                {photo ? "Change picture" : "Upload a picture"}
              </button>
              {photo && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm text-rose-600"
                  disabled={busy}
                  onClick={() => {
                    if (confirm(`Remove ${name}'s picture?`)) startTransition(() => removeMemberPhoto(memberId));
                  }}
                >
                  Remove
                </button>
              )}
            </div>
            <p className="mt-1.5 text-xs text-slate-500">Shown to everyone on the team: on their profile, in Rides, and when they join someone&apos;s car.</p>
          </div>
        </div>
      )}
      {error && <p className="mt-2 text-sm font-medium text-rose-600">{error}</p>}
    </div>
  );
}
