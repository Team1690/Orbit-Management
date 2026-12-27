// Service worker: shows push notifications and opens the app when one is tapped.
// What each field of a notification means: PushPayload in src/lib/push.ts.

// A new version takes over right away: it keeps no pages or files, so there's nothing to mix up.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

const APP_ICON = "/pwa-icon/192";
/** Long buzzes with short gaps, like a phone ringing (Android). */
const RING = [900, 250, 900, 250, 900, 250, 900, 250, 900, 250, 900];

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "Orbit", body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(show(data));
});

async function show(data) {
  // Rings inside the app too, where it's open (ride-call.tsx).
  if (data.ring) await tellWindows();
  const icon = (data.icon && (await picture(data.icon))) || APP_ICON;
  if (data.ring && data.tag) {
    // Replaced rather than updated, so every ring makes a sound again.
    for (const n of await self.registration.getNotifications({ tag: data.tag })) n.close();
  }
  const actions = data.actions || [];
  await self.registration.showNotification(data.title || "Orbit", {
    body: data.body || "",
    icon,
    badge: APP_ICON,
    tag: data.tag,
    renotify: Boolean(data.tag),
    // FYIs about open meetings someone isn't expected at arrive quietly (iPhones ignore this).
    silent: Boolean(data.silent),
    // On a computer these stay up until they're answered.
    requireInteraction: Boolean(data.ring) || actions.length > 0,
    ...(data.ring ? { vibrate: RING } : {}),
    actions: actions.map(({ action, title }) => ({ action, title })),
    data: { url: data.url || "/dashboard", actions, tag: data.tag },
  });
}

/** Profile pictures are only for signed-in people, so they're fetched here with the session and handed over whole. */
async function picture(url) {
  try {
    const res = await fetch(url, { credentials: "same-origin", signal: AbortSignal.timeout(4000) });
    const type = res.headers.get("Content-Type") || "";
    if (!res.ok || !type.startsWith("image/")) return null;
    let binary = "";
    for (const byte of new Uint8Array(await res.arrayBuffer())) binary += String.fromCharCode(byte);
    return `data:${type};base64,${btoa(binary)}`;
  } catch {
    return null;
  }
}

async function tellWindows() {
  for (const w of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) w.postMessage({ type: "ride-call" });
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const button = event.action && (data.actions || []).find((a) => a.action === event.action);
  event.waitUntil(button ? answer(button, data) : open(data.url));
});

/** A button on the notification: sends the answer and says what came of it, without opening the app. */
async function answer(button, data) {
  let result = null;
  try {
    const res = await fetch(button.post, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(button.body),
    });
    if (res.ok) result = await res.json();
  } catch {}
  // No connection, or signed out: the app can still take the answer.
  if (!result) return open(data.url);
  await tellWindows();
  if (result.message) {
    await self.registration.showNotification(result.message, { icon: APP_ICON, badge: APP_ICON, tag: data.tag, silent: true, data: { url: data.url } });
  }
}

async function open(path) {
  const url = new URL(path || "/dashboard", self.location.origin).href;
  for (const w of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) {
    if (new URL(w.url).origin === self.location.origin && "focus" in w) {
      w.navigate(url);
      return w.focus();
    }
  }
  return self.clients.openWindow(url);
}
