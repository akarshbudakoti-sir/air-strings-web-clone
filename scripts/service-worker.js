/* The build substitutes __BUILD_VERSION__ and __SHELL_FILES__. */
/* global __BUILD_VERSION__, __SHELL_FILES__ */
const namespace = `camstrings:${self.registration.scope}:`;
const cacheKey = `${namespace}${__BUILD_VERSION__}`;
const shell = __SHELL_FILES__;
const scopedUrl = (file) => new URL(file, self.registration.scope);
const allow = (url) =>
  url.origin === self.location.origin && url.href.startsWith(self.registration.scope);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(cacheKey).then((cache) => cache.addAll(shell.map((file) => scopedUrl(file)))),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(namespace) && key !== cacheKey)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || !allow(new URL(request.url))) return;
  const url = new URL(request.url);
  const relative = url.href.slice(self.registration.scope.length);
  // Pin a controlled tab to its version to avoid mixing HTML with a different asset build.
  if (request.mode === 'navigate') {
    event.respondWith(
      caches
        .open(cacheKey)
        .then(async (cache) => (await cache.match(scopedUrl('index.html'))) ?? fetch(request)),
    );
    return;
  }
  if (!shell.includes(relative) && !relative.startsWith('vision/')) return;
  event.respondWith(
    caches.open(cacheKey).then(async (cache) => {
      const saved = await cache.match(request);
      if (saved) return saved;
      const response = await fetch(request);
      if (response.ok && response.type === 'basic') {
        try {
          await cache.put(request, response.clone());
        } catch {
          // Private browsing / storage quotas can prevent offline use; still return the asset.
        }
      }
      return response;
    }),
  );
});
