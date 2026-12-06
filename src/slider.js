// Relais des images GeoColor du CIRA (slider.cira.colostate.edu).
// Le site du CIRA n'autorise pas les pages web à lire ses images directement (pas d'en-tête CORS) :
// cette fonction les récupère et les garde en cache dans le réseau Cloudflare, au plus près des visiteurs.
// Les images sont horodatées et ne changent jamais : une fois en cache, le CIRA n'est plus sollicité.

const UPSTREAM = "https://slider.cira.colostate.edu/data/";
const ALLOWED = new RegExp(
  "^(json/[a-z0-9-]+/full_disk/geocolor/(?:latest_times|\\d{8}_by_hour)\\.json" +
  "|imagery/\\d{4}/\\d{2}/\\d{2}/[a-z0-9-]+---full_disk/(?:geocolor|band_\\d{2})/\\d{14}/\\d{2}/\\d{3}_\\d{3}\\.png)$"
);

export async function slider(request, path, waitUntil) {
  if (!ALLOWED.test(path)) return new Response("Introuvable", { status: 404 });

  const isJson = path.endsWith(".json");
  const cache = caches.default;
  const key = new Request(new URL(request.url).origin + "/slider/" + path);
  const hit = await cache.match(key);
  if (hit) { const r = new Response(hit.body, hit); r.headers.set("X-Source", "cache"); return r; }

  let up;
  try {
    up = await fetch(UPSTREAM + path, {
      headers: { "User-Agent": "TerreEnDirect/1.0" },
      cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": isJson ? 30 : 604800, "404": 60, "500-599": 0 } },
    });
  } catch (e) {
    return new Response("Source indisponible", { status: 502 });
  }
  if (!up.ok) return new Response("Source indisponible", { status: up.status === 404 ? 404 : 502 });

  const res = new Response(up.body, {
    headers: {
      "Content-Type": isJson ? "application/json" : "image/png",
      "Cache-Control": isJson ? "public, max-age=30" : "public, max-age=604800, immutable",
      "Access-Control-Allow-Origin": "*",
      "X-Source": "cira",
    },
  });
  waitUntil(cache.put(key, res.clone()).catch(() => {}));
  return res;
}
