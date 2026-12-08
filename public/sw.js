const STATIC_CACHE = "sas-subcon-static-v25";
const APP_CACHE_PREFIX = "sas-subcon-";
const OFFLINE_URL = "/offline.html";
const PRECACHE_URLS = [
    OFFLINE_URL,
    "/css/style.css",
    "/css/tailwind.css",
    "/css/theme.css",
    "/css/company_brand.css",
    "/css/dashboard.css",
    "/css/pwa.css",
    "/js/auth_guard.js",
    "/js/bulk_upload.js",
    "/js/company_brand.js",
    "/js/professional_ui.js",
    "/js/theme_manager.js",
    "/js/user_messages.js",
    "/js/pwa.js",
    "/images/sas-subcon-logo.svg",
    "/images/sas-subcon-favicon.svg",
    "/icons/icon-192x192.png",
    "/icons/icon-512x512.png"
];

self.addEventListener("install", (event) => {
    event.waitUntil(
        caches.open(STATIC_CACHE)
            .then((cache) => cache.addAll(PRECACHE_URLS))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches.keys()
            .then((cacheNames) => Promise.all(
                cacheNames
                    .filter((cacheName) => cacheName.startsWith(APP_CACHE_PREFIX) && cacheName !== STATIC_CACHE)
                    .map((cacheName) => caches.delete(cacheName))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener("fetch", (event) => {
    const request = event.request;
    if (request.method !== "GET") return;

    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;

    if (request.mode === "navigate") {
        event.respondWith(
            fetch(request, { cache: "no-store" })
                .then(response => {
                    if (response.status === 401) {
                        return Response.redirect("/user/login-page", 302);
                    }
                    return response;
                })
                .catch(async () => {
                    const offlinePage = await caches.match(OFFLINE_URL);
                    return offlinePage || Response.error();
                })
        );
        return;
    }

    if (!/^\/(?:css|js|images|icons)\//.test(url.pathname)) {
        // API, form, and document/PDF requests remain network-only.
        event.respondWith(
            fetch(request, { cache: "no-store" }).then(async response => {
                if (response.status === 401) {
                    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
                    clients.forEach(client => client.postMessage({ type: "SESSION_EXPIRED", status: response.status }));
                } else if (response.status === 403) {
                    try {
                        const data = await response.clone().json();
                        if (/session|log in|login|valid|inactive|expired/i.test(data.message || "")) {
                            const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
                            clients.forEach(client => client.postMessage({ type: "SESSION_EXPIRED", status: response.status }));
                        }
                    } catch (_) {}
                }
                return response;
            })
        );
        return;
    }

    event.respondWith(
        caches.match(request).then((cachedResponse) => {
            if (cachedResponse) return cachedResponse;

            return fetch(request).then((response) => {
                if (!response.ok || response.type !== "basic") return response;

                return caches.open(STATIC_CACHE)
                    .then((cache) => cache.put(request, response.clone()))
                    .then(() => response)
                    .catch((error) => {
                        console.warn("SAS_SUBCON static asset could not be cached:", error);
                        return response;
                    });
            });
        })
    );
});
