// Relais des images WMS d'EUMETSAT (view.eumetsat.int).
// EUMETSAT met 2 à 4 s à fabriquer chaque image et n'en accepte que 8 à la fois par visiteur : en gardant
// les images en cache dans le réseau Cloudflare, chaque image n'est fabriquée qu'une fois pour tous les visiteurs.
// Seules les images horodatées (qui ne changent jamais) passent par ici, avec des paramètres vérifiés.
// Images France HD : le collecteur (collect.js) les enregistre à l'avance dans Cloudflare KV (lien FRKV) ;
// elles sont alors servies tout de suite, sans attendre EUMETSAT.

import { canonicalQs, isFrQuery } from "./france.js";

const UPSTREAM = "https://view.eumetsat.int/geoserver/wms";
const LAYER = /^[a-z0-9_]+:[a-z0-9_]+$/;
const NUM = /^-?\d+(\.\d+)?$/;

export async function wms(request, env, waitUntil) {
  const q = new URL(request.url).searchParams;
  const layers = q.get("layers") || "", fmt = q.get("format") || "", time = q.get("time") || "";
  const bbox = (q.get("bbox") || "").split(","), w = +q.get("width"), h = +q.get("height");
  if (q.get("request") !== "GetMap" || !LAYER.test(layers) || !/^image\/(jpeg|png)$/.test(fmt) ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(time) || bbox.length !== 4 || !bbox.every(v => NUM.test(v)) ||
      !(w >= 8 && w <= 4096 && h >= 8 && h <= 4096 && Number.isInteger(w) && Number.isInteger(h)))
    return new Response("Requête refusée", { status: 400 });

  // adresse reconstruite à partir des seuls paramètres vérifiés (même ordre pour tous : une seule entrée de cache)
  const qs = canonicalQs(layers, bbox.join(","), w, h, fmt, time);
  const cache = caches.default;
  const key = new Request(new URL(request.url).origin + "/eum/wms?" + qs);
  const hit = await cache.match(key);
  // X-Source (affiché dans le panneau Stockage) : kv = stock du collecteur, cache = cache Cloudflare, eumetsat = direct
  if (hit) return hit.headers.get("X-Source") === "kv" ? hit : relabel(hit, "cache");

  // image France déjà enregistrée par le collecteur
  if (env.FRKV && isFrQuery(layers, bbox.join(","))) {
    try {
      const kv = await env.FRKV.get(qs, { type: "arrayBuffer", cacheTtl: 86400 });
      if (kv) {
        const res = new Response(kv, { headers: { "Content-Type": fmt, "Access-Control-Allow-Origin": "*",
          "Cache-Control": "public, max-age=604800, immutable", "X-Source": "kv" } });
        waitUntil(cache.put(key, res.clone()).catch(() => {}));
        return res;
      }
    } catch (e) { /* KV indisponible : on passe par EUMETSAT */ }
  }

  let up;
  try {
    up = await fetch(`${UPSTREAM}?${qs}`, { headers: { "User-Agent": "VueDenHaut/1.0" },
      cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 604800, "404": 60, "500-599": 0 } } });
  } catch (e) {
    return new Response("Source indisponible", { status: 502 });
  }
  const type = up.headers.get("Content-Type") || "";
  if (!up.ok || !type.startsWith("image/"))
    return new Response("Source indisponible (" + up.status + ")", { status: up.ok ? 502 : up.status, headers: { "Cache-Control": "no-store" } });

  // heure pas (encore) disponible : le serveur renvoie l'image par défaut, qu'il ne faut surtout pas garder
  const warning = up.headers.get("Warning") || "";
  const keep = !/Default value/i.test(warning) && Date.parse(time) < Date.now();
  const headers = { "Content-Type": type, "Access-Control-Allow-Origin": "*",
    "Cache-Control": keep ? "public, max-age=604800, immutable" : "no-store", "X-Source": "eumetsat" };
  if (warning) headers.Warning = warning;
  const res = new Response(up.body, { headers });
  if (keep) waitUntil(cache.put(key, res.clone()).catch(() => {}));
  return res;
}

function relabel(res, src) {
  const r = new Response(res.body, res);
  r.headers.set("X-Source", src);
  return r;
}
