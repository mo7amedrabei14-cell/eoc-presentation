/* EOC Command Deck — version-locked offline package.
 * Cache version is injected by scripts/build-presentation.mjs.
 */
const CACHE_PREFIX = "eoc-presentation-";
const CACHE_NAME = CACHE_PREFIX + "__EOC_CACHE_VERSION__";
const OFFLINE_SCOPE = new URL(self.registration.scope);

function send(port, payload) {
  try { port?.postMessage(payload); } catch (_error) {}
}

function isInsideScope(url) {
  return url.origin === OFFLINE_SCOPE.origin && url.pathname.startsWith(OFFLINE_SCOPE.pathname);
}

function mimeLooksWrong(url, response) {
  const path = new URL(url).pathname.toLowerCase();
  const media = /\.(?:png|jpe?g|webp|gif|svg|avif|ico|mp4|webm|mov|m4v|ogv|m3u8|mpd|ts|m4s|mp3|wav|ogg|m4a|aac|vtt|srt)$/.test(path);
  const type = response.headers.get("content-type") || "";
  return media && /text\/html/i.test(type);
}

async function notifyProgress(port, done, total, url) {
  send(port, { type: "progress", done, total, file: new URL(url).pathname.split("/").pop() || "presentation" });
}

async function prepareOfflinePackage(port) {
  const cache = await caches.open(CACHE_NAME);
  const manifestUrl = new URL("offline-assets.json", OFFLINE_SCOPE).href;
  const manifestResponse = await fetch(manifestUrl, { cache: "no-store", credentials: "same-origin" });

  if (!manifestResponse.ok) {
    throw new Error("تعذّر تحميل قائمة الملفات. تأكد أن آخر نسخة منشورة على GitHub Pages.");
  }

  const manifest = await manifestResponse.json();
  const expectedVersion = CACHE_NAME.slice(CACHE_PREFIX.length);
  if (!manifest || manifest.version !== expectedVersion || !Array.isArray(manifest.assets)) {
    throw new Error("إصدار ملفات العرض لا يطابق إصدار التخزين. حدّث الصفحة ثم أعد المحاولة.");
  }

  const paths = [
    "./",
    "./index.html",
    "./eoc-command-deck.html",
    "./offline-assets.json",
    "./sw.js",
    ...manifest.assets
  ];
  const uniqueUrls = [];
  const seen = new Set();

  for (const path of paths) {
    const url = new URL(path.replace(/^\.\//, ""), OFFLINE_SCOPE);
    if (!isInsideScope(url)) throw new Error("ملف خارج مجلد العرض: " + path);
    if (!seen.has(url.href)) {
      seen.add(url.href);
      uniqueUrls.push(url.href);
    }
  }

  const failures = [];
  let done = 0;
  const total = uniqueUrls.length;

  // Three downloads at a time keeps browser memory and network usage controlled.
  for (let offset = 0; offset < uniqueUrls.length; offset += 3) {
    const batch = uniqueUrls.slice(offset, offset + 3);
    await Promise.all(batch.map(async (url) => {
      try {
        const request = new Request(url, { method: "GET", credentials: "same-origin" });
        const cached = await cache.match(request);
        if (!cached) {
          const response = await fetch(request, { cache: "reload" });
          if (!response.ok || response.type === "opaque") {
            throw new Error("HTTP " + response.status);
          }
          if (mimeLooksWrong(url, response)) {
            throw new Error("The media URL returned HTML instead of a media file.");
          }
          await cache.put(request, response.clone());
        }
      } catch (error) {
        failures.push({ url, reason: error?.message || "Download failed" });
      } finally {
        done += 1;
        await notifyProgress(port, done, total, url);
      }
    }));
  }

  const result = {
    type: "complete",
    version: expectedVersion,
    total,
    cached: total - failures.length,
    failures
  };
  // Replace the previous offline copy only after every asset is cached.
  if (failures.length === 0 && done === total) {
    const names = await caches.keys();
    await Promise.all(names
      .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map((name) => caches.delete(name)));
  }

  send(port, result);
  return result;
}

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

async function matchPreviousCache(request) {
  const names = await caches.keys();
  for (const name of names) {
    if (!name.startsWith(CACHE_PREFIX) || name === CACHE_NAME) continue;
    const previous = await caches.open(name);
    const response = await previous.match(request, { ignoreSearch: true });
    if (response) return response;
  }
  return null;
}

self.addEventListener("activate", (event) => {
  // Keep the last complete offline copy until the new version is fully cached.
  event.waitUntil(self.clients.claim());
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

self.addEventListener("message", (event) => {
  const message = event.data || {};
  const port = event.ports?.[0];

  if (message.type === "EOC_GET_VERSION") {
    send(port, {
      type: "version",
      version: CACHE_NAME.slice(CACHE_PREFIX.length),
      scope: OFFLINE_SCOPE.href
    });
    return;
  }

  if (message.type === "EOC_PREPARE_OFFLINE") {
    event.waitUntil(prepareOfflinePackage(port).catch((error) => {
      send(port, {
        type: "error",
        message: error?.message || "تعذّر تجهيز ملفات العرض دون إنترنت."
      });
    }));
  }
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (!isInsideScope(url)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);

    // Support video seeking from a complete locally cached media file.
    const rangeHeader = request.headers.get("range");
    if (rangeHeader) {
      const fullRequest = new Request(url.href);
      const fullResponse = await cache.match(fullRequest) || await matchPreviousCache(fullRequest);
      if (fullResponse) return createRangeResponse(fullResponse, rangeHeader);
      try {
        return await fetch(request);
      } catch (_error) {
        return new Response(null, { status: 503, statusText: "Offline media is not cached" });
      }
    }

    // The presentation shell is network-first when online and cache-backed offline.
    if (request.mode === "navigate") {
      try {
        const response = await fetch(request);
        if (response && response.ok) await cache.put(request, response.clone());
        return response;
      } catch (_error) {
        return (await cache.match(request)) ||
          (await cache.match(new URL("./index.html", OFFLINE_SCOPE).href)) ||
          (await matchPreviousCache(request)) ||
          (await matchPreviousCache(new Request(new URL("./index.html", OFFLINE_SCOPE).href))) ||
          new Response("This presentation has not been saved for offline use yet.", {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" }
          });
      }
    }

    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;

    try {
      const response = await fetch(request);
      if (response && response.ok && response.type !== "opaque") {
        await cache.put(new Request(url.href), response.clone());
      }
      return response;
    } catch (_error) {
      const previous = await matchPreviousCache(request);
      if (previous) return previous;
      return new Response(null, { status: 503, statusText: "Offline asset is not cached" });
    }
  })());
});
