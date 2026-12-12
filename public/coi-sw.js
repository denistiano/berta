/*
 * Berta: tiny service worker that makes the page cross-origin isolated on static hosts
 * (GitHub Pages cannot set headers). Cross-origin isolation enables SharedArrayBuffer, which
 * ONNX Runtime needs for multi-threaded WASM — Whisper runs ~3x faster on the CPU with it.
 * It only adds headers to same-origin responses; nothing is cached here.
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const r = e.request;
  if (r.cache === "only-if-cached" && r.mode !== "same-origin") return;
  if (new URL(r.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(r).then((res) => {
      if (!res || res.status === 0 || res.type === "opaqueredirect") return res;
      const h = new Headers(res.headers);
      h.set("Cross-Origin-Embedder-Policy", "credentialless");
      h.set("Cross-Origin-Opener-Policy", "same-origin");
      h.set("Cross-Origin-Resource-Policy", "same-origin");
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
    }),
  );
});
