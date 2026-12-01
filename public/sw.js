/* LyS Lavados — Service Worker para Notificaciones Push (iOS Safari 16.4+ & Android) */

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'LyS Lavados',
    body: 'Tenés una nueva notificación en tu panel.',
    url: '/admin?tab=agenda',
    tag: 'lys-general',
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    } catch {
      const text = event.data.text();
      if (text) payload.body = text;
    }
  }

  const options = {
    body: payload.body,
    icon: '/icon-192.png',
    badge: '/favicon-32x32.png',
    tag: payload.tag || 'lys-notification',
    renotify: true,
    vibrate: [150, 75, 150],
    data: {
      url: payload.url || '/admin?tab=agenda',
    },
  };

  event.waitUntil(self.registration.showNotification(payload.title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawUrl =
    (event.notification && event.notification.data && event.notification.data.url) ||
    '/admin?tab=agenda';
  const targetUrl =
    typeof rawUrl === 'string' && rawUrl.startsWith('/') && !rawUrl.startsWith('//')
      ? rawUrl
      : '/admin?tab=agenda';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          try {
            if ('navigate' in client) {
              client.navigate(targetUrl);
            }
          } catch {
            // ignore navigation errors on cross-context clients
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
