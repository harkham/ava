// Ava's service worker: it receives the notifications (Web Push) and opens the right page when you tap them. No offline
// cache: Ava needs the server for everything, and each page always stays up to date.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// A notification sent by Ava (src/core/push.ts): { title, body, url, tag, lang, actions }.
self.addEventListener('push', (event) => {
  let message = { title: 'Ava', body: '', url: '#/' };
  try {
    message = { ...message, ...event.data.json() };
  } catch {
    // unreadable content: a notification is shown anyway (Chrome requires it)
  }
  event.waitUntil(
    self.registration.showNotification(message.title, {
      body: message.body,
      tag: message.tag,
      // Same tag: the new one replaces the old one, but the phone still vibrates.
      renotify: Boolean(message.tag),
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      lang: message.lang,
      // The number of the button comes back on tap.
      actions: message.actions?.map(({ title }, i) => ({ action: String(i), title })),
      data: { url: message.url, actions: message.actions?.map((a) => a.url) },
    }),
  );
});

// Tapping the notification: goes back to Ava if she is open (without reloading), otherwise opens her, on the right
// page.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { url, actions } = event.notification.data ?? {};
  const hash = (event.action && actions?.[Number(event.action)]) || url || '#/';
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        open.postMessage({ type: 'ouvrir', hash });
        return;
      }
      await self.clients.openWindow(`/${hash}`);
    })(),
  );
});
