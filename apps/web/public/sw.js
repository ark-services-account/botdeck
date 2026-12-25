// Shows push notifications and opens the thread they are about. It has no `fetch` handler and
// caches nothing on purpose: every page and API answer still comes from the server, so an old copy
// of the app can never outlive a deploy. Keep it that way.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

function readMessage(event) {
  try {
    const { title, body, tag, path } = event.data.json();
    if (typeof title === "string" && typeof body === "string") {
      return { title, body, tag: String(tag), path: String(path) };
    }
  } catch {
    // Browsers stop delivering to a worker that shows nothing, so an unreadable message still shows.
  }
  return { title: "New activity", body: "Open the app to see it", tag: "push", path: "/" };
}

self.addEventListener("push", (event) => {
  const { title, body, tag, path } = readMessage(event);
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      // Without this a second alert for the same thread replaces the first in silence.
      renotify: true,
      icon: "/icon-192x192.png",
      badge: "/notification-badge-96x96.png",
      data: { path },
    }),
  );
});

/** Only ever a page of this app, whatever the message said. */
function targetUrl(path) {
  const url = new URL(path, self.location.origin);
  return url.origin === self.location.origin ? url : new URL("/", self.location.origin);
}

/** Asks an open page to go there itself, which keeps what is typed in it. */
function navigateInPage(client, path) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(false), 1000);
    channel.port1.onmessage = () => {
      clearTimeout(timer);
      resolve(true);
    };
    client.postMessage({ type: "open-thread", path }, [channel.port2]);
  });
}

async function open(path) {
  const url = targetUrl(path);
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const shown = windows.find((client) => new URL(client.url).pathname === url.pathname);
  const client = shown ?? windows[0];
  if (client === undefined) return self.clients.openWindow(url.href);
  await client.focus().catch(() => undefined);
  if (shown || (await navigateInPage(client, url.pathname))) return;
  await client.navigate(url.href);
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(open(event.notification.data?.path ?? "/"));
});

// The browser replaced this device's address. A page does the same on its next visit, but this
// keeps notifications coming until then.
self.addEventListener("pushsubscriptionchange", (event) => {
  const options = event.oldSubscription?.options;
  if (!options) return;
  event.waitUntil(
    self.registration.pushManager.subscribe(options).then((subscription) =>
      fetch("/api/push/subscribe", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(subscription),
      }),
    ),
  );
});
