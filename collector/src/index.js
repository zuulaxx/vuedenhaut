// Collecteur Vue d'en haut : toutes les 10 minutes, même sans visiteur, télécharge chez EUMETSAT les images
// France HD des dernières 24 h qui manquent et les garde dans Cloudflare KV (effacées toutes seules après 26 h).
// Le relais du site (functions/eum/wms.js) les sert ensuite directement aux visiteurs.
//
// Offre gratuite de Cloudflare : 1 000 écritures KV par jour, 50 téléchargements par exécution.
// Environ 300 à 450 images France par jour : on reste dessous, avec un garde-fou au cas où.

import { frQueries, FR_LAYERS } from "../../shared/france.js";

const EUM = "https://view.eumetsat.int/geoserver";
const KEEP_MS = 24 * 3600e3;             // fenêtre de la vidéo du site
const TTL_S = 26 * 3600;                 // durée de vie dans KV (effacement automatique, gratuit)
const MAX_FETCH = 40;                    // téléchargements par exécution (limite gratuite : 50)
const CONC = 6;                          // en parallèle (EUMETSAT en accepte 8)
const MAX_WRITES_DAY = 900;              // garde-fou sous la limite gratuite de 1 000
const INDEX = "_index";

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(collect(env));
  },
  // état lisible dans un navigateur (aucune action)
  async fetch(request, env) {
    const idx = await env.FRKV.get(INDEX, { type: "json" }) || {};
    const n = Object.keys(idx.items || {}).length;
    return Response.json({ images: n, jour: idx.day, ecritures: idx.writes, derniere: idx.last });
  },
};

async function times() {
  const [ws, name] = FR_LAYERS.geo.split(":");
  const r = await fetch(`${EUM}/${ws}/${name}/ows?service=WMS&version=1.3.0&request=GetCapabilities`,
    { headers: { "User-Agent": "VueDenHaut/1.0" } });
  const m = /<Dimension[^>]*name="time"[^>]*>([^<]*)</.exec(await r.text());
  if (!m) throw new Error("pas de dimension temps");
  const parts = m[1].trim().split("/");
  const end = Date.parse(parts[1] || parts[0]), step = parseDur(parts[2]);
  const out = [];
  for (let t = end; t >= Date.now() - KEEP_MS - 1800e3; t -= step) out.push(t);
  return out;      // du plus récent au plus ancien
}
function parseDur(s) {
  const m = /PT(?:(\d+)H)?(?:(\d+)M)?/.exec(s || "");
  return m ? ((+m[1] || 0) * 60 + (+m[2] || 10)) * 60e3 : 600e3;
}

async function collect(env) {
  const now = Date.now(), today = new Date(now).toISOString().slice(0, 10);
  const idx = await env.FRKV.get(INDEX, { type: "json" }) || {};
  const items = idx.items || {}, fails = idx.fails || {};
  let writes = idx.day === today ? idx.writes || 0 : 0;
  let changed = false;

  // oublier ce qui a plus de 26 h (KV l'efface de lui-même)
  for (const [k, t] of Object.entries(items)) if (t < now - TTL_S * 1000) { delete items[k]; changed = true; }
  for (const [k, f] of Object.entries(fails)) if (f.t < now - TTL_S * 1000) { delete fails[k]; changed = true; }

  const todo = [];
  for (const t of await times())
    for (const qs of frQueries(t)) if (!(qs in items) && !((fails[qs]?.n || 0) >= 3)) todo.push({ qs, t });

  const budget = Math.min(MAX_FETCH, MAX_WRITES_DAY - 1 - writes), queue = todo.slice(0, Math.max(0, budget)), tried = queue.length;
  await Promise.all(Array.from({ length: CONC }, async () => {
    for (let job; (job = queue.shift());) {
      const r = await save(env, job.qs).catch(() => "erreur");
      if (r === "ok") { items[job.qs] = job.t; writes++; changed = true; }
      else if (r === "erreur") { fails[job.qs] = { t: job.t, n: (fails[job.qs]?.n || 0) + 1 }; changed = true; }
      // "pas prête" : l'image n'existe pas encore chez EUMETSAT, on réessaiera à la prochaine exécution
    }
  }));

  if (changed || idx.day !== today) {
    await env.FRKV.put(INDEX, JSON.stringify({ items, fails, day: today, writes: writes + 1, last: new Date(now).toISOString(),
      reste: todo.length - tried }));
  }
}

async function save(env, qs) {
  const up = await fetch(`${EUM}/wms?${qs}`, { headers: { "User-Agent": "VueDenHaut/1.0" } });
  const type = up.headers.get("Content-Type") || "";
  if (!up.ok || !type.startsWith("image/")) { up.body?.cancel(); return "erreur"; }
  // heure pas encore disponible : EUMETSAT renvoie l'image par défaut, à ne pas garder
  if (/Default value/i.test(up.headers.get("Warning") || "")) { up.body?.cancel(); return "pas prête"; }
  await env.FRKV.put(qs, up.body, { expirationTtl: TTL_S });
  return "ok";
}
