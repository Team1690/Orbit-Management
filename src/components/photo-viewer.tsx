"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { XIcon } from "./icons";

type Shown = { src: string; name: string; from: DOMRect };

/** Avatars with a picture carry the person's name here (ui.tsx). */
const PHOTO = "[data-photo-of]";

/**
 * Tapping anyone's profile picture shows it big, on every page (it's in the layout). It grows out of where it was
 * tapped, and closes with a tap anywhere, the ✕, Escape or the phone's back button. Pictures often sit inside a link
 * or a button (the Members list, say), which can't hold a button of their own. So this listens for taps on the whole
 * window, before anything else gets them: the picture opens, and the rest of the row still does what it does.
 */
export function PhotoViewer() {
  const dialog = useRef<HTMLDialogElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const pathname = usePathname();

  useEffect(() => {
    function open(e: MouseEvent | KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      if (e instanceof KeyboardEvent && e.key !== "Enter" && e.key !== " ") return;
      const img = e.target instanceof Element ? e.target.closest<HTMLImageElement>(PHOTO) : null;
      if (!img) return;
      e.preventDefault();
      e.stopPropagation();
      setShown({ src: img.src, name: img.dataset.photoOf ?? "", from: img.getBoundingClientRect() });
    }
    window.addEventListener("click", open, true);
    window.addEventListener("keydown", open, true);
    return () => {
      window.removeEventListener("click", open, true);
      window.removeEventListener("keydown", open, true);
    };
  }, []);

  useEffect(() => {
    const img = picture.current;
    if (!shown || !img || !dialog.current) return;
    if (!dialog.current.open) dialog.current.showModal();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const to = img.getBoundingClientRect();
    const x = shown.from.x + shown.from.width / 2 - (to.x + to.width / 2);
    const y = shown.from.y + shown.from.height / 2 - (to.y + to.height / 2);
    img.animate([{ transform: `translate(${x}px, ${y}px) scale(${shown.from.width / to.width})` }, { transform: "none" }], { duration: 220, easing: "ease-out" });
  }, [shown]);

  // Gone to another page with it open (a back swipe): it belongs to the page before.
  useEffect(() => dialog.current?.close(), [pathname]);

  return (
    <dialog
      ref={dialog}
      aria-label={shown ? `${shown.name}'s picture` : undefined}
      onClick={(e) => e.currentTarget.close()}
      onClose={() => setShown(null)}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none bg-transparent p-0 text-white backdrop:bg-black/85"
    >
      {shown && (
        <div className="flex h-full flex-col items-center justify-center gap-5 px-6 text-center">
          <button type="button" className="absolute top-[max(1rem,env(safe-area-inset-top))] right-4 rounded-full bg-black/40 p-2.5" aria-label="Close">
            <XIcon width={22} height={22} />
          </button>
          <img ref={picture} src={shown.src} alt="" className="aspect-square w-[min(84vw,62dvh,26rem)] rounded-full bg-slate-700 object-cover" />
          <p className="text-xl font-semibold break-words">{shown.name}</p>
        </div>
      )}
    </dialog>
  );
}
