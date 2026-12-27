"use client";

import { useEffect, useState } from "react";
import { removePushSubscription, savePushSubscription, sendTestPush } from "@/actions/push";
import { Card } from "./ui";

type State = "loading" | "on" | "off" | "denied" | "ios-install" | "insecure" | "unsupported";
type What = "alerts" | "reminders";

function keyBytes(base64: string) {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

/** Whether this device gets notifications, and the actions to change that. */
function usePush(publicKey: string, what: What) {
  const [state, setState] = useState<State>("loading");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  /** Turned on just now, on this page (so a prompt can say so before it goes away). */
  const [justEnabled, setJustEnabled] = useState(false);

  useEffect(() => {
    (async () => {
      const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
      const standalone = window.matchMedia("(display-mode: standalone)").matches;
      if (!window.isSecureContext) return setState("insecure");
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        return setState(ios && !standalone ? "ios-install" : "unsupported");
      }
      const reg = await navigator.serviceWorker.register("/sw.js");
      const sub = await reg.pushManager.getSubscription();
      setState(sub ? "on" : Notification.permission === "denied" ? "denied" : "off");
    })().catch(() => setState("unsupported"));
  }, []);

  async function enable() {
    setBusy(true);
    setNote(null);
    try {
      if ((await Notification.requestPermission()) !== "granted") return setState("denied");
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
      const { ok } = await savePushSubscription(sub.toJSON());
      setState(ok ? "on" : "off");
      setJustEnabled(ok);
      if (!ok) setNote("This browser's push service isn't supported.");
    } catch {
      setNote(`Couldn't turn on ${what} on this device.`);
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    setBusy(true);
    try {
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (sub) {
        await removePushSubscription(sub.endpoint);
        await sub.unsubscribe();
      }
      setState("off");
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    const { sent } = await sendTestPush();
    setNote(sent ? `Sent to ${sent} device${sent === 1 ? "" : "s"}.` : "None of your devices have notifications on.");
    setBusy(false);
  }

  return { state, busy, note, justEnabled, enable, disable, test };
}

function Controls({ push, what }: { push: ReturnType<typeof usePush>; what: What }) {
  const { state, busy, note, enable, disable, test } = push;
  const label = what === "alerts" ? "Alerts" : "Reminders";
  const messages: Partial<Record<State, string>> = {
    loading: "Checking this device…",
    denied: "Notifications are blocked for this app. Allow them in your phone or browser settings, then reload.",
    "ios-install": `On iPhone, add the app to your Home Screen first (Share → Add to Home Screen), open it from there, then turn ${what} on.`,
    insecure: "Notifications need the app to be opened over https.",
    unsupported: "This browser doesn't support notifications.",
  };

  return (
    <div className="text-sm">
      {state === "on" || state === "off" ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className={`font-medium ${state === "on" ? "text-emerald-700" : "text-slate-600"}`}>
            {state === "on" ? `${label} are on for this device.` : `${label} are off for this device.`}
          </span>
          {state === "on" ? (
            <>
              <button type="button" className="btn btn-secondary btn-sm" onClick={test} disabled={busy}>
                Send test
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={disable} disabled={busy}>
                Turn off
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-primary btn-sm" onClick={enable} disabled={busy}>
              Turn on {what}
            </button>
          )}
        </div>
      ) : (
        <p className="text-slate-500">{messages[state]}</p>
      )}
      {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
    </div>
  );
}

/** Turns notifications on or off for the device in use: "alerts" for captains, "reminders" for members. */
export function PushToggle({ publicKey, what = "alerts" }: { publicKey: string; what?: What }) {
  return <Controls push={usePush(publicKey, what)} what={what} />;
}

/** For someone who signed up: a notification on this device once they're approved. Their reminders are on from then too. */
export function ApprovalPrompt({ publicKey, saved }: { publicKey: string; saved: boolean }) {
  const push = usePush(publicKey, "reminders");
  if (saved || push.justEnabled) return <p className="text-sm font-medium text-emerald-700">You&apos;ll get a notification here when you&apos;re approved.</p>;
  if (push.state === "ios-install") {
    return (
      <p className="text-sm text-slate-600">
        Want a notification when you&apos;re approved? On iPhone, add the app to your Home Screen first (Share → Add to Home Screen), then open it from there and log in.
      </p>
    );
  }
  if (push.state !== "off" && push.state !== "on") return null;
  return (
    <div>
      <button type="button" className="btn btn-primary w-full" onClick={push.enable} disabled={push.busy}>
        Notify me when I&apos;m approved
      </button>
      {push.note && <p className="mt-1 text-xs text-slate-500">{push.note}</p>}
    </div>
  );
}

/**
 * The home screen's "Reminders" card. It asks to turn reminders on and disappears once they
 * are on for this device; they can still be tested or turned off in Profile.
 */
export function ReminderPrompt({ publicKey }: { publicKey: string }) {
  const push = usePush(publicKey, "reminders");
  if (push.state === "loading" || push.state === "unsupported" || push.state === "insecure") return null;
  if (push.state === "on") {
    return push.justEnabled ? (
      <Card title="Reminders">
        <p className="text-sm font-medium text-emerald-700">Reminders are on for this device. You can turn them off in Profile.</p>
      </Card>
    ) : null;
  }
  return (
    <Card title="Reminders">
      <p className="mb-3 text-sm text-slate-600">Get a notification when you can answer for a meeting, and a reminder before it.</p>
      <Controls push={push} what="reminders" />
    </Card>
  );
}
