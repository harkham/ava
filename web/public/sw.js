// Ava's service worker: it receives the notifications (Web Push) and opens the right page when you tap them, and it
// receives what other apps share with Ava. No offline cache: Ava needs the server for everything, and each page always
// stays up to date.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// “Share” → Ava (share_target, in the manifest): Android sends a form. It stays on the device, in a cache that the Chat
// empties when it takes it (web/src/share.ts): nothing goes to the server until you press Send. Any other request passes.
const SHARED = 'ava-share';
self.addEventListener('fetch', (event) => {
  if (event.request.method === 'POST' && new URL(event.request.url).pathname === '/share') event.respondWith(receiveShare(event.request));
});
async function receiveShare(request) {
  try {
    const form = await request.formData();
    const value = (name) => (typeof form.get(name) === 'string' ? form.get(name) : '');
    const files = form.getAll('files').filter((file) => typeof file !== 'string' && file.size > 0);
    const note = {
      title: value('title'),
      text: value('text'),
      url: value('url'),
      files: files.map((file, i) => ({ key: `/share/${i}`, name: file.name || `file-${i + 1}`, type: file.type })),
    };
    // The previous one, if it was never taken.
    await self.caches.delete(SHARED);
    const cache = await self.caches.open(SHARED);
    await Promise.all(files.map((file, i) => cache.put(note.files[i].key, new Response(file))));
    await cache.put('/share/note', new Response(JSON.stringify(note)));
  } catch (error) {
    // The Chat says that nothing arrived.
    console.warn('Share not kept:', error);
  }
  return Response.redirect(new URL('/#/chat/share', self.location.origin).href, 303);
}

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
