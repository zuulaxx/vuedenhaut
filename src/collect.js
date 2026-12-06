// Collecteur Vue d'en haut : toutes les 10 minutes, même sans visiteur, télécharge chez EUMETSAT les images
// France HD des dernières 24 h qui manquent et les garde dans Cloudflare KV (effacées toutes seules après 26 h).
// Le relais du site (eum.js) les sert ensuite directement aux visiteurs.
//
// Offre gratuite de Cloudflare : 1 000 écritures KV par jour, 50 téléchargements par exécution.
// Environ 300 à 450 images France par jour : on reste dessous, avec un garde-fou au cas où.

import { frQueries, FR_LAYERS } from "./france.js";

const EUM = "https://view.eumetsat.int/geoserver";
const KEEP_MS = 24 * 3600e3;             // fenêtre de la vidéo du site
const TTL_S = 26 * 3600;                 // durée de vie dans KV (effacement automatique, gratuit)
const MAX_FETCH = 40;                    // téléchargements par exécution (limite gratuite : 50)
const CONC = 6;                          // en parallèle (EUMETSAT en accepte 8)
const MAX_WRITES_DAY = 900;              // garde-fou sous la limite gratuite de 1 000
const INDEX = "_index";

// état du collecteur, pour le panneau « Stockage » du site (adresse /etat-collecte).
// Uniquement des chiffres sur les images : aucune donnée de visiteur.
export async function status(env) {
  const idx = await env.FRKV.get(INDEX, { type: "json" }) || {};
  const vals = Object.entries(idx.items || {}), layers = {};
  let bytes = 0, sized = 0, newest = 0, oldest = 0;
  for (const [qs, v] of vals) {
    const t = tOf(v), l = /layers=[^:]*:([a-z0-9_]+)/.exec(qs)?.[1] || "?";
    layers[l] = (layers[l] || 0) + 1;
    if (Array.isArray(v) && v[1]) { bytes += v[1]; sized++; }
    newest = Math.max(newest, t); oldest = oldest ? Math.min(oldest, t) : t;
  }
  const last = typeof idx.last === "string" ? Date.parse(idx.last) : idx.last || null;
  return Response.json({ maintenant: Date.now(), dernierPassage: last, cadenceMin: 10, stockees: vals.length,
    octets: sized ? Math.round(bytes / sized * vals.length) : null, parCouche: layers, plusRecente: newest || null, plusAncienne: oldest || null,
    ecrituresJour: idx.writes || 0, limiteEcrituresJour: 1000, ...(idx.summary || {}) },
    { headers: { "Cache-Control": "no-store" } });
}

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

const tOf = v => Array.isArray(v) ? v[0] : v;        // entrée de l'index : [heure, octets] (ou heure seule)

export async function collect(env) {
  const now = Date.now(), today = new Date(now).toISOString().slice(0, 10);
  const idx = await env.FRKV.get(INDEX, { type: "json" }) || {};
  const items = idx.items || {}, fails = idx.fails || {};
  let writes = idx.day === today ? idx.writes || 0 : 0;
  if (writes >= MAX_WRITES_DAY + 50) return;      // garde-fou : plus aucune écriture aujourd'hui

  // oublier ce qui a plus de 26 h (KV l'efface de lui-même)
  for (const [k, v] of Object.entries(items)) if (tOf(v) < now - TTL_S * 1000) delete items[k];
  for (const [k, f] of Object.entries(fails)) if (f.t < now - TTL_S * 1000) delete fails[k];

  const list = await times(), wanted = [], todo = [];
  for (const t of list) for (const qs of frQueries(t)) {
    wanted.push({ qs, t });
    if (!(qs in items) && !((fails[qs]?.n || 0) >= 3)) todo.push({ qs, t });
  }

  let waiting = 0;
  const budget = Math.min(MAX_FETCH, MAX_WRITES_DAY - 1 - writes), queue = todo.slice(0, Math.max(0, budget));
  await Promise.all(Array.from({ length: CONC }, async () => {
    for (let job; (job = queue.shift());) {
      const r = await save(env, job.qs).catch(() => "erreur");
      if (typeof r === "number") { items[job.qs] = [job.t, r]; writes++; }
      else if (r === "erreur") fails[job.qs] = { t: job.t, n: (fails[job.qs]?.n || 0) + 1 };
      else waiting++;     // pas encore publiée chez EUMETSAT : on réessaiera à la prochaine exécution
    }
  }));

  // résumé pour le panneau « Stockage » du site : couverture heure par heure des 24 dernières heures
  const hours = [], h0 = Math.floor((now - KEEP_MS) / 3600e3) * 3600e3;
  for (let h = h0; h <= now; h += 3600e3) hours.push([h, 0, 0]);
  let have = 0, left = 0;
  for (const { qs, t } of wanted) {
    const ok = qs in items, b = hours[Math.floor((t - h0) / 3600e3)];
    if (ok) have++; else if (!((fails[qs]?.n || 0) >= 3)) left++;
    if (b) { b[2]++; if (ok) b[1]++; }
  }
  const summary = { attendues: wanted.length, presentes: have, reste: left,
    echecs: Object.values(fails).filter(f => f.n >= 3).length, enAttente: waiting,
    derniereEumetsat: list[0] || null, heures: hours.filter(h => h[2]) };
  await env.FRKV.put(INDEX, JSON.stringify({ items, fails, day: today, writes: writes + 1, last: now, summary }));
}

async function save(env, qs) {
  const up = await fetch(`${EUM}/wms?${qs}`, { headers: { "User-Agent": "VueDenHaut/1.0" } });
  const type = up.headers.get("Content-Type") || "";
  if (!up.ok || !type.startsWith("image/")) { up.body?.cancel(); return "erreur"; }
  // heure pas encore disponible : EUMETSAT renvoie l'image par défaut, à ne pas garder
  if (/Default value/i.test(up.headers.get("Warning") || "")) { up.body?.cancel(); return "pas prête"; }
  await env.FRKV.put(qs, up.body, { expirationTtl: TTL_S });
  return +up.headers.get("Content-Length") || 0;
}
