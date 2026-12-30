const CACHE_NAME = 'larofit-v153';

const STATIC_ASSETS = [
  '/index.html',
  '/workout.html',
  '/programs.html',
  '/builder.html',
  '/ai-builder.html',
  '/progress.html',
  '/measurements.html',
  '/profile.html',
  '/signup.html',
  '/onboarding.html',
  '/login.html',
  '/join.html',
  '/trainer.html',
  '/welcome.html',
  '/welcome-app.webp',
  '/privacy.html',
  '/terms.html',
  '/disclaimer.html',
  '/larofit.css?v=153',
  '/larofit-nav.js?v=153',
  '/larofit-exercises.js?v=153',
  '/supabase-client.js?v=153',
  '/supabase.min.js',
  '/manifest.json',
  '/sw.js',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png'
];

// Install — cache all static assets
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

// Activate — clear old caches
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

// Fetch — network first, fall back to cache
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  if (!event.request.url.startsWith(self.location.origin)) return;

  event.respondWith(
    fetch(event.request)
      .then(response => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() =>
        caches.match(event.request).then(cached => cached || caches.match('/index.html'))
      )
  );
});
