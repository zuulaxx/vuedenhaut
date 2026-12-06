// Images France HD (Meteosat-12) : mêmes adresses que frUrls() dans public/app.js.
// Partagé par le relais du site (functions/eum/wms.js) et le collecteur (collector/), qui garde ces images
// prêtes dans Cloudflare KV pendant 24 h. Si l'on change frUrls() côté site, il faut changer ce fichier aussi.

const DEG = Math.PI / 180;
export const FR_BBOX = [-5.6, 41.2, 10.0, 51.3];
const FR_W = 2600;
const FR_H = Math.round(FR_W * (FR_BBOX[3] - FR_BBOX[1]) /
  ((FR_BBOX[2] - FR_BBOX[0]) * Math.cos((FR_BBOX[1] + FR_BBOX[3]) / 2 * DEG)));
const PX_KM = Math.sqrt((FR_BBOX[2] - FR_BBOX[0]) * 111.32 * Math.cos((FR_BBOX[1] + FR_BBOX[3]) / 2 * DEG) / FR_W *
  (FR_BBOX[3] - FR_BBOX[1]) * 111.32 / FR_H);
export const FR_LAYERS = { geo: "mtg_fd:rgb_truecolour", pan: "mtg_fd:vis06_hrfi", ir: "mtg_fd:ir105_hrfi" };
export const FR_BBOX_STR = FR_BBOX.join(",");

// Adresse « canonique » d'une image WMS (paramètres toujours dans le même ordre) : sert de clé de cache et de clé KV
export const canonicalQs = (layers, bbox, w, h, fmt, time) =>
  `service=WMS&version=1.3.0&request=GetMap&layers=${layers}&styles=&crs=CRS:84&bbox=${bbox}` +
  `&width=${w}&height=${h}&format=${fmt}&time=${encodeURIComponent(time)}`;

function sunVector(t) {
  const d = new Date(t);
  const doy = (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 0)) / 864e5;
  const decl = -23.44 * DEG * Math.cos(2 * Math.PI / 365 * (doy + 10));
  const lon = -((d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600) - 12) * 15 * DEG;
  return [Math.cos(decl) * Math.cos(lon), Math.cos(decl) * Math.sin(lon), Math.sin(decl)];
}
function sunRange(bbox, t) {
  const S = sunVector(t);
  let lo = 1, hi = -1;
  for (const lon of [bbox[0], bbox[2]]) for (const lat of [bbox[1], bbox[3]]) {
    const v = Math.cos(lat * DEG) * Math.cos(lon * DEG) * S[0] + Math.cos(lat * DEG) * Math.sin(lon * DEG) * S[1] + Math.sin(lat * DEG) * S[2];
    lo = Math.min(lo, v); hi = Math.max(hi, v);
  }
  return [lo, hi];
}

// Les images France dont le site aura besoin pour l'heure t (comme frUrls)
export function frQueries(t) {
  const sz = km => { const f = Math.min(1, PX_KM / km); return [Math.max(8, Math.round(FR_W * f)), Math.max(8, Math.round(FR_H * f))]; };
  const [sLo, sHi] = sunRange(FR_BBOX, t), time = new Date(t).toISOString(), out = [];
  out.push(canonicalQs(FR_LAYERS.geo, FR_BBOX_STR, ...sz(sHi > 0.02 ? 1.6 : 1.0), "image/jpeg", time));
  if (sHi > 0.02) out.push(canonicalQs(FR_LAYERS.pan, FR_BBOX_STR, ...sz(0.45), "image/jpeg", time));
  if (sLo < 0.2) out.push(canonicalQs(FR_LAYERS.ir, FR_BBOX_STR, ...sz(0.9), "image/png", time));
  return out;
}

// Une adresse fait-elle partie des images France ? (le relais ne consulte KV que pour celles-là)
export const isFrQuery = (layers, bbox) => bbox === FR_BBOX_STR && Object.values(FR_LAYERS).includes(layers);
