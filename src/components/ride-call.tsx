"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { IncomingCall } from "@/lib/ride-calls";
import { Avatar } from "./ui";

type State = { call: IncomingCall | null; watch: boolean };

/** While a call could come (a passenger at a meeting that's on), the open app looks this often. */
const LOOK_EVERY = 8_000;
const BUZZ = [900, 250, 900, 250, 900];
const BUZZ_EVERY = 3_600;

/** A phone-like ring: two quick double tones every two seconds, until the returned function is called. */
function startRinging() {
  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioContext();
  } catch {}
  const tone = (at: number, length: number) => {
    if (!ctx) return;
    const gain = ctx.createGain();
    gain.connect(ctx.destination);
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.5, at + 0.02);
    gain.gain.setValueAtTime(0.5, at + length - 0.03);
    gain.gain.linearRampToValueAtTime(0, at + length);
    for (const frequency of [880, 1108]) {
      const osc = ctx.createOscillator();
      osc.type = "square";
      osc.frequency.value = frequency;
      osc.connect(gain);
      osc.start(at);
      osc.stop(at + length);
    }
  };
  const ring = () => {
    if (ctx?.state !== "running") return;
    for (const start of [0, 0.45, 1.1, 1.55]) tone(ctx.currentTime + start, 0.35);
  };
  // Browsers keep a page quiet until it's touched, so without an earlier tap the sound starts at the first one.
  const wake = () => void ctx?.resume().then(ring, () => {});
  const buzz = () => void navigator.vibrate?.(BUZZ);
  wake();
  buzz();
  const ringing = setInterval(ring, 2_000);
  const buzzing = setInterval(buzz, BUZZ_EVERY);
  document.addEventListener("pointerdown", wake);
  return () => {
    clearInterval(ringing);
    clearInterval(buzzing);
    document.removeEventListener("pointerdown", wake);
    navigator.vibrate?.(0);
    void ctx?.close().catch(() => {});
  };
}

/**
 * The full-screen alarm when your driver taps "Leaving now". It's on every page: the service worker says when a
 * call comes in, and passengers' phones also look by themselves, for those without notifications.
 * `initial` comes with the layout, which is drawn again whenever someone's ride changes.
 */
export function RideCall({ initial }: { initial: State }) {
  const router = useRouter();
  const pathname = usePathname();
  const dialog = useRef<HTMLDialogElement>(null);
  const [call, setCall] = useState(initial.call);
  const [watch, setWatch] = useState(initial.watch);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const update = useCallback((now: State) => {
    setWatch(now.watch);
    // The same call keeps the same object, so the ringing isn't restarted.
    setCall((was) => (was && now.call && was.meeting_id === now.call.meeting_id && was.driver_id === now.call.driver_id ? was : now.call));
  }, []);

  const look = useCallback(async () => {
    try {
      const res = await fetch("/api/ride-call", { cache: "no-store" });
      if (res.ok) update((await res.json()) as State);
    } catch {}
  }, [update]);

  useEffect(() => update(initial), [initial, update]);

  // Going to another page looks again: someone may have given them a seat since.
  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    void look();
  }, [pathname, look]);

  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && void look();
    const onMessage = (e: MessageEvent) => e.data?.type === "ride-call" && void look();
    document.addEventListener("visibilitychange", onVisible);
    navigator.serviceWorker?.addEventListener("message", onMessage);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      navigator.serviceWorker?.removeEventListener("message", onMessage);
    };
  }, [look]);

  useEffect(() => {
    if (!watch) return;
    const id = setInterval(() => document.visibilityState === "visible" && void look(), LOOK_EVERY);
    return () => clearInterval(id);
  }, [watch, look]);

  useEffect(() => {
    if (!call) return;
    dialog.current?.showModal();
    return startRinging();
  }, [call]);

  if (!call) return null;

  async function answer(yes: boolean) {
    if (!call) return;
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch("/api/ride-answer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "call", meeting_id: call.meeting_id, driver_id: call.driver_id, yes: yes ? 1 : 0 }),
      });
      if (!res.ok) throw new Error(String(res.status));
      const reg = await navigator.serviceWorker?.getRegistration();
      for (const n of (await reg?.getNotifications({ tag: `ride-call-${call.meeting_id}` })) ?? []) n.close();
      setCall(null);
      router.refresh();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="ride-call-title"
      onCancel={(e) => e.preventDefault()}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none bg-rose-600 p-0 text-white"
    >
      <div className="flex h-full flex-col items-center justify-between px-6 py-12 text-center">
        <div className="flex flex-1 flex-col items-center justify-center gap-6">
          <span className="relative flex">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-white opacity-40" />
            <span className="relative rounded-full ring-4 ring-white">
              <Avatar name={call.driver} photo={call.photo} size={144} zoom={false} />
            </span>
          </span>
          <div>
            <h2 id="ride-call-title" className="text-3xl font-bold tracking-tight">
              {call.driver} is leaving now
            </h2>
            <p className="mt-2 text-xl">Come to the main hallway.</p>
          </div>
        </div>
        <div className="w-full max-w-sm space-y-3">
          {failed && <p className="text-sm font-semibold">That didn&apos;t go through. Check your connection and try again.</p>}
          <button
            type="button"
            autoFocus
            disabled={busy}
            onClick={() => answer(true)}
            className="keep-light w-full rounded-2xl bg-white py-4 text-xl font-bold text-black shadow-lg disabled:opacity-60"
          >
            I&apos;m coming
          </button>
          <p className="text-sm">This also checks you out.</p>
          <button type="button" disabled={busy} onClick={() => answer(false)} className="w-full py-2 text-base font-medium underline disabled:opacity-60">
            I&apos;m not coming
          </button>
        </div>
      </div>
    </dialog>
  );
}
