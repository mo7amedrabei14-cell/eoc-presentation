/* EOC Command Deck — offline-first service worker.
 * __EOC_CACHE_VERSION__ is replaced by scripts/build-presentation.mjs.
 */
const CACHE_PREFIX = "eoc-presentation-";
const CACHE_NAME = CACHE_PREFIX + "__EOC_CACHE_VERSION__";

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

function createRangeResponse(cachedResponse, rangeHeader) {
  return cachedResponse.arrayBuffer().then((buffer) => {
    const size = buffer.byteLength;
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader || "");
    if (!match || (!match[1] && !match[2])) {
      return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } });
    }

    let start;
    let end;
    if (!match[1]) {
      const suffixLength = Number(match[2]);
      start = Math.max(0, size - suffixLength);
      end = size - 1;
    } else {
      start = Number(match[1]);
      end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    }

    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start > end) {
      return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } });
    }

    const headers = new Headers(cachedResponse.headers);
    headers.set("Accept-Ranges", "bytes");
    headers.set("Content-Range", "bytes " + start + "-" + end + "/" + size);
    headers.set("Content-Length", String(end - start + 1));
    return new Response(buffer.slice(start, end + 1), {
      status: 206,
      statusText: "Partial Content",
      headers
    });
  });
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);

    // A video element may request byte ranges. Serve those from a previously
    // downloaded complete local media file when the browser is offline.
    const rangeHeader = request.headers.get("range");
    if (rangeHeader) {
      const fullResponse = await cache.match(new Request(url.href));
      if (fullResponse) return createRangeResponse(fullResponse, rangeHeader);
      try {
        return await fetch(request);
      } catch (_error) {
        return new Response(null, { status: 503, statusText: "Offline media is not cached" });
      }
    }

    // Keep the deck shell current when online; use the saved copy when offline.
    if (request.mode === "navigate") {
      try {
        const response = await fetch(request);
        if (response && response.ok) await cache.put(request, response.clone());
        return response;
      } catch (_error) {
        return (await cache.match(request)) ||
          (await cache.match(new URL("./index.html", self.registration.scope).href)) ||
          new Response("This presentation has not been saved for offline use yet.", {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" }
          });
      }
    }

    // Cache-first for images, local videos and the offline asset manifest.
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;

    try {
      const response = await fetch(request);
      if (response && response.ok && response.type !== "opaque") {
        await cache.put(new Request(url.href), response.clone());
      }
      return response;
    } catch (_error) {
      return new Response(null, { status: 503, statusText: "Offline asset is not cached" });
    }
  })());
});
