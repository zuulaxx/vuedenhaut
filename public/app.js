"use strict";
/* =====================================================================
   Vue d'en haut — globe recomposé à partir de 5 satellites géostationnaires
   - images "de base" (disque entier, résolution modérée) pour toute l'animation
   - images "détail" : seulement la zone visible, au niveau de zoom qu'il faut
     pour avoir au moins un pixel d'image par pixel d'écran
   ===================================================================== */

const DEG = Math.PI / 180;
const REQ = 6378.137, RPOL = 6356.7523;
const EUM = "https://view.eumetsat.int/geoserver";      // listes d'images ; les images passent par le relais /eum/wms
const BASE_URL = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.1.1" +
  "&LAYERS=BlueMarble_NextGeneration&SRS=EPSG:4326&BBOX=-180,-90,180,90&WIDTH=4096&HEIGHT=2048&FORMAT=image/jpeg";
const FOV = 32 * DEG, TAN_HALF = Math.tan(FOV / 2);
const MAX_SCALE = 9000;        // zoom max (px par radian au sol) : au-delà, plus aucun détail dans les images
const FR_MAX_K = 20000;        // France : images à 500 m (~1 pixel satellite pour 2 pixels d'écran au zoom max)
const inFrance = (lat, lon) => lon >= -5.6 * DEG && lon <= 10 * DEG && lat >= 41.2 * DEG && lat <= 51.3 * DEG;
const POLL_MS = 60e3;          // recherche de nouvelles images
const C0 = 0.309, POW = 4, WB = 2e-4;   // mélange des satellites (identique au shader)
const FG = 32;                 // finesse de la grille de mouvement des nuages (cases par côté de l'image)

// France : photos aériennes de l'IGN (Géoplateforme, licence ouverte) jusqu'à ~20 cm par pixel.
// Elles prennent le relais des satellites quand on zoome au-delà de ce que les satellites peuvent montrer.
const ORTHO_URL = (z, x, y) => "https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0" +
  `&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&TILEMATRIXSET=PM&FORMAT=image/jpeg&TILEMATRIX=${z}&TILEROW=${y}&TILECOL=${x}`;
const ORTHO_ZMAX = 19;
const ORTHO_BOXES = [            // lonMin, latMin, lonMax, latMax : métropole + Corse, puis outre-mer
  [-5.6, 41.2, 9.9, 51.3], [-61.9, 15.8, -60.9, 16.6], [-61.3, 14.3, -60.8, 14.95],
  [-54.7, 2.1, -51.5, 5.85], [55.15, -21.45, 55.9, -20.8], [44.9, -13.1, 45.35, -12.6]];
const ORTHO_IN = 11000, ORTHO_FULL = 26000;          // échelle au sol (px/rad) : début / fin du passage aux photos
const CLOUD_OUT = 260000;                           // au-delà, plus de nuages par-dessus les photos (~25 m/px)
const AUTO_FLAT = 8000;                             // le globe passe en carte à ce zoom (au-dessus de la France)
const ORTHO_MAX_K = 256 * 2 ** ORTHO_ZMAX / (2 * Math.PI) * 1.4;   // zoom max en France (px/rad)
const inOrtho = (lat, lon) => ORTHO_BOXES.some(([a, b, c, d]) => lon >= a * DEG && lon <= c * DEG && lat >= b * DEG && lat <= d * DEG);

// Appareil : les téléphones ont moins de mémoire graphique et de bande passante
const MOBILE = matchMedia("(pointer: coarse)").matches || Math.min(screen.width, screen.height) < 820;
const PROFILE = MOBILE
  ? { maxLoads: 6, detailTexels: 36e6, base1h: 0, window: 10 }
  : { maxLoads: 10, detailTexels: 90e6, base1h: 1, window: 18 };
// Au-delà de 3 h, on ne garde en mémoire que les images autour de l'instant lu (lecture en flux, comme une vidéo)
const streaming = () => state.hours > 3;

// Navigation des images (paramètres CIRA SLIDER, ajustés en mesurant le disque) :
// ifov = angle de visée couvert par un pixel au niveau 0 (radians), d'après la grille officielle de chaque instrument :
// ABI (GOES) 56 µrad à 2 km, AHI (Himawari) 11 000 px rééchantillonnés en 11 008, SEVIRI (Meteosat) 3 712 px.
// Valeurs vérifiées en superposant les côtes : moins de 2 km d'écart.
const SATS = [
  { id: "goes18", name: "GOES-18", region: "Pacifique Est", lon: -137.0, kind: "slider", key: "goes-18",
    tile: 678, ifov: 0.303744 / 678, H: 42164.16, sweepX: true, cadence: 10, maxLevel: 4, irProd: "band_13", irMax: 3, irLvl: [0.25, 0.78] },
  { id: "goes19", name: "GOES-19", region: "Amériques · Atlantique", lon: -75.0, kind: "slider", key: "goes-19",
    tile: 678, ifov: 0.303744 / 678, H: 42164.16, sweepX: true, cadence: 10, maxLevel: 4, irProd: "band_13", irMax: 3, irLvl: [0.25, 0.78] },
  // Meteosat-12 : « vraies couleurs » d'EUMETSAT (ce que verrait un œil humain depuis l'espace, noir la nuit)
  { id: "mtg", name: "Meteosat-12", region: "Europe · Afrique", lon: 0, kind: "wms", layer: "mtg_fd:rgb_truecolour",
    bbox: [-80, -81, 80, 81], cadence: 10, maxPx: 32000, pan: "mtg_fd:vis06_hrfi", ir: "mtg_fd:ir105_hrfi", panKm: 2, irLvl: [0.15, 0.9] },
  { id: "msg9", name: "Meteosat-9", region: "Océan Indien", lon: 45.5, kind: "slider", key: "meteosat-9",
    tile: 464, ifov: 8 * 65536 / 13642337 * DEG, H: 42171.2, sweepX: false, cadence: 15, maxLevel: 3, irProd: "band_09", irMax: 3, irLvl: [0.15, 0.97] },
  { id: "hima", name: "Himawari-9", region: "Asie · Océanie", lon: 140.69, kind: "slider", key: "himawari",
    tile: 688, ifov: 11000 / 688 * 65536 / 40932549 * DEG, H: 42171.7, sweepX: false, cadence: 10, maxLevel: 4, irProd: "band_13", irMax: 3, irLvl: [0.25, 0.78] },
];
SATS.forEach((s, i) => Object.assign(s, { idx: i, times: [], tsStr: new Map(), imgs: new Map(), flows: new Map(), flowShown: null,
  err: null, det: null, detNext: null }));

const state = {
  hours: 24, speed: 24,           // toujours 24 h d'images ; minutes de données par seconde réelle
  playing: true, live: false, t: 0, start: 0, end: 0, rate: 0, buffering: false,
  borders: false, iss: false, active: null, detSats: [], detSlots: [],
  frOnly: false,                  // mode « France » : seulement la France HD, rien d'autre n'est téléchargé
};
const view = { mode: "globe", lat: 46.6 * DEG, lon: 2.5 * DEG, alt: 2.6, k: 0, W: 0, H: 0, dpr: 1, scale: 1, auto: false };
let dirty = true, overlayDirty = true;

/* =====================================================================
   WebGL : programme principal + passe de netteté
   ===================================================================== */
const glc = document.getElementById("gl");
const gl = glc.getContext("webgl2", { antialias: false, premultipliedAlpha: false, alpha: false });
if (!gl) {
  document.getElementById("loading").textContent = "Votre navigateur ne gère pas WebGL 2 : impossible d'afficher le globe.";
  throw new Error("WebGL2 indisponible");
}
const MAX_TEX = gl.getParameter(gl.MAX_TEXTURE_SIZE);

const VS = `#version 300 es
in vec2 p; out vec2 vUv; void main(){ vUv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
uniform vec2 uRes; uniform int uMode;
uniform vec3 uN, uE, uU; uniform float uD, uTan;
uniform float uLonC, uMercC, uK;
uniform vec3 uSun;
uniform sampler2D uBase; uniform float uBaseOk;
uniform sampler2D t0a, t0b, t1a, t1b, t2a, t2b, t3a, t3b, t4a, t4b;   // images de base (A, B pour le fondu)
uniform sampler2D d0a, d0b, d1a, d1b;                                 // images détail (2 emplacements)
uniform vec4 uGeo[5];   // lon0, H, sweepX, type (0 géostationnaire, 1 équirectangulaire)
uniform vec4 uScl[5];   // géo : échelles u,v, décalage du centre ; équirect : lonMin, latMax, 1/largeur, 1/hauteur
uniform vec4 uMix[5];   // fondu, image dispo
uniform int uDS[2];     // satellite de chaque emplacement détail (-1 = aucun)
uniform vec4 uDR[2];    // zone couverte par l'image détail (coordonnées de l'image entière)
uniform vec4 uDM[2];    // fondu, dispo, mouvement applicable
uniform sampler2D uFlow;  // déplacement des nuages entre les images A et B (un carré par satellite)
in vec2 vUv;
out vec4 o;
const float PI = 3.14159265359;
const float REQ = 6378.137, RPOL = 6356.7523;
const float E2 = 1.0 - (RPOL * RPOL) / (REQ * REQ);
const float R2 = (REQ * REQ) / (RPOL * RPOL);

float wrapPi(float a){ return mod(a + PI, 2.0 * PI) - PI; }

vec2 satUV(int i, float lat, float lon, out float ok){
  vec4 g = uGeo[i], s = uScl[i];
  vec2 uv;
  ok = 1.0;
  if (g.w > 0.5) {
    uv = vec2((wrapPi(lon) - s.x) * s.z, (s.y - lat) * s.w);
  } else {
    float phic = atan(RPOL * RPOL / (REQ * REQ) * tan(lat));
    float c = cos(phic);
    float rc = RPOL / sqrt(1.0 - E2 * c * c);
    float dl = lon - g.x;
    float sx = g.y - rc * c * cos(dl);
    float sy = -rc * c * sin(dl);
    float sz = rc * sin(phic);
    if (g.y * (g.y - sx) - (sy * sy + R2 * sz * sz) < 0.0) ok = 0.0;
    float len = length(vec3(sx, sy, sz));
    float x, y;
    if (g.z > 0.5) { x = asin(-sy / len); y = atan(sz / sx); }
    else           { x = atan(-sy / sx);  y = asin(sz / len); }
    uv = vec2(0.5 + s.z + x * s.x, 0.5 + s.w - y * s.y);
  }
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) ok = 0.0;
  return uv;
}

float satW(int i, float lat, float lon){
  float c = cos(lat) * cos(lon - uGeo[i].x);
  return pow(clamp((c - ${C0}) / ${(1 - C0).toFixed(3)}, 0.0, 1.0), ${POW.toFixed(1)});
}

// Mouvement : un nuage situé en p sur l'image A se trouve en p + f sur l'image B
vec2 flowAt(int i, vec2 uv){     // colonnes 0-4 : satellites, 5-6 : zones détail
  vec2 q = clamp(uv, ${0.5 / FG}, ${1 - 0.5 / FG});
  return texture(uFlow, vec2((float(i) + q.x) / 7.0, q.y)).rg;
}
// Mouvement mesuré sur l'image détail (plus précis) là où elle existe
vec2 detailFlow(int k, vec4 r, vec4 m, vec2 uv, vec2 f){
  if (m.w < 0.5) return f;
  vec2 q = (uv - r.xy) / (r.zw - r.xy);
  float e = min(min(q.x, 1.0 - q.x), min(q.y, 1.0 - q.y));
  return mix(f, flowAt(5 + k, q), smoothstep(0.0, 0.03, e));
}

vec3 detail(sampler2D da, sampler2D db, vec4 r, vec4 m, vec2 uv, vec2 ua, vec2 ub, vec3 col){
  vec2 sz = r.zw - r.xy;
  vec2 q = (uv - r.xy) / sz;
  float e = min(min(q.x, 1.0 - q.x), min(q.y, 1.0 - q.y));
  float a = smoothstep(0.0, 0.006, e) * m.y;
  vec2 qa = m.z > 0.5 ? (ua - r.xy) / sz : q, qb = m.z > 0.5 ? (ub - r.xy) / sz : q;
  vec3 d = mix(texture(da, clamp(qa, 0.0, 1.0)).rgb, texture(db, clamp(qb, 0.0, 1.0)).rgb, m.x);
  return mix(col, d, a);
}

void addSat(int i, sampler2D ta, sampler2D tb, float lat, float lon, inout vec3 acc, inout float ws){
  vec4 m = uMix[i];
  if (m.y < 0.5) return;
  float ok; vec2 uv = satUV(i, lat, lon, ok);
  float w = satW(i, lat, lon) * ok;
  if (w < 1e-4) return;          // ce satellite ne voit pas ce point : rien à calculer (rendu bien plus léger)
  vec2 f = m.z > 0.5 ? flowAt(i, uv) : vec2(0.0);
  if (uDS[0] == i) f = detailFlow(0, uDR[0], uDM[0], uv, f);
  if (uDS[1] == i) f = detailFlow(1, uDR[1], uDM[1], uv, f);
  vec2 fa = uv - f * m.x, fb = uv + f * (1.0 - m.x);     // chaque image est déplacée vers l'instant affiché
  // Le sol, lui, ne bouge pas : on ne fait glisser l'image que là où le mouvement explique mieux le passage
  // d'une image à l'autre (nuages). Ailleurs, côtes et frontières restent exactement à leur place.
  vec3 sa = texture(ta, uv, 1.0).rgb, sb = texture(tb, uv, 1.0).rgb;
  vec3 ma = texture(ta, fa, 1.0).rgb, mb = texture(tb, fb, 1.0).rgb;
  float g = smoothstep(0.012, 0.06, dot(abs(sa - sb) - abs(ma - mb), vec3(0.3333)));
  vec2 ua = mix(uv, fa, g), ub = mix(uv, fb, g);
  vec3 col = mix(texture(ta, ua).rgb, texture(tb, ub).rgb, m.x);
  if (uDS[0] == i) col = detail(d0a, d0b, uDR[0], uDM[0], uv, ua, ub, col);
  if (uDS[1] == i) col = detail(d1a, d1b, uDR[1], uDM[1], uv, ua, ub, col);
  acc += w * col;
  ws += w;
}

vec3 background(vec2 fc){ return vec3(0.0); }   // l'espace : noir (pas d'étoiles ajoutées)

void main(){
  vec2 fc = gl_FragCoord.xy;
  vec2 ndc = fc / uRes * 2.0 - 1.0;
  vec3 p; float lat, lon;

  if (uMode == 0) {
    vec3 C = uN * uD;
    vec3 d = normalize(-uN + ndc.x * uTan * (uRes.x / uRes.y) * uE + ndc.y * uTan * uU);
    float b = dot(C, d), c = dot(C, C) - 1.0, disc = b * b - c;
    if (disc < 0.0) {
      o = vec4(background(fc), 1.0);
      return;
    }
    p = C + (-b - sqrt(disc)) * d;
    lat = asin(clamp(p.z, -1.0, 1.0));
    lon = atan(p.y, p.x);

  } else {
    vec2 px = fc - 0.5 * uRes;
    lon = wrapPi(uLonC + px.x / uK);
    lat = 2.0 * atan(exp(uMercC + px.y / uK)) - 0.5 * PI;
    if (abs(lat) > 1.4844) { o = vec4(background(fc), 1.0); return; }
    p = vec3(cos(lat) * cos(lon), cos(lat) * sin(lon), sin(lat));
  }

  vec3 base = vec3(0.0);     // là où aucun satellite ne voit (pôles) : noir, pas d'image inventée

  vec3 acc = vec3(0.0); float ws = 0.0;
  addSat(0, t0a, t0b, lat, lon, acc, ws);
  addSat(1, t1a, t1b, lat, lon, acc, ws);
  addSat(2, t2a, t2b, lat, lon, acc, ws);
  addSat(3, t3a, t3b, lat, lon, acc, ws);
  addSat(4, t4a, t4b, lat, lon, acc, ws);
  vec3 col = (acc + ${WB} * base) / (ws + ${WB});
  o = vec4(col, 1.0);
}`;

// Passe finale : netteté, étalonnage, mise à l'échelle de l'écran, et relief du sol en haute définition.
// Sous un ciel dégagé, le jour, les détails fins du sol (photos IGN en France, mosaïque Sentinel-2 ailleurs)
// sont reportés sur l'image satellite en direct, qui garde sa lumière et ses couleurs ; les nuages restent ceux
// du satellite. En vue très rapprochée sur la France, on passe aux photos aériennes elles-mêmes.
const FS_POST = `#version 300 es
precision highp float;
uniform sampler2D uTex; uniform vec2 uPx; uniform float uAmt; uniform vec2 uRing;
uniform int uMode; uniform vec3 uN, uE, uU, uSun; uniform float uD, uTan, uLonC, uMercC, uKp; uniform vec2 uRes;
uniform sampler2D uO0, uO1;     // sol en haute définition (ancienne zone, nouvelle zone)
uniform vec4 uOR0, uOR1;        // vue Carte : écran -> texture (uv = xy + écran * zw)
uniform vec4 uOM0, uOM1;        // vue Globe : Mercator -> texture
uniform vec4 uOL;               // niveaux de détail : net et « flou satellite », pour chaque zone
uniform vec3 uOF;               // fondu vers les photos, nuages gardés par-dessus, force du relief
uniform sampler2D uMk;          // photo satellite du jour : masque de la France (lon/lat linéaires)
uniform vec4 uClip;             // lon0, lat1, 1/dlon, 1/dlat du masque (radians)
uniform float uPhM;             // 1 = photo du jour affichée (découpée sur la France)
uniform float uFrOnly;          // 1 = mode France : noir en dehors de la zone France HD
in vec2 vUv; out vec4 o;
const float PI = 3.14159265359;
bool where(out vec3 P, out float lat, out float lon){
  vec2 ndc = vUv * 2.0 - 1.0;
  if (uMode == 0) {
    vec3 C = uN * uD;
    vec3 d = normalize(-uN + ndc.x * uTan * (uRes.x / uRes.y) * uE + ndc.y * uTan * uU);
    float b = dot(C, d), c = dot(C, C) - 1.0, disc = b * b - c;
    if (disc < 0.0) return false;
    P = C + (-b - sqrt(disc)) * d;
    lat = asin(clamp(P.z, -1.0, 1.0)); lon = atan(P.y, P.x);
  } else {
    vec2 px = (vUv - 0.5) * uRes;
    lon = uLonC + px.x / uKp;
    lat = 2.0 * atan(exp(uMercC + px.y / uKp)) - 0.5 * PI;
    P = vec3(cos(lat) * cos(lon), cos(lat) * sin(lon), sin(lat));
  }
  return true;
}
vec2 slotUV(vec4 r, vec4 m, float lat, float lon){
  if (uMode == 1) return r.xy + vUv * r.zw;
  float X = (lon + PI) / (2.0 * PI), Y = (PI - log(tan(0.25 * PI + 0.5 * lat))) / (2.0 * PI);
  return vec2(X * m.x + m.y, Y * m.z + m.w);
}
vec4 samp(sampler2D t, vec2 q, vec2 lod, out vec4 blur){
  if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) { blur = vec4(0.0); return vec4(0.0); }
  blur = textureLod(t, q, lod.y);
  return textureLod(t, q, lod.x);
}
void main(){
  vec3 c = texture(uTex, vUv).rgb;
  vec3 n = texture(uTex, vUv + vec2(uPx.x, 0.0)).rgb + texture(uTex, vUv - vec2(uPx.x, 0.0)).rgb
         + texture(uTex, vUv + vec2(0.0, uPx.y)).rgb + texture(uTex, vUv - vec2(0.0, uPx.y)).rgb;
  // micro-contraste (relief des nuages) : écart avec la moyenne un peu plus large
  // (rayon adapté au grossissement : quand un pixel satellite couvre plusieurs pixels d'écran, on accentue plus large)
  vec2 rr = uRing.x * uPx;
  vec3 n2 = texture(uTex, vUv + vec2(rr.x, 0.0)).rgb + texture(uTex, vUv - vec2(rr.x, 0.0)).rgb
          + texture(uTex, vUv + vec2(0.0, rr.y)).rgb + texture(uTex, vUv - vec2(0.0, rr.y)).rgb
          + texture(uTex, vUv + rr * 0.7071).rgb + texture(uTex, vUv - rr * 0.7071).rgb
          + texture(uTex, vUv + vec2(rr.x, -rr.y) * 0.7071).rgb + texture(uTex, vUv + vec2(-rr.x, rr.y) * 0.7071).rgb;
  c = clamp(c + (c - n * 0.25) * uAmt + (c - n2 * 0.125) * uRing.y, 0.0, 1.0);
  if (uOF.x > 0.0 || uOF.z > 0.0) {
    vec3 P; float lat, lon;
    if (where(P, lat, lon)) {
      vec4 b0, b1;
      vec4 p0 = samp(uO0, slotUV(uOR0, uOM0, lat, lon), uOL.xy, b0);
      vec4 p1 = samp(uO1, slotUV(uOR1, uOM1, lat, lon), uOL.zw, b1);
      vec4 p = vec4(mix(p0.rgb, p1.rgb, p1.a), max(p0.a, p1.a));
      // version floutée à la résolution du satellite (moyenne des seules tuiles chargées)
      vec3 pb = b1.a > 0.3 ? b1.rgb / b1.a : (b0.a > 0.01 ? b0.rgb / b0.a : p.rgb);
      float l = dot(c, vec3(0.3, 0.59, 0.11)), s = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
      float lp = dot(p.rgb, vec3(0.3, 0.59, 0.11)), lb = dot(pb, vec3(0.3, 0.59, 0.11));
      // nuages : clairs et peu colorés, ou nettement plus clairs que le sol à cet endroit
      float cloud = max(smoothstep(0.30, 0.62, l) * (1.0 - smoothstep(0.12, 0.30, s)), smoothstep(0.10, 0.28, l - lb));
      float day = smoothstep(-0.02, 0.18, dot(P, uSun));
      float w = p.a * day * (1.0 - cloud) * uOF.z;
      c *= mix(1.0, clamp((lp + 0.03) / (lb + 0.03), 0.45, 2.2), w);
      // part de nuage ou de neige dans le pixel : de combien le satellite est plus clair que le sol de la photo (fondu progressif,
      // sans bascule nette qui ferait ressortir les pixels satellite)
      float f = clamp((l - lb - 0.03) / max(0.82 - lb, 0.2), 0.0, 1.0) * (1.0 - 0.6 * smoothstep(0.15, 0.35, s));
      float keep = pow(f, 0.7) * uOF.y;
      float mk = 1.0;
      if (uPhM > 0.0) {         // photo du jour : seulement sur la France, le reste du monde est assombri
        vec2 q = vec2((lon - uClip.x) * uClip.z, (uClip.y - lat) * uClip.w);
        mk = q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0 ? 0.0 : texture(uMk, q).r;
        c *= 1.0 - 0.5 * (1.0 - mk);
      }
      // photos du sol (prises de jour) : seulement là où il fait jour, sauf la photo du jour choisie dans le menu
      float dn = uPhM > 0.0 ? 1.0 : day;
      c = mix(c, p.rgb, p.a * uOF.x * (1.0 - keep) * mk * dn);
    }
  }
  if (uFrOnly > 0.0) {
    vec3 P; float lat, lon;
    vec2 q = where(P, lat, lon) ? vec2((lon - uClip.x) * uClip.z, (uClip.y - lat) * uClip.w) : vec2(-1.0);
    if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) c = vec3(0.0);
  }
  o = vec4(c, 1.0);
}`;

function program(fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]]) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    gl.attachShader(p, sh);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}
const prog = program(FS), post = program(FS_POST);

const quad = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, quad);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
for (const p of [prog, post]) {
  const a = gl.getAttribLocation(p, "p");
  gl.enableVertexAttribArray(a);
  gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
}

const U = {}, UP = {};
gl.useProgram(prog);
for (const n of ["uRes", "uMode", "uN", "uE", "uU", "uD", "uTan", "uLonC", "uMercC", "uK", "uSun", "uBase", "uBaseOk",
  "uGeo", "uScl", "uMix", "uDS", "uDR", "uDM"]) U[n] = gl.getUniformLocation(prog, n);
SATS.forEach((s, i) => {
  gl.uniform1i(gl.getUniformLocation(prog, `t${i}a`), 2 * i);
  gl.uniform1i(gl.getUniformLocation(prog, `t${i}b`), 2 * i + 1);
});
["d0a", "d0b", "d1a", "d1b"].forEach((n, i) => gl.uniform1i(gl.getUniformLocation(prog, n), 10 + i));
gl.uniform1i(U.uBase, 14);
gl.uniform1i(gl.getUniformLocation(prog, "uFlow"), 15);
gl.uniform1f(U.uTan, TAN_HALF);
gl.useProgram(post);
for (const n of ["uTex", "uPx", "uAmt", "uRing", "uOR0", "uOR1", "uOM0", "uOM1", "uOL", "uOF", "uMode", "uN", "uE", "uU", "uSun",
  "uD", "uTan", "uLonC", "uMercC", "uKp", "uRes", "uClip", "uPhM", "uFrOnly"]) UP[n] = gl.getUniformLocation(post, n);
gl.uniform1f(UP.uTan, TAN_HALF);
gl.uniform1i(UP.uTex, 0);
gl.uniform1i(gl.getUniformLocation(post, "uO0"), 1);
gl.uniform1i(gl.getUniformLocation(post, "uO1"), 2);
gl.uniform1i(gl.getUniformLocation(post, "uMk"), 3);

// Paramètres fixes de chaque satellite
const geo = new Float32Array(20), scl = new Float32Array(20), mixv = new Float32Array(20);
SATS.forEach((s, i) => {
  if (s.kind === "wms") {
    geo.set([s.lon * DEG, 0, 0, 1], 4 * i);
    const [x0, y0, x1, y1] = s.bbox;
    scl.set([x0 * DEG, y1 * DEG, 1 / ((x1 - x0) * DEG), 1 / ((y1 - y0) * DEG)], 4 * i);
  } else {
    geo.set([s.lon * DEG, s.H, s.sweepX ? 1 : 0, 0], 4 * i);
    s.ax = s.ay = s.ifov;   // radians par pixel (niveau 0)
    scl.set([1 / (s.ax * s.tile), 1 / (s.ay * s.tile), (s.du || 0) / s.tile, (s.dv || 0) / s.tile], 4 * i);
  }
});
gl.useProgram(prog);
gl.uniform4fv(U.uGeo, geo);
gl.uniform4fv(U.uScl, scl);

function makeTexture(w, h) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(Math.max(w, h))) + 1, gl.RGBA8, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
  if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 4);
  return tex;
}
const blank = gl.createTexture();
gl.bindTexture(gl.TEXTURE_2D, blank);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
let baseTex = null;

// Mouvement des nuages : une grille FG x FG de déplacements par satellite, côte à côte
const flowTex = gl.createTexture();
gl.activeTexture(gl.TEXTURE15);
gl.bindTexture(gl.TEXTURE_2D, flowTex);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, 7 * FG, FG, 0, gl.RG, gl.FLOAT, new Float32Array(14 * FG * FG));
const detFlowShown = [null, null];
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
gl.activeTexture(gl.TEXTURE0);

// Image intermédiaire (rendue à une résolution adaptée à la puissance de l'appareil)
let fbo = null, fboTex = null, fboW = 0, fboH = 0;
function ensureFbo(w, h) {
  if (fbo && w === fboW && h === fboH) return;
  if (fboTex) gl.deleteTexture(fboTex);
  if (!fbo) fbo = gl.createFramebuffer();
  fboTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, fboTex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, fboTex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  fboW = w; fboH = h;
}

/* =====================================================================
   Géométrie (identique au shader)
   ===================================================================== */
const merc = lat => Math.log(Math.tan(Math.PI / 4 + lat / 2));
const imerc = y => 2 * Math.atan(Math.exp(y)) - Math.PI / 2;
const wrapPi = a => ((a + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

function satWeight(s, lat, lon) {
  const c = Math.cos(lat) * Math.cos(lon - s.lon * DEG);
  return Math.pow(clamp((c - C0) / (1 - C0), 0, 1), POW);
}
function satUV(s, lat, lon) {
  let u, v;
  if (s.kind === "wms") {
    const [x0, y0, x1, y1] = s.bbox;
    u = (wrapPi(lon) / DEG - x0) / (x1 - x0); v = (y1 - lat / DEG) / (y1 - y0);
  } else {
    const phic = Math.atan(RPOL * RPOL / (REQ * REQ) * Math.tan(lat));
    const c = Math.cos(phic), rc = RPOL / Math.sqrt(1 - (1 - RPOL * RPOL / (REQ * REQ)) * c * c);
    const dl = lon - s.lon * DEG;
    const sx = s.H - rc * c * Math.cos(dl), sy = -rc * c * Math.sin(dl), sz = rc * Math.sin(phic);
    if (s.H * (s.H - sx) - (sy * sy + (REQ * REQ) / (RPOL * RPOL) * sz * sz) < 0) return null;
    const len = Math.hypot(sx, sy, sz);
    const x = s.sweepX ? Math.asin(-sy / len) : Math.atan(-sy / sx);
    const y = s.sweepX ? Math.atan(sz / sx) : Math.asin(sz / len);
    u = 0.5 + (s.du || 0) / s.tile + x / (s.ax * s.tile);
    v = 0.5 + (s.dv || 0) / s.tile - y / (s.ay * s.tile);
  }
  return u >= 0 && v >= 0 && u <= 1 && v <= 1 ? [u, v] : null;
}

function basis() {
  const cl = Math.cos(view.lat), sl = Math.sin(view.lat), co = Math.cos(view.lon), so = Math.sin(view.lon);
  return { n: [cl * co, cl * so, sl], e: [-so, co, 0], u: [-sl * co, -sl * so, cl] };
}
const kMin = () => Math.max(view.W, view.H) / (2 * Math.PI);
const globeScale = () => (view.H / 2) / (TAN_HALF * view.alt);   // px par radian au centre du globe
const scale = () => view.mode === "globe" ? globeScale() : view.k;
// px par radian au sol (en Mercator, 1 radian de longitude ne fait que cos(lat) radian au sol)
const groundScale = () => view.mode === "globe" ? globeScale() : view.k / Math.cos(view.lat);
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
// Altitude pour que le globe entier tienne à l'écran (aussi en portrait)
function fitAlt() {
  const a = Math.atan(TAN_HALF * Math.min(1, view.W / view.H) * 0.86);
  return 1 / Math.sin(a) - 1;
}

function clampView() {
  if (view.mode === "globe") {
    view.lat = clamp(view.lat, -80 * DEG, 80 * DEG);
    view.alt = clamp(view.alt, (view.H / 2) / (TAN_HALF * MAX_SCALE), Math.max(7, fitAlt() * 1.4));
  } else if (state.frOnly) {
    // mode France : on ne sort pas de la zone France HD et on ne dézoome pas au-delà de la France entière
    const fit = frFit();
    view.k = clamp(view.k, fit.k * 0.9, PH.cur ? 256 * 2 ** (PH.cur.tms + 1) / (2 * Math.PI) : FR_MAX_K);
    const hx = Math.max(0, (FR_BBOX[2] - FR_BBOX[0]) * DEG / 2 - view.W / 2 / view.k);
    const m0 = merc(FR_BBOX[1] * DEG), m1 = merc(FR_BBOX[3] * DEG), hy = Math.max(0, (m1 - m0) / 2 - view.H / 2 / view.k);
    const cx = (FR_BBOX[0] + FR_BBOX[2]) / 2 * DEG, cy = merc(fit.lat);
    view.lon = clamp(view.lon, cx - hx, cx + hx);
    view.lat = imerc(clamp(merc(view.lat), cy - hy, cy + hy));
  } else {
    view.k = clamp(view.k, kMin(), PH.cur && inPhotoBox(view.lat, view.lon) ? 256 * 2 ** (PH.cur.tms + 1) / (2 * Math.PI)
      : inFrance(view.lat, view.lon) ? FR_MAX_K : MAX_SCALE);
    const lim = Math.PI - (view.H / 2) / view.k;
    view.lat = imerc(clamp(merc(view.lat), -lim, lim));
  }
  view.lon = wrapPi(view.lon);
}

// Écran (px CSS) -> [lat, lon], null hors de la Terre
function unproject(x, y, B) {
  if (view.mode === "globe") {
    const D = 1 + view.alt, asp = view.W / view.H;
    const nx = 2 * x / view.W - 1, ny = 1 - 2 * y / view.H;
    const d = [0, 1, 2].map(k => -B.n[k] + nx * TAN_HALF * asp * B.e[k] + ny * TAN_HALF * B.u[k]);
    const l = Math.hypot(...d); d[0] /= l; d[1] /= l; d[2] /= l;
    const C = B.n.map(v => v * D);
    const b = C[0] * d[0] + C[1] * d[1] + C[2] * d[2], disc = b * b - (D * D - 1);
    if (disc < 0) return null;
    const t = -b - Math.sqrt(disc);
    const P = [C[0] + t * d[0], C[1] + t * d[1], C[2] + t * d[2]];
    return [Math.asin(clamp(P[2], -1, 1)), Math.atan2(P[1], P[0])];
  }
  const lat = imerc(merc(view.lat) - (y - view.H / 2) / view.k);
  if (Math.abs(lat) > 85 * DEG) return null;
  return [lat, wrapPi(view.lon + (x - view.W / 2) / view.k)];
}

// [lat, lon] (radians) -> écran (px CSS), null s'il est caché
function project(lat, lon, B) {
  const cl = Math.cos(lat);
  if (view.mode === "globe") {
    const P = [cl * Math.cos(lon), cl * Math.sin(lon), Math.sin(lat)];
    const D = 1 + view.alt, n = B.n;
    if (P[0] * n[0] + P[1] * n[1] + P[2] * n[2] < 1 / D) return null;
    const v = [P[0] - n[0] * D, P[1] - n[1] * D, P[2] - n[2] * D];
    const z = -(v[0] * n[0] + v[1] * n[1] + v[2] * n[2]);
    const sx = (v[0] * B.e[0] + v[1] * B.e[1]) / (z * TAN_HALF * view.W / view.H);
    const sy = (v[0] * B.u[0] + v[1] * B.u[1] + v[2] * B.u[2]) / (z * TAN_HALF);
    return [view.W / 2 * (1 + sx), view.H / 2 * (1 - sy)];
  }
  if (Math.abs(lat) > 85 * DEG) return null;
  return [view.W / 2 + wrapPi(lon - view.lon) * view.k, view.H / 2 - (merc(lat) - merc(view.lat)) * view.k];
}

/* =====================================================================
   Données : liste des images disponibles
   ===================================================================== */
const pad = (n, l) => String(n).padStart(l, "0");
const parseTs = s => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14));
function parseDur(p) {
  const m = /PT(?:(\d+)H)?(?:(\d+)M)?/.exec(p || "") || [];
  return ((+m[1] || 0) * 60 + (+m[2] || 0)) * 60e3 || 600e3;
}

async function fetchTimes(s) {
  const horizon = Date.now() - (state.hours + 1.5) * 3600e3;
  if (s.kind === "slider") {
    const r = await fetch(`/slider/json/${s.key}/full_disk/geocolor/latest_times.json`, { cache: "no-store" });
    if (!r.ok) throw new Error(r.status);
    const nums = [...((await r.json()).timestamps_int || [])];
    // la liste rapide ne remonte qu'à ~100 images : au-delà, listes par jour (UTC)
    const oldest = nums.length ? parseTs(String(nums[nums.length - 1])) : Date.now();
    if (oldest > horizon) {
      const days = [];
      for (let d = new Date(horizon); d.getTime() < oldest + 864e5; d = new Date(d.getTime() + 864e5)) {
        const tag = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1, 2)}${pad(d.getUTCDate(), 2)}`;
        if (!days.includes(tag) && parseTs(tag + "000000") <= oldest) days.push(tag);
      }
      // ces listes ne concernent que des heures déjà passées : téléchargées une fois, puis gardées
      const cache = s.dayCache || (s.dayCache = new Map());
      await Promise.all(days.map(async tag => {
        if (!cache.has(tag)) try {
          const rr = await fetch(`/slider/json/${s.key}/full_disk/geocolor/${tag}_by_hour.json`);
          if (!rr.ok) return;
          cache.set(tag, Object.values((await rr.json()).timestamps_int || {}).flat());
        } catch (e) { return; /* jour indisponible */ }
        nums.push(...cache.get(tag));
      }));
    }
    const list = new Set();
    for (const n of nums) {
      const str = String(n), t = parseTs(str);
      if (t < horizon || t > Date.now() + 600e3) continue;
      s.tsStr.set(t, str); list.add(t);
    }
    return [...list].sort((a, b) => a - b);
  }
  const [ws, name] = s.layer.split(":");
  const r = await fetch(`${EUM}/${ws}/${name}/ows?service=WMS&version=1.3.0&request=GetCapabilities`, { cache: "no-store" });
  const m = /<Dimension[^>]*name="time"[^>]*>([^<]*)</.exec(await r.text());
  if (!m) throw new Error("pas de dimension temps");
  const parts = m[1].trim().split("/");
  const end = Date.parse(parts[1] || parts[0]), step = parseDur(parts[2]);
  const list = [];
  for (let t = end; t >= horizon; t -= step) list.push(t);
  return list.sort((a, b) => a - b);
}

/* --- Prochaine image : chaque satellite publie une image par cycle (10 ou 15 min), avec un délai
   de mise en ligne propre à chacun. Ce délai est appris en observant l'arrivée des nouvelles images. --- */
// délai habituel entre la prise de vue et la mise en ligne (min), mesuré sur les sources utilisées
const DELAY_PRIOR = { goes18: 18.5, goes19: 16.5, mtg: 20, msg9: 35, hima: 33 };
function learnDelay(s, latest) {
  if (!latest) return;
  const now = Date.now(), cyc = s.cadence * 60e3;
  if (s.latest && latest > s.latest) {
    // nouvelle image vue maintenant : elle est arrivée depuis la dernière vérification
    const seen = now - latest - Math.min(POLL_MS, now - (s.lastPoll || now)) / 2;
    // une image très en retard (panne, rattrapage) ne doit pas fausser le délai habituel
    if (!s.delayKnown || seen < s.delay + cyc) s.delay = s.delayKnown ? s.delay * 0.5 + seen * 0.5 : seen;
    s.delayKnown = true;
    try { localStorage.setItem("delay-" + s.id, String(Math.round(s.delay))); } catch (e) { /* navigation privée */ }
  } else if (!s.latest) {
    // première estimation : délai habituel (appris lors d'une visite précédente, sinon typique du satellite),
    // borné par ce qu'on observe : l'image la plus récente est là, la suivante pas encore
    let d = DELAY_PRIOR[s.id] * 60e3;
    try { d = +localStorage.getItem("delay-" + s.id) || d; } catch (e) { /* navigation privée */ }
    const age = now - latest;
    s.delay = clamp(d, age - cyc + 30e3, age);
  }
  s.latest = latest; s.lastPoll = now;
  s.nextAt = latest + cyc + s.delay + 20e3;       // petite marge : mieux vaut arriver un peu en avance qu'en retard
  s.nextShot = latest + cyc;
}
// Satellite de la zone regardée (ou le plus récent) et temps restant avant sa prochaine image
function nextImage() {
  const s = state.active && !state.active.err && state.active.nextAt ? state.active
    : SATS.filter(x => !x.err && x.nextAt).sort((a, b) => a.nextAt - b.nextAt)[0];
  // pas de remise à zéro tant que l'image attendue n'est pas arrivée : le compte à rebours ne repart
  // que lorsqu'une nouvelle image est réellement reçue
  return s ? { s, left: s.nextAt - Date.now(), shot: s.nextShot } : null;
}
let pollTimer = null;
function schedulePoll() {
  clearTimeout(pollTimer);
  const n = nextImage();
  // vérifications plus fréquentes quand l'image est attendue d'un instant à l'autre
  const wait = !n ? POLL_MS : n.left > 70e3 ? Math.min(POLL_MS, n.left - 45e3) : 15e3;
  pollTimer = setTimeout(() => refreshTimes().then(() => schedulePlan(0)).finally(schedulePoll), Math.max(10e3, wait));
}

// Chaque satellite est pris en compte dès que sa liste arrive : une source lente ne bloque pas les autres
async function refreshTimes() {
  await Promise.all(SATS.map(async s => {
    try {
      const list = await Promise.race([fetchTimes(s), new Promise((_, no) => setTimeout(() => no(new Error("délai")), 20e3))]);
      s.times = list.filter(t => !(s.bad && s.bad.has(t)));
      s.err = s.times.length ? null : "aucune image";
      learnDelay(s, list.length ? list[list.length - 1] : 0);
    } catch (e) { if (!s.times.length) s.err = "indisponible"; }
    applyTimes();
  }));
  if (!SATS.some(s => s.times.length)) $("fresh").textContent = "Images satellites indisponibles pour le moment.";
}
function applyTimes() {
  const latest = Math.max(0, ...SATS.map(s => s.times.length ? s.times[s.times.length - 1] : 0));
  if (!latest) return;
  const first = state.end === 0;
  state.end = latest;
  state.start = latest - state.hours * 3600e3;
  // à l'ouverture : la dernière heure défile, puis on reste en direct (les satellites arrivent un par un)
  if (first || state.intro) state.t = Math.max(first ? 0 : state.t, state.end - 3600e3);
  if (state.live) state.t = state.end;            // en direct : on suit chaque nouvelle image
  state.t = clamp(state.t, state.start, state.end);
  reconcile();
  renderSats();
}

/* =====================================================================
   Téléchargement
   ===================================================================== */
let loads = 0;
const baseLevel = () => state.hours <= 1 ? PROFILE.base1h : 0;
const baseSize = s => s.kind === "wms" ? [800 << baseLevel(), 810 << baseLevel()] : [s.tile << baseLevel(), s.tile << baseLevel()];

/* --- Réserve d'images sur l'appareil (Cache Storage) : chaque image satellite téléchargée y est rangée, si bien que
   la vidéo des 24 h, une fois préparée, se relit sans aucun téléchargement (et reste prête après un rechargement).
   Les images de plus de 26 h sont effacées. --- */
const IMG_CACHE = "vdh-images-1", CACHE_MAX = MOBILE ? 3500 : 9000;
let imgCache = null;
const cachedUrls = new Set(), fetchedUrls = new Set(), inflight = new Map();
// Réception pendant cette visite (panneau Stockage) : fichiers, octets, provenance, débit
const NET = { files: 0, bytes: 0, src: {}, hist: [] };
function netCount(b, src) {
  NET.files++; NET.bytes += b.size; NET.src[src] = (NET.src[src] || 0) + 1;
  NET.hist.push([performance.now(), b.size]);
  while (NET.hist.length && performance.now() - NET.hist[0][0] > 20e3) NET.hist.shift();
}
function netSpeed() {        // octets par seconde sur les 20 dernières secondes (0 si rien ne se télécharge)
  const now = performance.now();
  while (NET.hist.length && now - NET.hist[0][0] > 20e3) NET.hist.shift();
  if (NET.hist.length < 2) return 0;
  const span = Math.max(3000, now - NET.hist[0][0]);
  return NET.hist.reduce((a, h) => a + h[1], 0) / (span / 1000);
}
const absUrl = u => new URL(u, location.href).href;
function urlTime(u) {
  let m = /[?&]time=([^&]+)/.exec(u);
  if (m) return Date.parse(decodeURIComponent(m[1]));
  m = /\/(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)\//.exec(u);
  return m ? Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6]) : NaN;
}
const cacheReady = (async () => {
  try {
    if (!self.caches || !isSecureContext) return;
    imgCache = await caches.open(IMG_CACHE);
    for (const k of await imgCache.keys()) cachedUrls.add(k.url);
    pruneCache();
  } catch (e) { imgCache = null; }
})();
let pruneTimer = null;
function pruneCache() {
  clearTimeout(pruneTimer);
  pruneTimer = setTimeout(async () => {
    if (!imgCache) return;
    const old = Date.now() - 26 * 3600e3, keys = await imgCache.keys().catch(() => []);
    let extra = keys.length - CACHE_MAX;
    for (const k of keys) {                        // dans l'ordre d'arrivée : les plus anciennes d'abord
      if (urlTime(k.url) < old || extra-- > 0) { cachedUrls.delete(k.url); imgCache.delete(k).catch(() => {}); }
    }
  }, 4000);
}
// Téléchargements en même temps, par serveur : EUMETSAT n'en accepte que 8 par visiteur (au-delà, il les retarde
// d'une seconde chacun). Les images à afficher tout de suite passent avant la préparation de la vidéo.
const HOST_MAX = { "view.eumetsat.int": 7, eum: 8 }, hostQ = new Map();
function hostSlot(u, prio) {
  const U = new URL(u), h = U.pathname.startsWith("/eum/") ? "eum" : U.host, max = HOST_MAX[h] || 12;
  let q = hostQ.get(h);
  if (!q) hostQ.set(h, q = { n: 0, wait: [] });
  if (q.n < max) { q.n++; return Promise.resolve(() => hostFree(q)); }
  return new Promise(res => { const w = { prio, go: () => res(() => hostFree(q)) }; q.wait.push(w); slotOf.set(u, w); });
}
const slotOf = new Map();
function hostFree(q) {
  q.n--;
  if (!q.wait.length) return;
  let k = 0;
  for (let i = 1; i < q.wait.length; i++) if (q.wait[i].prio < q.wait[k].prio) k = i;
  q.n++; q.wait.splice(k, 1)[0].go();
}
// Contenu d'une image : depuis la réserve si elle y est, sinon téléchargée (une seule fois même si demandée deux fois)
async function fetchBlob(url, prio = 0) {
  const u = absUrl(url);
  await cacheReady;
  if (imgCache && cachedUrls.has(u)) {
    const r = await imgCache.match(u).catch(() => null);
    if (r) { const b = await r.blob(); if (b.type.startsWith("image/")) { fetchedUrls.add(u); return b; } }
    cachedUrls.delete(u);
  }
  if (inflight.has(u)) { const w = slotOf.get(u); if (w) w.prio = Math.min(w.prio, prio); return inflight.get(u); }
  const p = (async () => {
    const free = await hostSlot(u, prio);
    slotOf.delete(u);
    let r, b;
    try {
      r = await fetch(u);
      if (!r.ok) throw new Error(r.status);
      b = await r.blob();
    } finally { free(); }
    if (!b.type.startsWith("image/")) throw new Error("pas une image");
    const src = r.headers.get("x-source");
    netCount(b, src === "kv" ? "kv" : src === "cache" ? "cache" : u.startsWith(location.origin) ? "agences" : "direct");
    // le serveur WMS renvoie l'image la plus récente quand l'heure demandée n'existe pas : on ne la garde pas
    if (imgCache && !/Default value/i.test(r.headers.get("warning") || ""))
      await imgCache.put(u, new Response(b, { headers: { "Content-Type": b.type } }))
        .then(() => { cachedUrls.add(u); if (cachedUrls.size > CACHE_MAX) pruneCache(); }, () => {});
    fetchedUrls.add(u);
    return b;
  })().finally(() => inflight.delete(u));
  inflight.set(u, p);
  return p;
}
async function fetchBitmap(url) { return createImageBitmap(await fetchBlob(url)); }
setInterval(pruneCache, 3600e3);
const sliderDir = (s, t, level, prod = "geocolor") => {
  const ts = s.tsStr.get(t);
  return `/slider/imagery/${ts.slice(0, 4)}/${ts.slice(4, 6)}/${ts.slice(6, 8)}/${s.key}---full_disk/${prod}/${ts}/${pad(level, 2)}`;
};
// Zone infrarouge correspondant à une zone de l'image couleur [x0, x0+cw) x [y0, y0+ch) (pixels du niveau `level`) :
// l'infrarouge n'existe qu'à 2 km (niveau 3 au plus), on prend les tuiles qui la couvrent au niveau disponible
function irPlan(s, t, level, x0, y0, cw, ch) {
  const li = Math.min(level, s.irMax), k = 2 ** (li - level), T = s.tile;
  const rx0 = Math.floor(x0 * k), ry0 = Math.floor(y0 * k), rx1 = Math.ceil((x0 + cw) * k), ry1 = Math.ceil((y0 + ch) * k);
  const dir = sliderDir(s, t, li, s.irProd), tiles = [];
  for (let r = Math.floor(ry0 / T); r <= Math.floor((ry1 - 1) / T); r++) for (let c = Math.floor(rx0 / T); c <= Math.floor((rx1 - 1) / T); c++) {
    const ix0 = Math.max(c * T, rx0), ix1 = Math.min((c + 1) * T, rx1), iy0 = Math.max(r * T, ry0), iy1 = Math.min((r + 1) * T, ry1);
    if (ix1 > ix0 && iy1 > iy0) tiles.push({ url: `${dir}/${pad(r, 3)}_${pad(c, 3)}.png`, sx: ix0 - c * T, sy: iy0 - r * T, w: ix1 - ix0, h: iy1 - iy0, dx: ix0 - rx0, dy: iy0 - ry0 });
  }
  const W = rx1 - rx0, H = ry1 - ry0;
  return { tiles, w: W, h: H, map: [cw * k / W, ch * k / H, (x0 * k - rx0) / W, (y0 * k - ry0) / H] };
}
// Image infrarouge d'une zone (texture), ou null si elle manque
async function irTexture(plan) {
  const pieces = (await Promise.all(plan.tiles.map(p => fetchBlob(p.url).then(b => createImageBitmap(b, p.sx, p.sy, p.w, p.h))
    .then(b => ({ b, p }), () => null)))).filter(Boolean);
  if (!pieces.length) return null;
  const tex = gfTex(plan.w, plan.h, gl.RGBA8);
  for (const { b, p } of pieces) { gl.texSubImage2D(gl.TEXTURE_2D, 0, p.dx, p.dy, gl.RGBA, gl.UNSIGNED_BYTE, b); b.close(); }
  return tex;
}
const wmsUrl = (s, t, bbox, w, h, layer = s.layer, fmt = "jpeg") => `/eum/wms?service=WMS&version=1.3.0&request=GetMap&layers=${layer}&styles=` +
  `&crs=CRS:84&bbox=${bbox.join(",")}&width=${w}&height=${h}&format=image/${fmt}&time=${encodeURIComponent(new Date(t).toISOString())}`;
// Adresses des fichiers qui composent une image de base, une image détail, une image France HD
function baseUrls(s, t, level) {
  if (s.kind === "wms") return [wmsUrl(s, t, s.bbox, 800 << level, 810 << level), wmsUrl(s, t, s.bbox, 800 << level, 810 << level, s.ir, "png")];
  const n = 1 << level, dir = sliderDir(s, t, level), out = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) out.push(`${dir}/${pad(r, 3)}_${pad(c, 3)}.png`);
  return out.concat(irPlan(s, t, level, 0, 0, s.tile << level, s.tile << level).tiles.map(p => p.url));
}
function detailUrls(s, d, t) {
  if (s.kind === "wms") {
    const fine = s.pan && d.panR >= 1.4, [sLo, sHi] = sunRange(d.bbox, t);
    const pxKm = s.panKm / d.panR, sz = km => { const f = fine ? Math.min(1, pxKm / km) : 1; return [Math.max(8, Math.round(d.w * f)), Math.max(8, Math.round(d.h * f))]; };
    // l'infrarouge sert dès qu'une partie de la zone est dans la nuit (c'est la seule image des nuages la nuit)
    return [wmsUrl(s, t, d.bbox, ...sz(1.6)),
      fine && sHi > 0.02 ? wmsUrl(s, t, d.bbox, ...sz(0.45), s.pan) : null,
      sLo < 0.2 ? wmsUrl(s, t, d.bbox, ...(fine ? sz(0.9) : [d.w, d.h]), s.ir, "png") : null];
  }
  const dir = sliderDir(s, t, d.level), out = [];
  for (let r = d.r0; r <= d.r1; r++) for (let c = d.c0; c <= d.c1; c++) out.push(`${dir}/${pad(r, 3)}_${pad(c, 3)}.png`);
  return out.concat(irPlan(s, t, d.level, d.x0, d.y0, d.cw, d.ch).tiles.map(p => p.url));
}
function frUrls(t) {
  const sz = km => { const f = Math.min(1, FR.pxKm / km); return [Math.max(8, Math.round(FR.w * f)), Math.max(8, Math.round(FR.h * f))]; };
  const [sLo, sHi] = sunRange(FR.bbox, t);
  // la nuit, la couleur porte seule les contours des nuages : on la prend plus fine (1 km)
  return [wmsUrl(MTG, t, FR.bbox, ...sz(sHi > 0.02 ? 1.6 : 1.0)),
    sHi > 0.02 ? wmsUrl(MTG, t, FR.bbox, ...sz(0.45), MTG.pan) : null,
    sLo < 0.2 ? wmsUrl(MTG, t, FR.bbox, ...sz(0.9), MTG.ir, "png") : null];
}

// Contrôle qualité : repère les images abîmées à la source (bandes rouges/bleues ou trous noirs
// dans le disque, quand le satellite a perdu des données). Analyse une version réduite de l'image.
const qc = new OffscreenCanvas(128, 128), qctx = qc.getContext("2d", { willReadFrequently: true });
function looksBroken(s, parts) {
  qctx.fillStyle = "#000"; qctx.fillRect(0, 0, 128, 128);
  for (const { b, x, y, w, h } of parts) qctx.drawImage(b, x * 128, y * 128, w * 128, h * 128);
  const d = qctx.getImageData(0, 0, 128, 128).data;
  let inside = 0, bad = 0;
  for (let j = 0; j < 128; j++) for (let i = 0; i < 128; i++) {
    const k = (j * 128 + i) * 4, r = d[k], g = d[k + 1], b = d[k + 2];
    if (s.kind === "slider") {
      const dx = (i + 0.5) / 64 - 1, dy = (j + 0.5) / 64 - 1;
      if (dx * dx + dy * dy > 0.85) continue;
      inside++;
      if (r + g + b < 8) { bad++; continue; }
    } else {
      if (r > 235 && g > 235 && b > 235) continue;
      inside++;
    }
    if ((r > 110 && g < 45 && b < 45) || (b > 110 && r < 35 && g < 35)) bad++;
  }
  return inside > 0 && bad / inside > 0.004;
}

/* --- Mouvement des nuages entre deux images (« flux optique ») ---
   Pour chaque paire d'images successives, on mesure de combien chaque zone s'est déplacée
   (comparaison de blocs, précision inférieure au pixel). Le rendu déplace alors les deux images
   vers l'instant affiché au lieu de simplement les fondre : les nuages glissent comme dans une vidéo. */
const LUM_MAX = 1024;
const lumCanvas = new OffscreenCanvas(16, 16), lumCtx = lumCanvas.getContext("2d", { willReadFrequently: true });
function luminance(parts, fw, fh) {
  const k = Math.min(1, LUM_MAX / Math.max(fw, fh));
  const w = Math.round(fw * k), h = Math.round(fh * k);
  lumCanvas.width = w; lumCanvas.height = h;
  lumCtx.imageSmoothingQuality = "high";
  lumCtx.fillStyle = "#000"; lumCtx.fillRect(0, 0, w, h);
  for (const { b, x, y, w: pw, h: ph } of parts) lumCtx.drawImage(b, x * w, y * h, pw * w + 0.5, ph * h + 0.5);
  const d = lumCtx.getImageData(0, 0, w, h).data, out = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) out[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
  return { w, h, data: out };
}

const FLOW_WORKER = `
// Coût de chaque décalage (ox±R, oy±R) d'un bloc de A centré en (cx, cy) dans B, minimum avec précision sous-pixel
function match(a, b, w, h, cx, cy, hb, st, ox, oy, R) {
  const x0 = Math.max(cx - hb, R - ox, 0), x1 = Math.min(cx + hb, w - 1 - R - ox, w - 1);
  const y0 = Math.max(cy - hb, R - oy, 0), y1 = Math.min(cy + hb, h - 1 - R - oy, h - 1);
  if (x1 - x0 < 4 || y1 - y0 < 4) return null;
  let sa = 0, saa = 0, cnt = 0;
  for (let y = y0; y <= y1; y += st) for (let x = x0; x <= x1; x += st) { const v = a[y * w + x]; sa += v; saa += v * v; cnt++; }
  const ma = sa / cnt, D = 2 * R + 1, cost = new Float64Array(D * D);
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
    let sb = 0, sbb = 0, sab = 0;
    for (let y = y0; y <= y1; y += st) {
      const ra = y * w, rb = (y + oy + dy) * w + ox + dx;
      for (let x = x0; x <= x1; x += st) { const p = a[ra + x], q = b[rb + x]; sb += q; sbb += q * q; sab += p * q; }
    }
    const mb = sb / cnt;   // différence après retrait de la luminosité moyenne (le soleil évolue)
    cost[(dy + R) * D + dx + R] = (saa - cnt * ma * ma) + (sbb - cnt * mb * mb) - 2 * (sab - cnt * ma * mb);
  }
  let bi = 0;
  for (let i = 1; i < D * D; i++) if (cost[i] < cost[bi]) bi = i;
  const bx = bi % D, by = (bi / D) | 0, c0 = cost[bi];
  const edge = bx === 0 || by === 0 || bx === D - 1 || by === D - 1;
  const sub = (l, r) => { const den = l - 2 * c0 + r; return den > 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (l - r) / den)) : 0; };
  return { edge, dx: ox + bx - R + (bx > 0 && bx < D - 1 ? sub(cost[bi - 1], cost[bi + 1]) : 0),
                 dy: oy + by - R + (by > 0 && by < D - 1 ? sub(cost[bi - D], cost[bi + D]) : 0) };
}
function half(a, w, h) {
  const w2 = w >> 1, h2 = h >> 1, o = new Uint8Array(w2 * h2);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    const k = 2 * y * w + 2 * x;
    o[y * w2 + x] = (a[k] + a[k + 1] + a[k + w] + a[k + w + 1] + 2) >> 2;
  }
  return o;
}
onmessage = ({ data: m }) => {
  const { w, h, a, b, G, R } = m;
  const n = G * G, fx = new Float32Array(n), fy = new Float32Array(n), ok = new Uint8Array(n);
  const hb = Math.max(6, Math.round(w / G * 0.75)), st = w >= 600 ? 2 : 1;
  const coarse = R > 6, w2 = w >> 1, h2 = h >> 1;
  const a2 = coarse ? half(a, w, h) : null, b2 = coarse ? half(b, w, h) : null;
  for (let gy = 0; gy < G; gy++) for (let gx = 0; gx < G; gx++) {
    const cx = Math.round((gx + 0.5) * w / G), cy = Math.round((gy + 0.5) * h / G);
    // zone sans relief (mer calme, espace) : rien à mesurer
    let sa = 0, saa = 0, cnt = 0, dark = 0;
    for (let y = Math.max(0, cy - hb); y <= Math.min(h - 1, cy + hb); y += 2)
      for (let x = Math.max(0, cx - hb); x <= Math.min(w - 1, cx + hb); x += 2) {
        const v = a[y * w + x]; sa += v; saa += v * v; cnt++; if (v < 4) dark++;
      }
    const ma = sa / cnt;
    if (saa / cnt - ma * ma < 12 || dark > cnt * 0.3) continue;
    let r;
    if (coarse) {          // d'abord à mi-résolution sur une grande portée, puis affinage
      const c = match(a2, b2, w2, h2, cx >> 1, cy >> 1, hb >> 1, 1, 0, 0, Math.ceil(R / 2));
      if (!c || c.edge) continue;
      r = match(a, b, w, h, cx, cy, hb, st, Math.round(c.dx * 2), Math.round(c.dy * 2), 2);
      if (!r) continue;
    } else {
      r = match(a, b, w, h, cx, cy, hb, st, 0, 0, R);
      if (!r || r.edge) continue;
    }
    const k = gy * G + gx;
    fx[k] = r.dx; fy[k] = r.dy; ok[k] = 1;
  }
  // Nettoyage : médiane 3x3 (supprime les erreurs isolées), comblement des trous, lissage
  const med = (arr) => {
    const out = new Float32Array(n), tmp = [];
    for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
      tmp.length = 0;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const xx = x + i, yy = y + j;
        if (xx >= 0 && yy >= 0 && xx < G && yy < G && ok[yy * G + xx]) tmp.push(arr[yy * G + xx]);
      }
      if (tmp.length) { tmp.sort((p, q) => p - q); out[y * G + x] = tmp[tmp.length >> 1]; }
    }
    return out;
  };
  let mx = med(fx), my = med(fy);
  const known = Uint8Array.from(ok);
  for (let it = 0; it < 2 * G; it++) {
    let missing = 0;
    const nk = Uint8Array.from(known);
    for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
      const k = y * G + x; if (known[k]) continue;
      let sx = 0, sy = 0, c = 0;
      for (const [i, j] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + i, yy = y + j;
        if (xx >= 0 && yy >= 0 && xx < G && yy < G && known[yy * G + xx]) { sx += mx[yy * G + xx]; sy += my[yy * G + xx]; c++; }
      }
      if (c) { mx[k] = sx / c; my[k] = sy / c; nk[k] = 1; } else missing++;
    }
    known.set(nk);
    if (!missing) break;
  }
  for (let pass = 0; pass < 2; pass++) {
    const ox = new Float32Array(n), oy = new Float32Array(n);
    for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
      let sx = 0, sy = 0, sw = 0;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const xx = x + i, yy = y + j;
        if (xx < 0 || yy < 0 || xx >= G || yy >= G) continue;
        const wt = (i ? 1 : 2) * (j ? 1 : 2);
        sx += wt * mx[yy * G + xx]; sy += wt * my[yy * G + xx]; sw += wt;
      }
      ox[y * G + x] = sx / sw; oy[y * G + x] = sy / sw;
    }
    mx = ox; my = oy;
  }
  const out = new Float32Array(2 * n);
  for (let k = 0; k < n; k++) { out[2 * k] = mx[k] / w; out[2 * k + 1] = my[k] / h; }   // en fraction de l'image
  postMessage({ id: m.id, flow: out }, [out.buffer]);
};`;
let flowWorker = null, flowBusy = null;
const flowJobs = [];
try {
  flowWorker = new Worker(URL.createObjectURL(new Blob([FLOW_WORKER], { type: "text/javascript" })));
  flowWorker.onmessage = ({ data }) => {
    const j = flowBusy;
    flowBusy = null;
    if (j.map.get(j.key) === "pending") {
      const f = data.flow;
      for (let k = 0; k < f.length; k += 2) { f[k] *= j.sx; f[k + 1] *= j.sy; }   // en fraction de l'image entière
      j.map.set(j.key, f); dirty = true;
    }
    nextFlow();
  };
  flowWorker.onerror = () => { flowWorker = null; };
} catch (e) { flowWorker = null; }

function nextFlow() {
  if (!flowWorker || flowBusy) return;
  const late = j => (j.tb < state.t ? 864e5 : 0) + Math.abs(j.t - state.t);
  flowJobs.sort((x, y) => x.p - y.p || late(x) - late(y));
  while (flowJobs.length) {
    const j = flowJobs.shift();
    if (j.map.get(j.key) !== "pending") continue;
    const A = j.A, B = j.B;
    if (!A || !B || A.w !== B.w || A.h !== B.h) { j.map.delete(j.key); continue; }
    // portée de recherche : un nuage peut parcourir ~40 km en 10 minutes (courant-jet)
    const kmPerPx = j.km / A.w, gap = (j.tb - j.t) / 600e3;
    const R = Math.round(clamp(Math.ceil(40 * Math.min(3, Math.max(1, gap)) / kmPerPx) + 1, 3, 24));
    flowBusy = j;
    flowWorker.postMessage({ w: A.w, h: A.h, a: A.data, b: B.data, G: FG, R });
    return;
  }
}

// Largeur (km, au plus près) couverte par l'image entière d'un satellite
const imageKm = s => s.kind === "wms" ? (s.bbox[2] - s.bbox[0]) * 111 : s.tile * s.ax * (s.H - REQ);

// Prépare le mouvement de chaque paire d'images successives déjà chargées
function queueFlowsIn(map, recs, p, km, sx, sy) {
  return;      // aucune image intermédiaire inventée : le mouvement des nuages n'est plus calculé
  if (!flowWorker) return;
  const list = recs.filter(r => r.tex && r.lum).sort((x, y) => x.t - y.t);
  const keep = new Set();
  for (let i = 0; i + 1 < list.length; i++) {
    const a = list[i], b = list[i + 1], key = a.t + "|" + b.t;
    keep.add(key);
    if (map.has(key)) continue;
    map.set(key, "pending");
    flowJobs.push({ map, key, A: a.lum, B: b.lum, t: a.t, tb: b.t, p, km, sx, sy });
  }
  // les mouvements déjà calculés restent (quelques ko chacun) : la boucle suivante n'a pas à les refaire
  for (const [k, v] of map) if (!keep.has(k) && (v === "pending" || +k.split("|")[0] < state.start - 3600e3)) map.delete(k);
  nextFlow();
}
const queueFlows = s => queueFlowsIn(s.flows, [...s.imgs.values()], 1, imageKm(s), 1, 1);
const queueDetailFlows = (s, d) => queueFlowsIn(d.flows, [...d.imgs.values()], 0,
  imageKm(s) * (d.rect[2] - d.rect[0]), d.rect[2] - d.rect[0], d.rect[3] - d.rect[1]);

// Envoi des images à la carte graphique : une à la fois par image affichée, pour ne jamais saccader
const uploadWaiters = [];
let lastRaf = 0;
const uploadSlot = () => new Promise(r => uploadWaiters.push(r));
function releaseUpload() { const r = uploadWaiters.shift(); if (r) r(); }
setInterval(() => { if (performance.now() - lastRaf > 80) releaseUpload(); }, 40);   // onglet en arrière-plan

// Luminance (pour mesurer le mouvement des nuages), calculée hors du fil d'affichage
const LUM_WORKER = `
onmessage = ({ data: m }) => {
  const { id, parts, w, h } = m;
  const c = new OffscreenCanvas(w, h), x = c.getContext("2d", { willReadFrequently: true });
  x.fillStyle = "#000"; x.fillRect(0, 0, w, h);
  for (const p of parts) { x.drawImage(p.b, p.x, p.y, p.w, p.h); p.b.close(); }
  const d = x.getImageData(0, 0, w, h).data, out = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) out[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
  postMessage({ id, w, h, data: out }, [out.buffer]);
};`;
let lumWorker = null, lumId = 0;
const lumWait = new Map();
try {
  lumWorker = new Worker(URL.createObjectURL(new Blob([LUM_WORKER], { type: "text/javascript" })));
  lumWorker.onmessage = ({ data }) => { const r = lumWait.get(data.id); lumWait.delete(data.id); if (r) r(data); };
} catch (e) { lumWorker = null; }
/* --- Affinage « 500 m » (Meteosat-12) : l'image couleur n'a qu'environ 2 km de résolution, mais le même
   satellite fournit au même instant une image noir et blanc à 500 m. On garde les couleurs de la première
   et on y reporte les détails fins de la seconde (rapport entre l'image fine et sa version floutée à 2 km).
   La nuit, l'image à 500 m est noire : on garde simplement la couleur, adoucie. --- */
const PAN_WORKER = `
function box(a, w, h, r, tmp) {           // flou rapide (moyenne glissante), horizontal puis vertical
  const n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const o = y * w; let s = 0;
    for (let x = -r; x <= r; x++) s += a[o + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[o + x] = s / n;
      s += a[o + Math.min(w - 1, x + r + 1)] - a[o + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      a[y * w + x] = s / n;
      s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
}
onmessage = ({ data: m }) => {
  const { id, geo, pan, ir, R } = m, w = m.W || geo.width, h = m.H || geo.height, n = w * h;
  const c = new OffscreenCanvas(w, h), x = c.getContext("2d", { willReadFrequently: true });
  x.imageSmoothingEnabled = true; x.imageSmoothingQuality = "high";      // agrandissement doux (pas de carrés)
  const read = b => { x.clearRect(0, 0, w, h); x.drawImage(b, 0, 0, w, h); b.close(); return x.getImageData(0, 0, w, h).data; };
  const G = (x.drawImage(geo, 0, 0, w, h), x.getImageData(0, 0, w, h)); geo.close();
  const P = pan && read(pan), I = ir && read(ir);
  const g = G.data, tmp = new Float32Array(n), r = Math.max(1, Math.round(R / 2));
  const ch = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let i = 0, j = 0; i < n; i++, j += 4) { ch[0][i] = g[j]; ch[1][i] = g[j + 1]; ch[2][i] = g[j + 2]; }
  const raw = P ? ch.map(a => Float32Array.from(a, v => v / 255)) : null;
  // la couleur (pixels de ~2 km, bruitée la nuit) est lissée à son échelle ; le détail vient des images fines
  for (const a of ch) { box(a, w, h, r, tmp); box(a, w, h, r, tmp); }
  let p, mp, gd, q, qb;
  if (P) {
    // jour : filtre guidé. Dans chaque fenêtre de ~2 pixels couleur, la couleur est exprimée comme a·(image à 500 m) + b :
    // les contours (nuages, neige, côtes, vallées) suivent alors l'image fine au lieu des carrés de 2 km.
    p = new Float32Array(n); for (let i = 0; i < n; i++) p[i] = P[4 * i] / 255;
    const rg = Math.max(1, Math.round(R)), eps = 0.0004;
    mp = Float32Array.from(p); box(mp, w, h, rg, tmp);
    const vp = Float32Array.from(p, v => v * v); box(vp, w, h, rg, tmp);
    for (let i = 0; i < n; i++) vp[i] = Math.max(0, vp[i] - mp[i] * mp[i]) + eps;
    gd = raw.map(I => {
      const mI = Float32Array.from(I), cI = new Float32Array(n);
      box(mI, w, h, rg, tmp);
      for (let i = 0; i < n; i++) cI[i] = I[i] * p[i];
      box(cI, w, h, rg, tmp);
      // pente au moins égale au détail proportionnel (neige, nuages saturés : la couleur ne varie plus)
      for (let i = 0; i < n; i++) { const a = Math.min(4, Math.max(0.75 * mI[i] / (mp[i] + 0.03), (cI[i] - mI[i] * mp[i]) / vp[i])); cI[i] = a; mI[i] -= a * mp[i]; }
      box(cI, w, h, rg, tmp); box(mI, w, h, rg, tmp);
      for (let i = 0; i < n; i++) cI[i] = (cI[i] * p[i] + mI[i]) * 255;
      return cI;
    });
  }
  if (I) { q = new Float32Array(n); for (let i = 0; i < n; i++) q[i] = I[4 * i] / 255; qb = Float32Array.from(q); box(qb, w, h, r, tmp); box(qb, w, h, r, tmp); }
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    let add = 0, kd = 0;
    if (P) kd = Math.min(1, Math.max(0, (mp[i] - 0.025) / 0.07));          // vraiment de jour (pas au crépuscule)
    if (I) add = (q[i] - qb[i]) * 3.2 * 255 * (1 - kd);   // nuit : détail de l'infrarouge à 1 km (nuages froids = clairs)
    for (let k = 0; k < 3; k++) g[j + k] = (kd > 0 ? ch[k][i] + (gd[k][i] - ch[k][i]) * kd : ch[k][i]) + add * (k === 2 ? 1.05 : 1);
  }
  x.putImageData(G, 0, 0);
  const out = c.transferToImageBitmap();
  postMessage({ id, out }, [out]);
};`;
let panWorker = null, panId = 0;
const panWait = new Map();
try {
  panWorker = new Worker(URL.createObjectURL(new Blob([PAN_WORKER], { type: "text/javascript" })));
  panWorker.onmessage = ({ data }) => { const r = panWait.get(data.id); panWait.delete(data.id); if (r) r(data.out); };
  panWorker.onerror = () => { for (const r of panWait.values()) r(null); panWait.clear(); };   // en cas d'erreur : on n'attend pas indéfiniment
} catch (e) { panWorker = null; }
function panSharpen(geo, pan, ir, R, W = geo.width, H = geo.height) {
  if (!panWorker) { if (pan) pan.close(); if (ir) ir.close(); return Promise.resolve(geo); }
  return new Promise(res => {
    const id = ++panId;
    panWait.set(id, res);
    panWorker.postMessage({ id, geo, pan, ir, R, W, H }, [geo, pan, ir].filter(Boolean));
  });
}
// Hauteur du soleil (sinus) aux coins d'une zone : de jour, de nuit, ou entre les deux
function sunRange(bbox, t) {
  const S = sunVector(t);
  let lo = 1, hi = -1;
  for (const lon of [bbox[0], bbox[2]]) for (const lat of [bbox[1], bbox[3]]) {
    const v = Math.cos(lat * DEG) * Math.cos(lon * DEG) * S[0] + Math.cos(lat * DEG) * Math.sin(lon * DEG) * S[1] + Math.sin(lat * DEG) * S[2];
    lo = Math.min(lo, v); hi = Math.max(hi, v);
  }
  return [lo, hi];
}

// parts : morceaux d'image avec leur place en fraction de l'image entière (fw x fh pixels)
function luminanceAsync(parts, fw, fh) {
  return Promise.resolve(null);       // ne servait qu'à mesurer le mouvement des nuages
  const k = Math.min(1, LUM_MAX / Math.max(fw, fh)), w = Math.round(fw * k), h = Math.round(fh * k);
  if (!lumWorker) return Promise.resolve(luminance(parts, fw, fh));
  const geo = parts.map(p => {
    const x = Math.round(p.x * w), y = Math.round(p.y * h);
    return { x, y, w: Math.max(1, Math.round((p.x + p.w) * w) - x), h: Math.max(1, Math.round((p.y + p.h) * h) - y) };
  });
  // les copies réduites sont lancées tout de suite (avant que les images d'origine soient libérées)
  const bmps = parts.map((p, i) => createImageBitmap(p.b, { resizeWidth: geo[i].w, resizeHeight: geo[i].h, resizeQuality: "medium" }));
  return Promise.all(bmps).then(list => new Promise(res => {
    const id = ++lumId;
    lumWait.set(id, res);
    lumWorker.postMessage({ id, w, h, parts: list.map((b, i) => ({ b, ...geo[i] })) }, list);
  })).catch(() => null);
}

// Image de base : disque entier
async function loadBase(s, img, level) {
  img.loading = true; loads++;
  try {
    let tex, lumP;
    if (s.kind === "wms") {
      const [w, h] = [800 << level, 810 << level];
      // image couleur absente chez EUMETSAT (cela arrive la nuit sur l'Europe) : on montre l'infrarouge seul,
      // pris au même instant, plutôt que de sauter ce moment
      let bmp = await fetchBitmap(baseUrls(s, img.t, level)[0]).catch(e => e), irOnly = false;
      const irB = await fetchBitmap(baseUrls(s, img.t, level)[1]).catch(() => null);
      if (bmp instanceof Error) {
        if (!irB) throw bmp;
        bmp = await createImageBitmap(blackCanvas()); irOnly = true;
      } else if (!img.checked && looksBroken(s, [{ b: bmp, x: 0, y: 0, w: 1, h: 1 }])) { bmp.close(); irB?.close(); throw new Error("abîmée"); }
      await uploadSlot();
      tex = makeTexture(w, h);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
      bmp.close();
      const irT = irB && gfTex(0, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, irB, false);
      if (irB) irB.close();
      tex = nightMix(tex, w, h, irT, [1, 1, 0, 0], s, [0, 0, 1, 1], img.t, irOnly);
    } else {
      const n = 1 << level, dir = sliderDir(s, img.t, level), jobs = [];
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++)
        jobs.push(fetchBitmap(`${dir}/${pad(r, 3)}_${pad(c, 3)}.png`).then(b => ({ b, r, c })));
      const tiles = await Promise.all(jobs);
      const parts = tiles.map(({ b, r, c }) => ({ b, x: c / n, y: r / n, w: 1 / n, h: 1 / n }));
      if (!img.checked && looksBroken(s, parts)) { tiles.forEach(t => t.b.close()); throw new Error("abîmée"); }
      const plan = irPlan(s, img.t, level, 0, 0, s.tile * n, s.tile * n);
      await Promise.all(plan.tiles.map(p => fetchBlob(p.url).catch(() => null)));     // infrarouge en réserve
      await uploadSlot();
      tex = makeTexture(s.tile * n, s.tile * n);
      for (const { b, r, c } of tiles) gl.texSubImage2D(gl.TEXTURE_2D, 0, c * s.tile, r * s.tile, gl.RGBA, gl.UNSIGNED_BYTE, b);
      tiles.forEach(t => t.b.close());
      tex = nightMix(tex, s.tile * n, s.tile * n, await irTexture(plan), plan.map, s, [0, 0, 1, 1], img.t);
    }
    img.checked = true;
    if (s.imgs.get(img.t) === img) {
      if (img.tex) gl.deleteTexture(img.tex);
      img.tex = tex; img.level = level; dirty = true;
      queueFlows(s);
    } else gl.deleteTexture(tex);
  } catch (e) {
    img.fails = (img.fails || 0) + (e.message === "abîmée" ? 9 : 1);
    if (img.fails >= 2 && !img.tex) {          // image absente ou abîmée : on l'oublie
      (s.bad = s.bad || new Set()).add(img.t);
      s.times = s.times.filter(t => t !== img.t);
      s.imgs.delete(img.t);
    }
  } finally { img.loading = false; loads--; reconcile(); }
}

// Image détail : seulement la zone visible. Chaque tuile est découpée (et réduite si besoin) hors du fil
// d'affichage, puis envoyée directement à sa place dans la texture.
async function loadDetail(s, d, t) {
  const rec = { t, tex: null, loading: true };
  d.imgs.set(t, rec); loads++;
  let irKeep = null;
  try {
    let tex, lumP, pieces;
    if (s.kind === "wms") {
      // image couleur (~2 km) + images prises au même instant : visible à 500 m (jour), infrarouge à 1 km (nuit)
      // chaque image est demandée à sa vraie finesse (le serveur agrandit en gros carrés) puis agrandie en douceur ici
      const [uGeo, uPan, uIr] = detailUrls(s, d, t);
      const fine = s.pan && d.panR >= 1.4;
      const [geo, pan, ir] = await Promise.all([fetchBitmap(uGeo),
        uPan ? fetchBitmap(uPan).catch(() => null) : null, uIr ? fetchBitmap(uIr).catch(() => null) : null]);
      irKeep = ir && fine ? await createImageBitmap(ir) : ir;      // l'affinage consomme sa copie
      let bmp = pan || (ir && fine) ? await panSharpen(geo, pan, fine ? ir : null, d.panR, d.w, d.h) : geo;
      if (bmp && (bmp.width !== d.w || bmp.height !== d.h)) {
        const big = await createImageBitmap(bmp, { resizeWidth: d.w, resizeHeight: d.h, resizeQuality: "high" }); bmp.close(); bmp = big;
      }
      if (!bmp) throw new Error("affinage impossible");
      pieces = [{ b: bmp, dx: 0, dy: 0 }];
      lumP = luminanceAsync([{ b: bmp, x: 0, y: 0, w: 1, h: 1 }], d.w, d.h);
    } else {
      const dir = sliderDir(s, t, d.level), jobs = [];
      const X = v => Math.round((v - d.x0) * d.f), Y = v => Math.round((v - d.y0) * d.f);
      const x1 = d.x0 + d.cw, y1 = d.y0 + d.ch;
      for (let r = d.r0; r <= d.r1; r++) for (let c = d.c0; c <= d.c1; c++) {
        // partie de la tuile qui tombe dans la zone
        const ix0 = Math.max(c * s.tile, d.x0), ix1 = Math.min((c + 1) * s.tile, x1);
        const iy0 = Math.max(r * s.tile, d.y0), iy1 = Math.min((r + 1) * s.tile, y1);
        if (ix1 <= ix0 || iy1 <= iy0) continue;
        const dx = X(ix0), dy = Y(iy0), dw = X(ix1) - dx, dh = Y(iy1) - dy;
        if (dw < 1 || dh < 1) continue;
        jobs.push(fetchBlob(`${dir}/${pad(r, 3)}_${pad(c, 3)}.png`).catch(() => null).then(blob => blob &&
          createImageBitmap(blob, ix0 - c * s.tile, iy0 - r * s.tile, ix1 - ix0, iy1 - iy0,
            dw === ix1 - ix0 && dh === iy1 - iy0 ? {} : { resizeWidth: dw, resizeHeight: dh, resizeQuality: "high" })
        ).then(b => b && { b, dx, dy }, () => null));
      }
      pieces = (await Promise.all(jobs)).filter(Boolean);
      if (d.dead) { pieces.forEach(p => p.b.close()); return; }
      lumP = luminanceAsync(pieces.map(p => ({ b: p.b, x: p.dx / d.w, y: p.dy / d.h, w: p.b.width / d.w, h: p.b.height / d.h })), d.w, d.h);
    }
    const plan = s.kind === "wms" ? null : irPlan(s, t, d.level, d.x0, d.y0, d.cw, d.ch);
    if (plan) await Promise.all(plan.tiles.map(p => fetchBlob(p.url).catch(() => null)));     // infrarouge en réserve
    await uploadSlot();
    if (d.dead) { pieces.forEach(p => p.b.close()); return; }
    tex = makeTexture(d.w, d.h);
    for (const p of pieces) gl.texSubImage2D(gl.TEXTURE_2D, 0, p.dx, p.dy, gl.RGBA, gl.UNSIGNED_BYTE, p.b);
    pieces.forEach(p => p.b.close());
    const irT = plan ? await irTexture(plan) : irKeep && gfTex(0, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, irKeep, false);
    tex = nightMix(tex, d.w, d.h, irT, plan ? plan.map : [1, 1, 0, 0], s, d.rect, t);
    rec.lum = await lumP;
    if (d.dead || d.imgs.get(t) !== rec) { gl.deleteTexture(tex); return; }
    rec.tex = tex; dirty = true;
    queueDetailFlows(s, d);
    if (d === s.detNext && detailComplete(s, d)) { freeDetail(s.det); s.det = d; s.detNext = null; }
  } catch (e) {
    rec.failed = (rec.failed || 0) + 1;
  } finally { if (irKeep) irKeep.close(); rec.loading = false; loads--; reconcile(); }
}

function freeDetail(d) {
  if (!d) return;
  d.dead = true;
  for (const r of d.imgs.values()) if (r.tex) gl.deleteTexture(r.tex);
  d.imgs.clear();
}
function detailComplete(s, d) {
  for (const t of s.imgs.keys()) { const r = d.imgs.get(t); if (!r || !r.tex) return false; }
  return true;
}

// Images à garder pour un satellite : toute la boucle (1 h, 3 h), ou seulement une fenêtre autour
// de l'instant lu en mode 24 h (quelques images derrière, davantage devant, selon la vitesse)
function wantedTimes(s) {
  const T = s.times;
  if (state.frOnly && s !== MTG) return new Set();           // mode France : les autres satellites ne servent pas
  if (!streaming()) {
    const lo = state.start - 2 * s.cadence * 60e3;
    return new Set(T.filter(t => t >= lo && t <= state.end));
  }
  let i = T.findIndex(t => t > state.t);
  if (i < 0) i = T.length;
  if (s.vis === false) return new Set(T.slice(Math.max(0, i - 1), i + 1));   // satellite hors de l'écran
  const n = PROFILE.window, behind = 2;
  const out = new Set(T.slice(Math.max(0, i - behind), i + n - behind));
  // en fin de boucle, on prépare le début (la lecture va reprendre 24 h plus tôt)
  if (!state.live && i + n - behind > T.length) for (const t of T.slice(0, Math.min(4, i + n - behind - T.length))) out.add(t);
  return out;
}
// Ordre de téléchargement : d'abord ce qui sera affiché bientôt
function urgency(t) {
  if (!streaming()) return Math.abs(t - state.t) + (t < state.t ? 300e3 : 0);
  if (t >= state.t) return t - state.t;
  return t < state.t - 3600e3 ? 864e5 - (state.t - t) : 3 * (state.t - t);   // début de boucle : en dernier
}

// Met en accord les textures avec ce qu'il faut afficher, et lance les téléchargements utiles
function reconcile() {
  const todo = [];
  const level = baseLevel();
  for (const s of SATS) {
    const want = wantedTimes(s);
    for (const [t, img] of s.imgs) if (!want.has(t)) { if (img.tex) gl.deleteTexture(img.tex); s.imgs.delete(t); }
    for (const t of want) {
      let img = s.imgs.get(t);
      if (!img) { img = { t, tex: null, level: -1 }; s.imgs.set(t, img); }
      if (!img.loading && img.level !== level && (img.fails || 0) < 3)
        todo.push({ p: img.tex ? 3 : 0, d: urgency(t), run: () => loadBase(s, img, level) });
    }
    for (const d of [s.det, s.detNext]) {
      if (!d) continue;
      for (const t of d.imgs.keys()) if (!want.has(t)) { const r = d.imgs.get(t); if (r.tex) gl.deleteTexture(r.tex); d.imgs.delete(t); }
      for (const t of want) {
        const r = d.imgs.get(t);
        if ((!r || (!r.tex && !r.loading && (r.failed || 0) < 2)) && s.imgs.get(t)?.tex)
          // la zone regardée maintenant (detNext) passe avant l'ancienne
          todo.push({ p: d === s.detNext || !s.detNext ? 1 : 4, d: urgency(t), run: () => loadDetail(s, d, t) });
      }
    }
  }
  todo.sort((a, b) => a.p - b.p || a.d - b.d);
  while (loads < PROFILE.maxLoads && todo.length) todo.shift().run();
  frPump(); frTextures(); prepPump();
  updateLoaded();
}

function updateLoaded() {
  let total = 0, ok = 0, dt = 0, dok = 0;
  const per = [];
  for (const s of SATS) {
    for (const img of s.imgs.values()) { total++; if (img.tex) ok++; }
    const d = s.detNext || s.det;
    if (d && state.detSats.includes(s)) {
      let a = 0, b = 0;
      for (const t of s.imgs.keys()) { b++; if (d.imgs.get(t)?.tex) a++; }
      dt += b; dok += a; per.push({ name: s.name, ok: a, n: b });
    }
  }
  HDI.sat = { ok: dok, n: dt, per, inMem: total };
  const lb = $("loaded");
  lb.style.background = "";
  if (PREP.on && PREP.byT.size && state.end > state.start) {      // vidéo préparée : partie des 24 h déjà téléchargée
    const span = state.end - state.start, pos = t => clamp(100 * (t - state.start) / span, 0, 100).toFixed(2) + "%";
    const times = [...PREP.byT.keys()].sort((a, b) => a - b), stops = [];
    let runFrom = null;
    times.forEach((t, i) => {
      const ok = PREP.byT.get(t).every(prepDone), end = i + 1 < times.length ? times[i + 1] : state.end;
      if (ok && runFrom === null) runFrom = t;
      if ((!ok || i === times.length - 1) && runFrom !== null) {
        const stop = ok ? end : t;
        stops.push(`transparent ${pos(runFrom)}`, `rgba(255,255,255,.3) ${pos(runFrom)}`, `rgba(255,255,255,.3) ${pos(stop)}`, `transparent ${pos(stop)}`);
        runFrom = null;
      }
    });
    lb.style.left = "0"; lb.style.width = "100%";
    lb.style.background = stops.length ? `linear-gradient(to right, ${stops.join(", ")})` : "transparent";
  } else if (streaming() && state.end > state.start) {      // partie déjà chargée devant la lecture
    const s = state.active && !state.active.err ? state.active : SATS.find(x => x.imgs.size);
    let reach = state.t;
    if (s) for (const t of s.times) {
      if (t <= state.t) continue;
      if (!s.imgs.get(t)?.tex) break;
      reach = t;
    }
    const span = state.end - state.start;
    lb.style.left = (100 * (state.t - state.start) / span) + "%";
    lb.style.width = (100 * Math.max(0, reach - state.t) / span) + "%";
  } else { lb.style.left = "0"; lb.style.width = total ? (100 * ok / total) + "%" : "0"; }
  const el = $("loading");
  if (ok && el) { el.style.opacity = 0; setTimeout(() => el.remove(), 700); }
  hdSat = dt && dok < dt ? Math.round(100 * dok / dt) : -1;
  // France : avancement du téléchargement des 24 h en très haute définition (affiché tant qu'il n'est pas fini)
  if (MTG.times.length) {
    const n = MTG.times.filter(t => frRawOk(t) || frRawDead(t)).length;
    hdFr = n < MTG.times.length ? Math.round(100 * n / MTG.times.length) : -1;
    HDI.fr = { ok: MTG.times.filter(frRawOk).length, dead: MTG.times.filter(frRawDead).length, n: MTG.times.length, on: FR.on };
  } else hdFr = -1;
  updateHd();
}
// Jour (1) ou nuit (0) au centre de l'écran, à l'instant affiché
function centerDay() {
  const S = sunVector(state.t || Date.now()), cl = Math.cos(view.lat);
  return smooth(-0.02, 0.18, cl * Math.cos(view.lon) * S[0] + cl * Math.sin(view.lon) * S[1] + Math.sin(view.lat) * S[2]);
}
// Indicateur de chargement : netteté des images satellites, France HD, ou photos aériennes en vue rapprochée
let hdSat = -1, hdFr = -1;
const HDI = { sat: null, fr: null, photo: null };     // détail des deux indicateurs, expliqué dans le panneau Stockage
function updateHd() {
  const hd = $("hd"), o = orthoSlots[orthoSlots.length - 1], photo = o && orthoFade() * (o.ph ? 1 : centerDay()) > 0.5;
  const pct = photo ? (o.done < o.tiles.length ? Math.round(100 * o.done / o.tiles.length) : -1) : hdSat;
  const label = photo ? (o.ph ? "Photo" : o.src === "ign" ? "Photo aérienne" : "Sol HD") : "Netteté";
  HDI.photo = photo ? { label, ok: o.done, n: o.tiles.length } : null;
  if (pct >= 0) { hd.textContent = `${label} ${pct} %`; hd.classList.add("show"); }
  else { hd.classList.remove("show"); hd.textContent = ""; }
  const hf = $("hdFr");
  if (hdFr >= 0) { hf.textContent = `France HD 24 h ${hdFr} %`; hf.classList.add("show"); }
  else { hf.classList.remove("show"); hf.textContent = ""; }
  const note = $("photoNote"), clouds = groundScale() < CLOUD_OUT * 0.8;
  note.textContent = (o && o.src === "s2" ? "Sol : image Sentinel-2 sans nuages" : "Photo aérienne IGN") + " (fixe, pas en direct)" +
    (clouds ? " · nuages en direct par-dessus" : "");
  note.classList.toggle("show", !!o && !PH.cur && orthoFade() * centerDay() > 0.3);
  const at = $("attrib");
  PH.attrib ??= at.textContent;
  const txt = PH.cur ? (PH.cur.stack ? "Sentinel-2 : HLS S30, NASA / USGS, données Copernicus Sentinel-2 (ESA)"
    : "Images : NASA EOSDIS GIBS / Worldview (" + PH.cur.name.split(" · ")[0] + ")") : PH.attrib;
  if (at.textContent !== txt) at.textContent = txt;
  at.classList.toggle("show", !!PH.cur || !!o && o.src === "s2" && centerDay() > 0.3);
}

// Images A/B qui encadrent l'instant t (parmi celles déjà chargées)
// Pas de fondu ni de mouvement calculé : on montre toujours la dernière vraie image prise (coupe nette, comme un timelapse)
function pairOf(map, t) {
  let a = null, b = null;
  for (const [tt, r] of map) {
    if (!r.tex) continue;
    if (tt <= t && (!a || tt > a.t)) a = { t: tt, tex: r.tex };
    if (tt > t && (!b || tt < b.t)) b = { t: tt, tex: r.tex };
  }
  const n = a || b;
  return n ? { a: n, b: n, f: 0 } : null;
}
const gapOf = s => s.cadence * 60e3 * 2.6;

/* =====================================================================
   Détail : quelle zone de quelle image charger, à quel niveau
   ===================================================================== */
// Budget mémoire : nombre de pixels max d'une image détail (toutes les images de l'animation sont gardées)
function detailBudget(slots) {
  const frames = streaming() ? PROFILE.window : Math.max(4, Math.round(state.hours * 6) + 1);
  return PROFILE.detailTexels / (frames * slots);
}
const MAX_DIM = Math.min(MAX_TEX, 4096);

function planDetail() {
  const B = basis(), GX = 28, GY = 18;
  const pts = [];      // grille de points à l'écran
  for (let j = 0; j < GY; j++) for (let i = 0; i < GX; i++) {
    const ll = unproject((i + 0.5) / GX * view.W, (j + 0.5) / GY * view.H, B);
    if (!ll) { pts.push(null); continue; }
    const w = SATS.map(s => s.err || !s.imgs.size ? 0 : satWeight(s, ll[0], ll[1]));
    const sum = w.reduce((a, b) => a + b, 0) + WB;
    pts.push({ share: w.map(x => x / sum), uv: SATS.map(s => satUV(s, ll[0], ll[1])) });
  }
  const stepPx = [view.W / GX * view.dpr, view.H / GY * view.dpr];
  const plans = [];
  for (const s of SATS) {
    let score = 0, u0 = 1, v0 = 1, u1 = 0, v1 = 0;
    const need = [];
    for (let j = 0; j < GY; j++) for (let i = 0; i < GX; i++) {
      const p = pts[j * GX + i];
      if (!p || p.share[s.idx] < 0.04 || !p.uv[s.idx]) continue;
      const [u, v] = p.uv[s.idx];
      score += p.share[s.idx];
      u0 = Math.min(u0, u); v0 = Math.min(v0, v); u1 = Math.max(u1, u); v1 = Math.max(v1, v);
      for (const [di, dj, px] of [[1, 0, stepPx[0]], [0, 1, stepPx[1]]]) {
        const q = i + di < GX && j + dj < GY ? pts[(j + dj) * GX + i + di] : null;
        if (!q || q.share[s.idx] < 0.04 || !q.uv[s.idx]) continue;
        const sep = Math.hypot(q.uv[s.idx][0] - u, q.uv[s.idx][1] - v);
        if (sep > 0) need.push(1.25 * px / sep);   // pixels d'image nécessaires (sur l'image entière), avec une marge de netteté
      }
    }
    if (!need.length) continue;
    need.sort((a, b) => a - b);
    const N = need[Math.floor(need.length * 0.8)];   // on vise la netteté sur la majeure partie de l'écran
    const mu = (u1 - u0) * 0.07 + 0.002, mv = (v1 - v0) * 0.07 + 0.002;
    plans.push({ s, score, N, rect: [clamp(u0 - mu, 0, 1), clamp(v0 - mv, 0, 1), clamp(u1 + mu, 0, 1), clamp(v1 + mv, 0, 1)] });
  }
  for (const s of SATS) s.vis = state.frOnly ? s === MTG : plans.some(p => p.s === s);
  const total = plans.reduce((a, p) => a + p.score, 0);
  plans.sort((a, b) => b.score - a.score);
  let chosen = plans.filter(p => p.score > total * 0.04).slice(0, 2);
  // France à l'écran (et assez grande pour que la haute définition se voie) : le 2e emplacement lui est réservé
  const pm = plans.find(p => p.s === MTG), R = FR.rect;
  let inFr = 0;
  if (pm) for (const p of pts) {
    if (!p || p.share[MTG.idx] < 0.04 || !p.uv[MTG.idx]) continue;
    const [u, v] = p.uv[MTG.idx];
    if (u > R[0] && u < R[2] && v > R[1] && v < R[3]) inFr++;
  }
  FR.on = state.frOnly || !!pm && inFr >= 2 && pm.N > (800 << baseLevel()) * 1.25;
  if (state.frOnly) chosen = [];                             // mode France : la France HD seule, aucune autre image détail
  else if (FR.on) {
    // l'image détail ordinaire de Meteosat-12 est inutile si la zone regardée est entièrement en France
    const inside = pm.rect[0] >= R[0] && pm.rect[1] >= R[1] && pm.rect[2] <= R[2] && pm.rect[3] <= R[3];
    chosen = chosen.filter(p => !(p.s === MTG && inside)).slice(0, 1);
  }
  state.detSats = chosen.map(p => p.s);
  state.detSlots = chosen.map(p => ({ s: p.s }));
  if (FR.on) state.detSlots.push({ s: MTG, fr: true });

  for (const s of SATS) {
    const p = chosen.find(x => x.s === s);
    const d = p && buildDetail(s, p, detailBudget(chosen.length));
    if (!d) { freeDetail(s.det); freeDetail(s.detNext); s.det = s.detNext = null; continue; }
    const cur = s.detNext || s.det;
    if (cur && cur.key === d.key) continue;
    if (cur && covers(cur, d)) continue;           // la zone déjà chargée suffit
    if (s.detNext) freeDetail(s.detNext);
    s.detNext = d;
  }
  reconcile();
  dirty = true;
}
// Une image détail existante couvre-t-elle la nouvelle zone avec assez de pixels ?
function covers(cur, d) {
  const [a, b, c, e] = cur.rect, [x0, y0, x1, y1] = d.needRect;
  return a <= x0 && b <= y0 && c >= x1 && e >= y1 && cur.density >= d.density * 0.75 && cur.density <= d.density * 2.2;
}

function buildDetail(s, p, budget) {
  const [u0, v0, u1, v1] = p.rect;
  if (s.kind === "wms") {
    let N = Math.min(p.N, s.maxPx);
    if (N <= (800 << baseLevel()) * 1.25) return null;
    N = Math.pow(2, Math.ceil(Math.log2(N) * 2) / 2);              // paliers pour éviter de tout recharger
    const q = 1 / 128;
    const r = [Math.floor(u0 / q) * q, Math.floor(v0 / q) * q, Math.min(1, Math.ceil(u1 / q) * q), Math.min(1, Math.ceil(v1 / q) * q)];
    let w = Math.round((r[2] - r[0]) * N), h = Math.round((r[3] - r[1]) * N * 1.0125);
    const f = Math.min(1, Math.sqrt(budget / (w * h)), MAX_DIM / w, MAX_DIM / h);
    w = Math.max(64, Math.round(w * f)); h = Math.max(64, Math.round(h * f));
    const [x0, y0, x1, y1] = s.bbox;
    const bbox = [x0 + r[0] * (x1 - x0), y1 - r[3] * (y1 - y0), x0 + r[2] * (x1 - x0), y1 - r[1] * (y1 - y0)].map(v => +v.toFixed(4));
    // taille d'un pixel (km) : l'affinage à 500 m n'a d'intérêt que si l'image est plus fine que la couleur (~2 km)
    const pxKm = Math.sqrt((bbox[2] - bbox[0]) * 111.32 * Math.cos((bbox[1] + bbox[3]) / 2 * DEG) / w * (bbox[3] - bbox[1]) * 111.32 / h);
    return { key: `${s.id}|${N}|${r.join(",")}`, rect: r, needRect: p.rect, density: w / (r[2] - r[0]), bbox, w, h,
      panR: s.panKm ? s.panKm / pxKm : 0, imgs: new Map(), flows: new Map() };
  }
  // Niveau de zoom des tuiles, puis découpe exacte de la zone ; si la mémoire manque, on réduit un peu l'image
  const L = clamp(Math.ceil(Math.log2(p.N / s.tile)), 0, s.maxLevel);
  const full = s.tile << L, q = 64;
  const x0 = Math.floor(u0 * full / q) * q, x1 = Math.min(full, Math.ceil(u1 * full / q) * q);
  const y0 = Math.floor(v0 * full / q) * q, y1 = Math.min(full, Math.ceil(v1 * full / q) * q);
  const cw = x1 - x0, ch = y1 - y0;
  const f = Math.min(1, Math.sqrt(budget / (cw * ch)), MAX_DIM / cw, MAX_DIM / ch);
  if (full * f <= (s.tile << baseLevel()) * 1.2) return null;       // pas plus net que l'image de base
  return { key: `${s.id}|${L}|${x0},${y0},${x1},${y1}`, level: L, x0, y0, f, cw, ch,
    c0: Math.floor(x0 / s.tile), c1: Math.floor((x1 - 1) / s.tile), r0: Math.floor(y0 / s.tile), r1: Math.floor((y1 - 1) / s.tile),
    w: Math.max(1, Math.round(cw * f)), h: Math.max(1, Math.round(ch * f)),
    rect: [x0 / full, y0 / full, x1 / full, y1 / full], needRect: p.rect, density: full * f, imgs: new Map(), flows: new Map() };
}

let planTimer = null;
function schedulePlan(delay = 350) { clearTimeout(planTimer); planTimer = setTimeout(planDetail, delay); }

/* =====================================================================
   France métropolitaine en très haute définition, en permanence.
   Dès l'arrivée sur le site, les 24 h d'images de Meteosat-12 sur la France sont téléchargées à la finesse
   maximale du satellite (~2600 x 2430 px, un pixel ≈ 460 m), la dernière image d'abord. On garde les fichiers
   compressés en mémoire ; seules les images autour de l'instant affiché sont décompressées, affinées
   (sur la carte graphique) et envoyées à l'écran. La France n'attend donc jamais le chargement.
   ===================================================================== */
const MTG = SATS.find(s => s.id === "mtg");
const FR_BBOX = [-5.6, 41.2, 10.0, 51.3];
const FR_W = Math.min(2600, MAX_TEX);
const FR_H = Math.min(MAX_TEX, Math.round(FR_W * (FR_BBOX[3] - FR_BBOX[1]) /
  ((FR_BBOX[2] - FR_BBOX[0]) * Math.cos((FR_BBOX[1] + FR_BBOX[3]) / 2 * DEG))));
const FR_TEX = MOBILE ? 4 : 6;      // images France décompressées en même temps (mémoire graphique)
const FR_CONC = 4;                  // téléchargements France en parallèle
const FR = (() => {
  const [x0, y0, x1, y1] = MTG.bbox, [a, b, c, d] = FR_BBOX;
  const rect = [(a - x0) / (x1 - x0), (y1 - d) / (y1 - y0), (c - x0) / (x1 - x0), (y1 - b) / (y1 - y0)];
  const pxKm = Math.sqrt((c - a) * 111.32 * Math.cos((b + d) / 2 * DEG) / FR_W * (d - b) * 111.32 / FR_H);
  return { fr: true, key: "FR", rect, needRect: rect, bbox: FR_BBOX, w: FR_W, h: FR_H, pxKm, panR: MTG.panKm / pxKm,
    density: FR_W / (rect[2] - rect[0]), imgs: new Map(), flows: new Map(), raw: new Map(), loading: 0, busy: 0, on: false };
})();

// Téléchargement des fichiers bruts (couleur ~2 km, visible 500 m le jour, infrarouge 1 km la nuit)
function frPump() {
  if (!MTG.times.length) return;
  const keep = new Set(MTG.times);
  for (const t of FR.raw.keys()) if (!keep.has(t) && FR.raw.get(t).state !== "loading") FR.raw.delete(t);
  const now = Date.now();
  const todo = MTG.times.filter(t => {
    const r = FR.raw.get(t);
    return !r || (r.state === "fail" && r.tries < 3 && now > r.retryAt);
  });
  // en direct : la plus récente d'abord, puis en remontant ; en lecture : l'heure qui arrive, puis le reste
  const soon = t => !state.live && t >= state.t - 600e3 && t - state.t < 3600e3 ? 1 : 0;
  todo.sort((a, b) => soon(b) - soon(a) || (soon(a) ? a - b : b - a));
  while (FR.loading < FR_CONC && todo.length) frFetch(todo.shift());
  if (todo.length && !frPump.timer) frPump.timer = setTimeout(() => { frPump.timer = null; frPump(); }, 21e3);
}
async function frFetch(t) {
  const rec = FR.raw.get(t) || { t, tries: 0 };
  rec.state = "loading"; FR.raw.set(t, rec); FR.loading++;
  try {
    const [uGeo, uPan, uIr] = frUrls(t);
    const [geo, pan, ir] = await Promise.all([fetchBlob(uGeo).catch(e => e),
      uPan ? fetchBlob(uPan).catch(() => null) : null, uIr ? fetchBlob(uIr).catch(() => null) : null]);
    // Image couleur absente chez EUMETSAT (il arrive qu'elle ne soit pas publiée la nuit) : la nuit, seul
    // l'infrarouge montre les nuages de toute façon. On garde la HD avec l'infrarouge seul.
    if (geo instanceof Error) {
      if (!ir) throw geo;
      Object.assign(rec, { geo: null, pan, ir, state: "ok" });
    } else Object.assign(rec, { geo, pan, ir, state: "ok" });
  } catch (e) {
    rec.state = "fail"; rec.tries++; rec.retryAt = Date.now() + 20e3;
  } finally {
    FR.loading--;
    frPump(); frTextures(); updateLoaded();
  }
}
const frRawOk = t => FR.raw.get(t)?.state === "ok";
const frRawDead = t => { const r = FR.raw.get(t); return !!r && r.state === "fail" && r.tries >= 3; };

// Images à décompresser : la paire affichée et les suivantes
function frWanted() {
  const T = MTG.times, out = new Set();
  if (!FR.on || !T.length) return out;
  let i = T.findIndex(t => t > state.t);
  if (i < 0) i = T.length;
  for (const t of T.slice(Math.max(0, i - 1), Math.max(0, i - 1) + FR_TEX)) out.add(t);
  return out;
}
function frTextures() {
  const want = frWanted();
  for (const [t, r] of FR.imgs) if (!want.has(t)) { if (r.tex) gl.deleteTexture(r.tex); FR.imgs.delete(t); }
  if (!want.size) { frFreeScratch(); return; }
  // deux images préparées à la fois : la décompression de l'une se fait pendant le calcul de l'autre
  const next = [...want].filter(t => frRawOk(t) && !FR.imgs.has(t)).sort((a, b) => urgency(a) - urgency(b));
  while (FR.busy < 2 && next.length) frProcess(next.shift());
}
const blackCanvas = () => { const c = new OffscreenCanvas(64, 60), x = c.getContext("2d"); x.fillStyle = "#000"; x.fillRect(0, 0, 64, 60); return c; };
async function frProcess(t) {
  const raw = FR.raw.get(t), rec = { t, tex: null, loading: true };
  FR.imgs.set(t, rec); FR.busy++;
  let bm = [];
  try {
    bm = await Promise.all([raw.geo ? createImageBitmap(raw.geo) : createImageBitmap(blackCanvas()),
      raw.pan && createImageBitmap(raw.pan), raw.ir && createImageBitmap(raw.ir)]);
    const lumP = luminanceAsync([{ b: bm[0], x: 0, y: 0, w: 1, h: 1 }], FR.w, FR.h);
    await uploadSlot();
    if (FR.imgs.get(t) !== rec) return;
    let tex = await frSharpen(bm[0], bm[1], bm[2]);
    const irT = bm[2] && gfTex(0, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bm[2], false);
    tex = nightMix(tex, FR.w, FR.h, irT, [1, 1, 0, 0], MTG, FR.rect, t, !raw.geo);
    rec.lum = await lumP;
    if (FR.imgs.get(t) !== rec) { gl.deleteTexture(tex); return; }
    rec.tex = tex; dirty = true;
    queueDetailFlows(MTG, FR);
  } catch (e) {
    rec.failed = (rec.failed || 0) + 1;
  } finally {
    bm.forEach(b => b && b.close());
    rec.loading = false; FR.busy--;
    frTextures(); updateLoaded();
  }
}

/* --- Affinage sur la carte graphique (filtre guidé, comme le calcul hors écran mais en quelques millisecondes) :
   statistiques locales à demi-résolution, puis couleur = a·(image à 500 m) + b à pleine résolution. --- */
const FR_FLOAT = !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
const GF_HEAD = `#version 300 es
precision highp float;
in vec2 vUv;
`;
const GF_STATS = GF_HEAD + `uniform sampler2D uP, uG;
layout(location = 0) out vec4 o0; layout(location = 1) out vec4 o1;
void main(){
  float p = texture(uP, vUv).r; vec3 I = texture(uG, vUv).rgb;
  o0 = vec4(p, p * p, I.r * p, I.g * p); o1 = vec4(I, I.b * p);
}`;
const GF_BOX = GF_HEAD + `uniform sampler2D uA, uB; uniform vec2 uStep;
layout(location = 0) out vec4 o0; layout(location = 1) out vec4 o1;
void main(){
  vec4 a = vec4(0.0), b = vec4(0.0);
  for (int i = -2; i <= 2; i++) { vec2 q = vUv + float(i) * uStep; a += texture(uA, q); b += texture(uB, q); }
  o0 = a / 5.0; o1 = b / 5.0;
}`;
const GF_COEF = GF_HEAD + `uniform sampler2D uA, uB;
layout(location = 0) out vec4 o0; layout(location = 1) out vec4 o1;
void main(){
  vec4 A = texture(uA, vUv), B = texture(uB, vUv);
  float mp = A.x, vp = max(A.y - mp * mp, 0.0) + 0.0004;
  vec3 mI = B.rgb, mIp = vec3(A.z, A.w, B.w);
  // pente au moins égale au détail proportionnel (neige, nuages saturés : la couleur ne varie plus)
  vec3 a = min(vec3(4.0), max(0.75 * mI / (mp + 0.03), (mIp - mI * mp) / vp));
  o0 = vec4(a, mp); o1 = vec4(mI - a * mp, 0.0);
}`;
const GF_FINAL = GF_HEAD + `uniform sampler2D uP, uG, uI, uA, uB; uniform float uHasP, uHasI, uLod;
out vec4 o;
// Couleur (1 à 2 km par pixel, un peu granuleuse la nuit), agrandie en bicubique (sans halo : bornée par les
// 4 pixels voisins). Dans les zones sans contour on garde une version adoucie (le grain disparaît),
// les bords des nuages restent nets.
vec4 cw(float x){
  float x2 = x * x, x3 = x2 * x;
  return vec4(-0.5 * x3 + x2 - 0.5 * x, 1.5 * x3 - 2.5 * x2 + 1.0, -1.5 * x3 + 2.0 * x2 + 0.5 * x, 0.5 * x3 - 0.5 * x2);
}
vec3 colour(){
  vec2 ts = vec2(textureSize(uG, 0)), pp = vUv * ts - 0.5, f = fract(pp), i0 = floor(pp);
  vec4 wx = cw(f.x), wy = cw(f.y);
  vec3 s = vec3(0.0), lo = vec3(1.0), hi = vec3(0.0);
  for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) {
    vec3 v = textureLod(uG, (i0 + vec2(float(x) - 0.5, float(y) - 0.5)) / ts, 0.0).rgb;
    s += v * wx[x] * wy[y];
    if ((x == 1 || x == 2) && (y == 1 || y == 2)) { lo = min(lo, v); hi = max(hi, v); }
  }
  vec3 sharp = clamp(s, lo, hi), blur = textureLod(uG, vUv, 1.2).rgb;
  float dl = abs(dot(sharp - blur, vec3(0.3, 0.59, 0.11)));
  return mix(blur, sharp, smoothstep(0.02, 0.08, dl));
}
void main(){
  vec3 col = colour(), c = col;
  float kd = 0.0;
  if (uHasP > 0.5) {          // jour : contours et relief à 500 m
    vec4 A = texture(uA, vUv);
    vec3 g = A.rgb * texture(uP, vUv).r + texture(uB, vUv).rgb;
    kd = clamp((A.w - 0.025) / 0.07, 0.0, 1.0);
    c = mix(col, g, kd);
  }
  if (uHasI > 0.5) {          // nuit : détail de l'infrarouge à 1 km (nuages froids = clairs)
    float q = texture(uI, vUv).r;
    float add = ((q - textureLod(uI, vUv, uLod).r) * 3.0 + (q - textureLod(uI, vUv, uLod + 1.5).r) * 1.6) * (1.0 - kd);
    c += vec3(add, add, add * 1.05);
  }
  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;
let GF = null;
function gfProgram(src, names) {
  const p = gl.createProgram();
  for (const [type, s] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, src]]) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, s); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    gl.attachShader(p, sh);
  }
  gl.bindAttribLocation(p, 0, "p");
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  gl.useProgram(p);
  names.forEach((n, i) => { u[n] = gl.getUniformLocation(p, n); if (n[1] === n[1].toUpperCase() && n.length === 2) gl.uniform1i(u[n], i); });
  return { p, u };
}
function gfTex(w, h, internal, fmt, type, src, mips) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  if (src) {
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, fmt, type, src);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    if (mips) gl.generateMipmap(gl.TEXTURE_2D);
  } else gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}
function frFreeScratch() {
  if (!GF || !GF.s) return;
  GF.s.forEach(t => gl.deleteTexture(t)); GF.s = null;
}
function gfPass(prog, target, w, h, inputs) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, GF.fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target[0], 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, target[1] || null, 0);
  gl.drawBuffers(target[1] ? [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1] : [gl.COLOR_ATTACHMENT0]);
  gl.viewport(0, 0, w, h);
  gl.useProgram(prog.p);
  inputs.forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t || blank); });
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}
/* --- Jour et nuit, sans trucage. Le jour : l'image couleur du satellite. La nuit, les satellites météo ne voient
   pas la lumière (ni celle des villes) : seule leur image infrarouge (la chaleur) montre les nuages, en gris, sur un
   sol noir. Les images « GeoColor » toutes faites posent la nuit un fond fixe de lumières des villes (une moyenne
   annuelle, qui ne s'éteint jamais) : on n'en garde que la partie de jour. La limite suit le vrai soleil, pixel par
   pixel, à l'heure de la prise de vue. --- */
const NIGHT_FS = GF_HEAD + `uniform sampler2D uDay, uIr;
uniform vec2 uSize; uniform vec4 uRect, uGeo, uScl, uIrMap; uniform vec3 uSun, uIrK;
out vec4 o;
const float REQ = 6378.137, RPOL = 6356.7523, R2 = (REQ * REQ) / (RPOL * RPOL);
bool lonlat(vec2 U, out float lat, out float lon){
  if (uGeo.w > 0.5) { lon = uScl.x + U.x / uScl.z; lat = uScl.y - U.y / uScl.w; return true; }
  float x = (U.x - 0.5 - uScl.z) / uScl.x, y = (0.5 + uScl.w - U.y) / uScl.y;
  vec3 d = uGeo.z > 0.5 ? vec3(cos(x) * cos(y), -sin(x), cos(x) * sin(y)) : vec3(cos(y) * cos(x), -cos(y) * sin(x), sin(y));
  float H = uGeo.y, a = d.x * d.x + d.y * d.y + R2 * d.z * d.z, b = -2.0 * H * d.x, c = H * H - REQ * REQ, disc = b * b - 4.0 * a * c;
  if (disc < 0.0) return false;
  float L = (-b - sqrt(disc)) / (2.0 * a), X = H - L * d.x, Y = -L * d.y, Z = L * d.z;
  lon = uGeo.x + atan(Y, X); lat = atan(R2 * Z / sqrt(X * X + Y * Y));
  return true;
}
void main(){
  vec2 q = gl_FragCoord.xy / uSize;
  vec3 day = textureLod(uDay, q, 0.0).rgb;
  float lat, lon;
  if (!lonlat(mix(uRect.xy, uRect.zw, q), lat, lon)) { o = vec4(day, 1.0); return; }
  vec3 P = vec3(cos(lat) * cos(lon), cos(lat) * sin(lon), sin(lat));
  // image en carte (Meteosat-12) : hors de ce que voit le satellite, le serveur met du gris : c'est l'espace, donc noir
  if (uGeo.w > 0.5 && dot(P, vec3(cos(uGeo.x), sin(uGeo.x), 0.0)) < 0.152) { o = vec4(0.0, 0.0, 0.0, 1.0); return; }
  float sd = dot(P, uSun);
  // l'image couleur n'a plus de données quand le soleil est à moins de ~3° au-dessus de l'horizon (EUMETSAT la laisse
  // en blanc, le CIRA y pose ses lumières de villes) : en dessous de 3,4°, infrarouge seul ; au-dessus de 7°, couleur seule
  // uIrK.x = 2 : image couleur absente chez EUMETSAT, image infrarouge seule partout
  float dw = uIrK.x > 1.5 ? 0.0 : smoothstep(0.06, 0.12, sd);
  vec3 night = vec3(0.0);
  if (uIrK.x > 0.5 && dw < 1.0) {
    vec3 ir = textureLod(uIr, q * uIrMap.xy + uIrMap.zw, 0.0).rgb;
    // les sommets les plus froids sont colorés dans l'infrarouge du CIRA : ce sont les plus clairs
    float v = max(ir.r, max(ir.g, ir.b)) - min(ir.r, min(ir.g, ir.b)) > 0.12 ? 1.0 : dot(ir, vec3(0.3333));
    float n = clamp((v - uIrK.y) / (uIrK.z - uIrK.y), 0.0, 1.0);
    night = vec3(n * n * (3.0 - 2.0 * n) * 0.6);
  }
  o = vec4(mix(night, day, dw), 1.0);
}`;
let NM = null;
// dayTex (W x H, couvrant la zone `rect` de l'image entière du satellite s) -> nouvelle texture jour / nuit
function nightMix(dayTex, W, H, irTex, irMap, s, rect, t, irOnly = false) {
  if (!NM) {
    NM = gfProgram(NIGHT_FS, ["uDay", "uIr", "uSize", "uRect", "uGeo", "uScl", "uIrMap", "uSun", "uIrK"]);
    NM.fb = gl.createFramebuffer();
    gl.useProgram(NM.p); gl.uniform1i(NM.u.uDay, 0); gl.uniform1i(NM.u.uIr, 1);
  }
  const out = makeTexture(W, H);
  gl.useProgram(NM.p);
  const i = 4 * s.idx;
  gl.uniform2f(NM.u.uSize, W, H);
  gl.uniform4fv(NM.u.uRect, rect);
  gl.uniform4fv(NM.u.uGeo, geo.subarray(i, i + 4));
  gl.uniform4fv(NM.u.uScl, scl.subarray(i, i + 4));
  gl.uniform4fv(NM.u.uIrMap, irMap);
  gl.uniform3fv(NM.u.uSun, sunVector(t));
  gl.uniform3f(NM.u.uIrK, irTex ? (irOnly ? 2 : 1) : 0, s.irLvl[0], s.irLvl[1]);
  gl.bindFramebuffer(gl.FRAMEBUFFER, NM.fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
  gl.viewport(0, 0, W, H);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, irTex || blank);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, dayTex);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.drawBuffers([gl.BACK]);
  gl.bindTexture(gl.TEXTURE_2D, out); gl.generateMipmap(gl.TEXTURE_2D);
  gl.deleteTexture(dayTex); if (irTex) gl.deleteTexture(irTex);
  dirty = true;
  return out;
}
async function frSharpen(g, p, q) {
  const W = FR.w, H = FR.h;
  gl.activeTexture(gl.TEXTURE0);         // ne jamais toucher aux autres unités (mouvement des nuages en 15)
  if (!FR_FLOAT) {                       // carte graphique trop ancienne : calcul hors écran (plus lent)
    const bmp = p || q ? await panSharpen(await createImageBitmap(g), p && await createImageBitmap(p), q && await createImageBitmap(q), FR.panR, W, H) : null;
    const src = bmp || await createImageBitmap(g, { resizeWidth: W, resizeHeight: H, resizeQuality: "high" });
    const tex = makeTexture(W, H);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.generateMipmap(gl.TEXTURE_2D); src.close();
    return tex;
  }
  if (!GF) GF = { fb: gl.createFramebuffer(),
    stats: gfProgram(GF_STATS, ["uP", "uG"]), box: gfProgram(GF_BOX, ["uA", "uB", "uStep"]),
    coef: gfProgram(GF_COEF, ["uA", "uB"]), fin: gfProgram(GF_FINAL, ["uP", "uG", "uI", "uA", "uB", "uHasP", "uHasI", "uLod"]) };
  const hw = Math.ceil(W / 2), hh = Math.ceil(H / 2);
  if (!GF.s) GF.s = [0, 1, 2, 3].map(() => gfTex(hw, hh, gl.RGBA16F));
  const [A, B, A2, B2] = GF.s;
  const tg = gfTex(0, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, g, true);
  const tp = p ? gfTex(0, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, p, false) : null;
  const ti = q ? gfTex(0, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, q, true) : null;
  if (tp) {
    gfPass(GF.stats, [A, B], hw, hh, [tp, tg]);
    gl.useProgram(GF.box.p);
    gl.uniform2f(GF.box.u.uStep, 1 / hw, 0); gfPass(GF.box, [A2, B2], hw, hh, [A, B]);
    gl.uniform2f(GF.box.u.uStep, 0, 1 / hh); gfPass(GF.box, [A, B], hw, hh, [A2, B2]);
    gfPass(GF.coef, [A2, B2], hw, hh, [A, B]);
    gl.useProgram(GF.box.p);
    gl.uniform2f(GF.box.u.uStep, 1 / hw, 0); gfPass(GF.box, [A, B], hw, hh, [A2, B2]);
    gl.uniform2f(GF.box.u.uStep, 0, 1 / hh); gfPass(GF.box, [A2, B2], hw, hh, [A, B]);
  }
  gl.activeTexture(gl.TEXTURE0);
  const out = makeTexture(W, H);
  gl.useProgram(GF.fin.p);
  gl.uniform1f(GF.fin.u.uHasP, tp ? 1 : 0); gl.uniform1f(GF.fin.u.uHasI, ti ? 1 : 0);
  gl.uniform1f(GF.fin.u.uLod, Math.max(0, Math.log2(FR.panR / 2 * (q ? q.width : W) / W) + 0.5));
  gfPass(GF.fin, [out], W, H, [tp, tg, ti, A2, B2]);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, null, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.drawBuffers([gl.BACK]);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, out); gl.generateMipmap(gl.TEXTURE_2D);
  [tg, tp, ti].forEach(t => t && gl.deleteTexture(t));
  return out;
}

/* =====================================================================
   Sol en haute définition : photos aériennes IGN (France) ou mosaïque Sentinel-2 sans nuages (monde),
   en tuiles 256 px Mercator. Deux zones au plus : la nouvelle se charge par-dessus l'ancienne.
   ===================================================================== */
const S2_URL = (z, x, y) => `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2023_3857/default/g/${z}/${y}/${x}.jpg`;
const S2_ZMAX = 14;

/* ---------------------------------------------------------------------
   Photos satellite du jour (France seulement) : MODIS, VIIRS et Sentinel-2, via NASA GIBS (sans clé).
   Elles passent par les mêmes tuiles que le sol HD, découpées sur la France et zoomables.
   --------------------------------------------------------------------- */
const GIBS = (layer, date, tms, z, x, y, ext) =>
  `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${layer}/default/${date}/GoogleMapsCompatible_Level${tms}/${z}/${y}/${x}.${ext}`;
const PHOTOS = [
  { id: "aqua", name: "MODIS · Aqua", res: "250 m", pass: "vers 14 h", layer: "MODIS_Aqua_CorrectedReflectance_TrueColor", tms: 9, ext: "jpg" },
  { id: "terra", name: "MODIS · Terra", res: "250 m", pass: "vers 11 h", layer: "MODIS_Terra_CorrectedReflectance_TrueColor", tms: 9, ext: "jpg" },
  { id: "n20", name: "VIIRS · NOAA-20", res: "375 m", pass: "vers 14 h", layer: "VIIRS_NOAA20_CorrectedReflectance_TrueColor", tms: 9, ext: "jpg" },
  { id: "n21", name: "VIIRS · NOAA-21", res: "375 m", pass: "vers 14 h", layer: "VIIRS_NOAA21_CorrectedReflectance_TrueColor", tms: 9, ext: "jpg" },
  // Photos de nuit : la caméra « Day/Night Band » de VIIRS, assez sensible pour voir les lumières des villes et les
  // nuages éclairés par la lune. Une vraie photo par nuit (vers 2 h), en noir et blanc. Rien n'est ajouté.
  { id: "dnb20", name: "VIIRS nuit · NOAA-20", res: "750 m", pass: "vers 2 h", night: true,
    layer: "VIIRS_NOAA20_DayNightBand_At_Sensor_Radiance", tms: 8, ext: "png" },
  { id: "dnb21", name: "VIIRS nuit · NOAA-21", res: "750 m", pass: "vers 2 h", night: true,
    layer: "VIIRS_NOAA21_DayNightBand_At_Sensor_Radiance", tms: 8, ext: "png" },
];
const PH = { cur: null, date: null, latest: {}, probing: {}, mask: null };
const ymd = t => new Date(t).toISOString().slice(0, 10);
const dayFr = d => new Date(d + "T12:00:00Z").toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
// passage de nuit vers 2 h du matin le jour d : « nuit du 5 au 6 déc. »
const nightFr = d => { const a = new Date(Date.parse(d + "T12:00:00Z") - 864e5), b = new Date(d + "T12:00:00Z");
  return `${a.getUTCDate()} au ${b.toLocaleDateString("fr-FR", { day: "numeric", month: "short" })}`; };
const inPhotoBox = (lat, lon) => lon >= FR_BBOX[0] * DEG && lon <= FR_BBOX[2] * DEG && lat >= FR_BBOX[1] * DEG && lat <= FR_BBOX[3] * DEG;
// Dernier jour disponible : la tuile du centre de la France (z5) n'est plus vide
function phProbe(p) {
  return PH.probing[p.id] || (PH.probing[p.id] = (async () => {
    for (let i = 0; i < 14; i++) {
      const d = ymd(Date.now() - i * 864e5);
      const b = await fetch(GIBS(p.layer, d, p.tms, 5, 16, 11, p.ext)).then(r => r.ok ? r.blob() : null).catch(() => null);
      if (b && b.size > (p.stack || p.night ? 4000 : 6000)) { PH.latest[p.id] = d; renderPhotos(); return d; }
    }
    PH.latest[p.id] = ""; renderPhotos(); return "";
  })());
}
// Une tuile de la photo choisie. Sentinel-2 passe par bandes (tous les 2 à 5 jours) : on assemble les passages
// des trois dernières semaines.
async function phTile(o, x, y) {
  const { p, date } = o.ph;
  const get = d => fetch(GIBS(p.layer, d, p.tms, o.z, x, y, p.ext)).then(r => r.ok ? r.blob() : null).catch(() => null);
  if (!p.stack) {
    const b = await get(date);
    if (!b) return null;
    const bmp = await createImageBitmap(b);
    if (b.size < 4000) {        // tuile vide (toute noire) : on la laisse transparente
      const c = document.createElement("canvas"); c.width = c.height = 8;
      const g = c.getContext("2d"); g.drawImage(bmp, 0, 0, 8, 8);
      if (g.getImageData(0, 0, 8, 8).data.every((v, i) => i % 4 === 3 || v < 4)) { bmp.close(); return null; }
    }
    return bmp;
  }
  // pixel par pixel : parmi les passages où le sol est dégagé (nuages exclus, avec une marge pour leurs bords),
  // celui de luminosité médiane, ce qui écarte aussi les ombres des nuages ; sinon le passage le plus récent
  const cv = document.createElement("canvas"); cv.width = cv.height = 256;
  const g = cv.getContext("2d", { willReadFrequently: true });
  const t0 = Date.parse(date + "T12:00:00Z"), obs = [], good = new Uint8Array(65536);
  for (let i = 0; i < 24 && !o.dead; i += 4) {
    const bs = await Promise.all([0, 1, 2, 3].map(k => get(ymd(t0 - (i + k) * 864e5))));
    for (const b of bs) {
      if (!b || b.size < 700) continue;
      const bmp = await createImageBitmap(b).catch(() => null);
      if (!bmp) continue;
      g.clearRect(0, 0, 256, 256); g.drawImage(bmp, 0, 0); bmp.close();
      const D = g.getImageData(0, 0, 256, 256).data, m = new Uint8Array(65536);
      for (let k = 0, q = 0; k < 65536; k++, q += 4) {
        const r = D[q], gg = D[q + 1], bb = D[q + 2], mx = Math.max(r, gg, bb), mn = Math.min(r, gg, bb);
        m[k] = D[q + 3] >= 200 && (mn > 125 && mx - mn < 55 || bb > r + 40 && bb > 150) ? 1 : 0;   // nuage, voile ou artefact bleu
      }
      const ok = phDilate(m, 3);
      for (let k = 0, q = 3; k < 65536; k++, q += 4) {
        ok[k] = D[q] < 200 ? 0 : !ok[k] ? 2 : !m[k] ? 1 : 0;     // 2 dégagé, 1 dégagé mais au bord d'un nuage
        if (ok[k] === 2 && good[k] < 255) good[k]++;
      }
      obs.push({ D, ok });
    }
    let enough = 0;
    for (let k = 0; k < 65536; k++) if (good[k] >= 3) enough++;
    if (enough > 65536 * 0.97) break;
  }
  if (!obs.length || o.dead) return null;
  const out = new ImageData(256, 256), O = out.data, L = new Float32Array(obs.length), I = new Int32Array(obs.length);
  for (let k = 0, q = 0; k < 65536; k++, q += 4) {
    let n = 0;
    for (let tier = 2; tier > 0 && !n; tier--) for (let j = 0; j < obs.length; j++) if (obs[j].ok[k] === tier) {
      const D = obs[j].D; L[n] = D[q] * 0.3 + D[q + 1] * 0.59 + D[q + 2] * 0.11; I[n++] = j;
    }
    let pick = -1;
    if (n) {        // médiane (tri par insertion : quelques valeurs seulement)
      for (let a = 1; a < n; a++) for (let b = a; b > 0 && L[b - 1] > L[b]; b--) {
        const tl = L[b]; L[b] = L[b - 1]; L[b - 1] = tl; const ti = I[b]; I[b] = I[b - 1]; I[b - 1] = ti;
      }
      pick = I[(n - 1) >> 1];
    } else for (let j = 0; j < obs.length; j++) if (obs[j].D[q + 3] >= 200) { pick = j; break; }
    if (pick < 0) continue;
    const D = obs[pick].D;
    O[q] = D[q]; O[q + 1] = D[q + 1]; O[q + 2] = D[q + 2]; O[q + 3] = 255;
  }
  g.putImageData(out, 0, 0);
  return createImageBitmap(cv);
}
// Agrandit un masque 256×256 de r pixels (boîte carrée, deux passes)
function phDilate(m, r) {
  const t = new Uint8Array(65536), o = new Uint8Array(65536);
  for (let y = 0; y < 256; y++) {
    let c = 0;
    for (let x = 0; x < r && x < 256; x++) c += m[y * 256 + x];
    for (let x = 0; x < 256; x++) {
      if (x + r < 256) c += m[y * 256 + x + r];
      if (x - r - 1 >= 0) c -= m[y * 256 + x - r - 1];
      t[y * 256 + x] = c > 0 ? 1 : 0;
    }
  }
  for (let x = 0; x < 256; x++) {
    let c = 0;
    for (let y = 0; y < r && y < 256; y++) c += t[y * 256 + x];
    for (let y = 0; y < 256; y++) {
      if (y + r < 256) c += t[(y + r) * 256 + x];
      if (y - r - 1 >= 0) c -= t[(y - r - 1) * 256 + x];
      o[y * 256 + x] = c > 0 ? 1 : 0;
    }
  }
  return o;
}
// Tuiles (fractionnaires) qui couvrent la France au niveau z
function phRange(z) {
  const f = 2 ** z / (2 * Math.PI);
  return [(FR_BBOX[0] * DEG + Math.PI) * f, (Math.PI - merc(FR_BBOX[3] * DEG)) * f,
          (FR_BBOX[2] * DEG + Math.PI) * f, (Math.PI - merc(FR_BBOX[1] * DEG)) * f];
}
// Masque de la France métropolitaine (Corse comprise), avec une petite marge côtière adoucie
function phMask(world) {
  const fr = topojson.feature(world, world.objects.countries).features.find(f => +f.id === 250);
  if (!fr) return;
  const S = 1024, cv = document.createElement("canvas"); cv.width = cv.height = S;
  const g = cv.getContext("2d");
  const X = lo => (lo - FR_BBOX[0]) / (FR_BBOX[2] - FR_BBOX[0]) * S, Y = la => (FR_BBOX[3] - la) / (FR_BBOX[3] - FR_BBOX[1]) * S;
  const polys = fr.geometry.type === "Polygon" ? [fr.geometry.coordinates] : fr.geometry.coordinates;
  g.beginPath();
  for (const poly of polys) {
    const ring = poly[0];
    if (!ring.some(([lo, la]) => lo > FR_BBOX[0] && lo < FR_BBOX[2] && la > FR_BBOX[1] && la < FR_BBOX[3])) continue;
    ring.forEach(([lo, la], i) => i ? g.lineTo(X(lo), Y(la)) : g.moveTo(X(lo), Y(la)));
    g.closePath();
  }
  g.lineJoin = "round";
  g.strokeStyle = "rgba(255,255,255,.45)"; g.lineWidth = 16; g.stroke();
  g.fillStyle = g.strokeStyle = "#fff"; g.lineWidth = 8; g.stroke(); g.fill();
  const t = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, cv);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  PH.mask = t; dirty = true;
}
const GROUND_IN = 5000;          // px d'écran (physiques) par radian au sol : en dessous, le satellite suffit
const orthoSlots = [];
let orthoLoads = 0, orthoTimer = null;
const kEq = () => view.mode === "flat" ? view.k : globeScale() * Math.cos(view.lat);   // px par radian de longitude
const orthoFade = () => PH.cur ? 1 : view.mode === "flat" && inOrtho(view.lat, view.lon) ? smooth(ORTHO_IN, ORTHO_FULL, groundScale()) : 0;
// plus de photos fixes (IGN, Sentinel-2) mêlées au direct : seule la photo du jour choisie dans le menu utilise ces tuiles
const groundOn = () => !!PH.cur;
function freeOrtho(o) { o.dead = true; if (o.tex) gl.deleteTexture(o.tex); o.tex = null; }

// Tuiles (fractionnaires) couvrant l'écran au niveau z : [x0, y0, x1, y1], null si une partie de l'écran est hors du globe
function tileSpan(z) {
  const n = 2 ** z, f = n / (2 * Math.PI);
  if (view.mode === "flat") {
    const mc = merc(view.lat);
    return [(view.lon - view.W / 2 / view.k + Math.PI) * f, (Math.PI - mc - view.H / 2 / view.k) * f,
            (view.lon + view.W / 2 / view.k + Math.PI) * f, (Math.PI - mc + view.H / 2 / view.k) * f];
  }
  const v = visibleBox(basis());
  if (!v) return null;
  return [(v[0] + Math.PI) * f, (Math.PI - merc(Math.min(1.48, v[3]))) * f, (v[2] + Math.PI) * f, (Math.PI - merc(Math.max(-1.48, v[1]))) * f];
}

function planOrtho() {
  if (!groundOn()) { orthoSlots.splice(0).forEach(freeOrtho); return; }
  const MAXT = Math.floor(MAX_DIM / 256), france = inOrtho(view.lat, view.lon);
  const ph = PH.cur && PH.date ? { p: PH.cur, date: PH.date } : null;
  let z = clamp(Math.ceil(Math.log2(kEq() * view.dpr * 2 * Math.PI / 256) - 0.15), 1, ORTHO_ZMAX);
  let src = ph ? `ph:${ph.p.id}:${ph.date}` : france && z >= 11 ? "ign" : "s2";
  if (ph) z = clamp(z, 3, ph.p.tms);
  else if (src === "s2") z = Math.min(z, S2_ZMAX);
  let r;
  for (;;) {
    let sp = tileSpan(z);
    if (ph) {           // photo du jour : seulement les tuiles de la France
      const fr = phRange(z);
      sp = sp ? [Math.max(sp[0], fr[0]), Math.max(sp[1], fr[1]), Math.min(sp[2], fr[2]), Math.min(sp[3], fr[3])] : fr;
      if (sp[0] > sp[2] || sp[1] > sp[3]) sp = null;
    }
    if (!sp) { orthoSlots.splice(0).forEach(freeOrtho); return; }
    r = { z, n: 2 ** z, need: sp.map(Math.floor) };
    if (r.need[2] - r.need[0] + 3 <= MAXT && r.need[3] - r.need[1] + 3 <= MAXT || z <= 1) break;
    z--;
  }
  if (src === "ign" && r.z < 11) src = "s2";
  const [nx0, ny0, nx1, ny1] = r.need;
  const cur = orthoSlots[orthoSlots.length - 1];
  if (cur && cur.src === src && cur.z === r.z && cur.x0 <= nx0 && cur.y0 <= Math.max(0, ny0) &&
      cur.x0 + cur.cols > nx1 && cur.y0 + cur.rows > Math.min(r.n - 1, ny1)) { pumpOrtho(); return; }
  let x0 = nx0 - 1, y0 = Math.max(0, ny0 - 1), x1 = nx1 + 1, y1 = Math.min(r.n - 1, ny1 + 1);
  if (ph) { const fr = phRange(r.z).map(Math.floor); x0 = Math.max(x0, fr[0]); y0 = Math.max(y0, fr[1]); x1 = Math.min(x1, fr[2]); y1 = Math.min(y1, fr[3]); }
  const o = { src, ph, z: r.z, x0, y0, cols: x1 - x0 + 1, rows: y1 - y0 + 1, tiles: [], done: 0, mip: false, mipAt: 0 };
  const W = o.cols * 256, H = o.rows * 256;
  o.tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, o.tex);
  gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(Math.max(W, H))) + 1, gl.RGBA8, W, H);   // transparent tant que rien n'est chargé
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) o.tiles.push({ x, y, state: 0 });
  // garder l'ancienne zone seulement si elle sert encore de fond (même source, échelle proche)
  while (orthoSlots.length > 1) freeOrtho(orthoSlots.shift());
  if (cur && (Math.abs(cur.z - o.z) > 2 || cur.src !== src)) freeOrtho(orthoSlots.shift());
  orthoSlots.push(o);
  pumpOrtho();
}
// Téléchargement des tuiles, du centre de l'écran vers les bords
function pumpOrtho() {
  const o = orthoSlots[orthoSlots.length - 1];
  if (!o) return;
  const n = 2 ** o.z, f = n / (2 * Math.PI);
  const cx = (view.lon + Math.PI) * f, cy = (Math.PI - merc(view.lat)) * f;
  const todo = o.tiles.filter(t => t.state === 0).sort((a, b) =>
    Math.hypot(a.x + 0.5 - cx, a.y + 0.5 - cy) - Math.hypot(b.x + 0.5 - cx, b.y + 0.5 - cy));
  while (orthoLoads < (MOBILE ? 6 : 12) && todo.length) {
    const t = todo.shift();
    t.state = 1; orthoLoads++;
    const xw = ((t.x % n) + n) % n;
    (o.ph ? phTile(o, xw, t.y) : fetch((o.src === "ign" ? ORTHO_URL : S2_URL)(o.z, xw, t.y)).then(r => r.ok ? r.blob() : null)
      .then(b => b && createImageBitmap(b))).then(bmp => {
        if (!bmp) return;
        if (!o.dead) {
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, o.tex);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, (t.x - o.x0) * 256, (t.y - o.y0) * 256, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
          o.mip = true; dirty = true;
        }
        bmp.close();
      }).catch(() => {}).finally(() => {
        t.state = 2; o.done++; orthoLoads--;
        if (o.done === o.tiles.length && orthoSlots.length > 1 && orthoSlots[orthoSlots.length - 1] === o)
          while (orthoSlots.length > 1) freeOrtho(orthoSlots.shift());     // nouvelle zone complète : l'ancienne ne sert plus
        updateHd();
        pumpOrtho();
      });
  }
  updateHd();
}
// Vue Carte : correspondance écran -> texture (vUv.y part du bas de l'écran)
function orthoRect(o) {
  const n = 2 ** o.z, f = n / (2 * Math.PI), mc = merc(view.lat);
  const u0 = ((view.lon - view.W / 2 / view.k + Math.PI) * f - o.x0) / o.cols;
  const du = (view.W / view.k) * f / o.cols;
  const v0 = ((Math.PI - mc + view.H / 2 / view.k) * f - o.y0) / o.rows;
  const dv = -(view.H / view.k) * f / o.rows;
  return [u0, v0, du, dv];
}
// Vue Globe : Mercator normalisé (0..1) -> texture
const orthoMerc = o => { const n = 2 ** o.z; return [n / o.cols, -o.x0 / o.cols, n / o.rows, -o.y0 / o.rows]; };
// Niveaux de détail : net (un texel par pixel d'écran) et flou à la résolution du satellite
function orthoLods(o) {
  const texPerPx = (256 * 2 ** o.z / (2 * Math.PI)) / (kEq() * view.dpr);
  const s = state.active, satKm = !s ? 1.2 : s.id === "mtg" ? 0.8 : s.id === "msg9" ? 3.5 : 1.2;
  const texKm = 2 * Math.PI * 6371 * Math.cos(view.lat) / (256 * 2 ** o.z);
  const sharp = Math.max(0, Math.log2(texPerPx));
  return [sharp, Math.max(sharp, Math.log2(satKm / texKm))];
}

function onViewChange() {
  clampView();
  dirty = overlayDirty = true;
  let best = null, bw = -1;
  for (const s of SATS) {
    const c = Math.cos(view.lat) * Math.cos(view.lon - s.lon * DEG);
    if (c > bw && !s.err) { bw = c; best = s; }
  }
  if (best !== state.active) { state.active = best; renderSats(); }
  schedulePlan();
  clearTimeout(orthoTimer); orthoTimer = setTimeout(planOrtho, 120);
  loadFineBorders();
  updateHd();
}

/* =====================================================================
   Rendu
   ===================================================================== */
function sunVector(t) {
  const d = new Date(t);
  const doy = (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 0)) / 864e5;
  const decl = -23.44 * DEG * Math.cos(2 * Math.PI / 365 * (doy + 10));
  const lon = -((d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600) - 12) * 15 * DEG;
  return [Math.cos(decl) * Math.cos(lon), Math.cos(decl) * Math.sin(lon), Math.sin(decl)];
}

const dsv = new Int32Array(2), drv = new Float32Array(8), dmv = new Float32Array(8);
function draw() {
  const sw = Math.max(1, Math.round(glc.width * view.scale)), sh = Math.max(1, Math.round(glc.height * view.scale));
  ensureFbo(sw, sh);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.viewport(0, 0, sw, sh);
  gl.useProgram(prog);
  gl.uniform2f(U.uRes, sw, sh);
  gl.uniform1i(U.uMode, view.mode === "globe" ? 0 : 1);
  const B = basis();
  gl.uniform3fv(U.uN, B.n); gl.uniform3fv(U.uE, B.e); gl.uniform3fv(U.uU, B.u);
  gl.uniform1f(U.uD, 1 + view.alt);
  gl.uniform1f(U.uLonC, view.lon);
  gl.uniform1f(U.uMercC, merc(view.lat));
  gl.uniform1f(U.uK, view.k * view.dpr * view.scale);
  gl.uniform3fv(U.uSun, sunVector(state.t || Date.now()));

  const pairs = SATS.map((s, i) => {
    const p = pairOf(s.imgs, state.t, gapOf(s));
    gl.activeTexture(gl.TEXTURE0 + 2 * i); gl.bindTexture(gl.TEXTURE_2D, p ? p.a.tex : blank);
    gl.activeTexture(gl.TEXTURE0 + 2 * i + 1); gl.bindTexture(gl.TEXTURE_2D, p ? p.b.tex : blank);
    // mouvement des nuages de cette paire d'images (s'il est déjà calculé)
    const key = p && p.a !== p.b ? p.a.t + "|" + p.b.t : null;
    const flow = key && s.flows.get(key);
    const has = flow instanceof Float32Array;
    if (has && s.flowShown !== key) {
      gl.activeTexture(gl.TEXTURE15);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, i * FG, 0, FG, FG, gl.RG, gl.FLOAT, flow);
      s.flowShown = key;
    }
    mixv.set([p ? p.f : 0, p ? 1 : 0, has ? 1 : 0, 0], 4 * i);
    return has ? key : null;
  });
  gl.uniform4fv(U.uMix, mixv);

  for (let k = 0; k < 2; k++) {
    const slot = state.detSlots[k], s = slot && slot.s;
    let d = slot && (slot.fr ? FR : s.det || s.detNext);
    let p = d && pairOf(d.imgs, state.t, gapOf(s));
    if (s && !slot.fr && s.det && s.detNext) {     // nouvelle zone plus nette : affichée dès que l'instant courant est prêt
      const pn = pairOf(s.detNext.imgs, state.t, gapOf(s)), bp = pairOf(s.imgs, state.t, gapOf(s));
      if (pn && bp && pn.a.t === bp.a.t && pn.b.t === bp.b.t) { d = s.detNext; p = pn; }
    }
    dsv[k] = p ? s.idx : -1;
    if (p) {
      const key = p.a.t + "|" + p.b.t, same = p.a !== p.b && pairs[s.idx] === key;
      const fl = same && d.flows.get(key), has = fl instanceof Float32Array;
      if (has && detFlowShown[k] !== fl) {
        gl.activeTexture(gl.TEXTURE15);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, (5 + k) * FG, 0, FG, FG, gl.RG, gl.FLOAT, fl);
        detFlowShown[k] = fl;
      }
      drv.set(d.rect, 4 * k); dmv.set([p.f, 1, same ? 1 : 0, has ? 1 : 0], 4 * k);
    }
    gl.activeTexture(gl.TEXTURE10 + 2 * k); gl.bindTexture(gl.TEXTURE_2D, p ? p.a.tex : blank);
    gl.activeTexture(gl.TEXTURE11 + 2 * k); gl.bindTexture(gl.TEXTURE_2D, p ? p.b.tex : blank);
  }
  gl.uniform1iv(U.uDS, dsv); gl.uniform4fv(U.uDR, drv); gl.uniform4fv(U.uDM, dmv);

  gl.activeTexture(gl.TEXTURE14);
  gl.bindTexture(gl.TEXTURE_2D, baseTex || blank);
  gl.uniform1f(U.uBaseOk, baseTex ? 1 : 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  // Passe finale : netteté + mise à l'échelle de l'écran
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, glc.width, glc.height);
  gl.useProgram(post);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, fboTex);
  gl.uniform2f(UP.uPx, 1 / sw, 1 / sh);
  gl.uniform1f(UP.uAmt, view.scale < 0.95 ? 0.7 : 0.45);
  {   // grossissement de l'image satellite : pixels d'écran (de la passe 1) par pixel satellite
    const s = state.active, satKm = !s ? 1.2 : s.id === "mtg" ? 0.8 : s.id === "msg9" ? 3.5 : 1.2;
    const mag = satKm * groundScale() * view.dpr * view.scale / 6371;
    gl.uniform2f(UP.uRing, clamp(mag * 0.6, 2.5, 7), 0);     // pas de relief ajouté aux nuages
  }
  const o0 = orthoSlots.length > 1 ? orthoSlots[0] : null, o1 = orthoSlots[orthoSlots.length - 1] || null;
  const now = performance.now();
  for (const o of orthoSlots) if (o.mip && now - o.mipAt > 300) {      // réductions pour le flou « satellite »
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, o.tex); gl.generateMipmap(gl.TEXTURE_2D);
    o.mip = false; o.mipAt = now; if (o.done < o.tiles.length) dirty = true;
  }
  const gs = groundScale();
  const relief = o1 && !o1.ph ? smooth(GROUND_IN, GROUND_IN * 1.6, gs * view.dpr) : 0;
  gl.uniform3f(UP.uOF, o1 ? orthoFade() : 0, o1 && o1.ph ? 0 : 1 - smooth(ORTHO_FULL, CLOUD_OUT, gs), relief);
  gl.uniform1f(UP.uPhM, PH.cur && PH.mask ? 1 : 0);
  gl.uniform1f(UP.uFrOnly, state.frOnly ? 1 : 0);
  gl.uniform4f(UP.uClip, FR_BBOX[0] * DEG, FR_BBOX[3] * DEG, 1 / ((FR_BBOX[2] - FR_BBOX[0]) * DEG), 1 / ((FR_BBOX[3] - FR_BBOX[1]) * DEG));
  gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, PH.mask || blank);
  gl.uniform1i(UP.uMode, view.mode === "globe" ? 0 : 1);
  gl.uniform3fv(UP.uN, B.n); gl.uniform3fv(UP.uE, B.e); gl.uniform3fv(UP.uU, B.u);
  gl.uniform3fv(UP.uSun, sunVector(state.t || Date.now()));
  gl.uniform1f(UP.uD, 1 + view.alt);
  gl.uniform1f(UP.uLonC, view.lon); gl.uniform1f(UP.uMercC, merc(view.lat));
  gl.uniform1f(UP.uKp, view.k * view.dpr);
  gl.uniform2f(UP.uRes, glc.width, glc.height);
  const none = [9, 9, 0, 0];
  gl.uniform4fv(UP.uOR0, o0 ? orthoRect(o0) : none); gl.uniform4fv(UP.uOM0, o0 ? orthoMerc(o0) : [0, 9, 0, 9]);
  gl.uniform4fv(UP.uOR1, o1 ? orthoRect(o1) : none); gl.uniform4fv(UP.uOM1, o1 ? orthoMerc(o1) : [0, 9, 0, 9]);
  gl.uniform4fv(UP.uOL, [...(o0 ? orthoLods(o0) : [0, 0]), ...(o1 ? orthoLods(o1) : [0, 0])]);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, o0 ? o0.tex : blank);
  gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, o1 ? o1.tex : blank);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.activeTexture(gl.TEXTURE0);
}

/* --- Calque 2D : frontières, ISS --- */
const ov = document.getElementById("ov"), ctx = ov.getContext("2d");
let borders = null, bordersFine = null, fineLoading = false;

// Lignes de frontières (lon, lat en radians, à plat) avec leur boîte englobante
function parseBorders(world) {
  return topojson.mesh(world, world.objects.countries).coordinates.map(line => {
    const a = new Float32Array(line.length * 2);
    let x0 = 9, y0 = 9, x1 = -9, y1 = -9;
    line.forEach(([lo, la], i) => {
      const x = lo * DEG, y = la * DEG;
      a[2 * i] = x; a[2 * i + 1] = y;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    });
    a.box = [x0, y0, x1, y1];
    return a;
  });
}
function loadFineBorders() {
  if (fineLoading || groundScale() < 1500) return;
  fineLoading = true;
  fetch("lib/countries-10m.json").then(r => r.json()).then(w => { bordersFine = parseBorders(w); overlayDirty = true; }).catch(() => { fineLoading = false; });
}
// Zone visible (lon0, lat0, lon1, lat1) en vue rapprochée, null si on voit une grande partie du globe
function visibleBox(B) {
  if (groundScale() < 1200) return null;
  let x0 = 9, y0 = 9, x1 = -9, y1 = -9;
  for (let j = 0; j <= 4; j++) for (let i = 0; i <= 4; i++) {
    const ll = unproject(i / 4 * view.W, j / 4 * view.H, B);
    if (!ll) return null;
    x0 = Math.min(x0, ll[1]); x1 = Math.max(x1, ll[1]); y0 = Math.min(y0, ll[0]); y1 = Math.max(y1, ll[0]);
  }
  if (x1 - x0 > Math.PI) return null;      // à cheval sur l'antiméridien
  const m = 0.02;
  return [x0 - m, y0 - m, x1 + m, y1 + m];
}
const iss = { pos: null, track: [], info: null, trackTime: 0 };

function strokeLine(pts, B, maxJump) {
  let prev = null;
  for (const [la, lo] of pts) {
    const q = project(la, lo, B);
    if (q && prev && Math.abs(q[0] - prev[0]) < maxJump) ctx.lineTo(q[0], q[1]);
    else if (q) ctx.moveTo(q[0], q[1]);
    prev = q;
  }
}
function drawOverlay() {
  ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
  ctx.clearRect(0, 0, view.W, view.H);
  const B = basis();
  // tracé précis (1:10 millions) dès qu'on zoome ; effacé en vue rapprochée sur les photos aériennes,
  // où aucune frontière dessinée à cette échelle ne serait juste au mètre près
  const gs = groundScale(), lines = gs > 1800 && bordersFine ? bordersFine : borders;
  const alpha = 0.38 * (1 - smooth(30000, 60000, gs));
  if (state.borders && lines && alpha > 0.01) {
    ctx.strokeStyle = `rgba(255,255,255,${alpha.toFixed(3)})`;
    ctx.lineWidth = gs > 2500 ? 1 : 0.8;
    ctx.beginPath();
    // seulement les lignes qui passent près de la zone visible (rapide même avec le tracé précis)
    const vis = visibleBox(B);
    for (const line of lines) {
      if (vis && (line.box[2] < vis[0] || line.box[0] > vis[2] || line.box[3] < vis[1] || line.box[1] > vis[3])) continue;
      let prev = null;
      for (let i = 0; i < line.length; i += 2) {
        const q = project(line[i + 1], line[i], B);
        if (q && prev && Math.abs(q[0] - prev[0]) < view.W / 2) ctx.lineTo(q[0], q[1]);
        else if (q) ctx.moveTo(q[0], q[1]);
        prev = q;
      }
    }
    ctx.stroke();
  }
  if (state.iss && iss.pos) {
    ctx.setLineDash([3, 5]);
    ctx.strokeStyle = "rgba(255, 214, 102, 0.75)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    strokeLine(iss.track.map(([a, o]) => [a * DEG, o * DEG]), B, view.W / 3);
    ctx.stroke();
    ctx.setLineDash([]);
    const q = project(iss.pos[0] * DEG, iss.pos[1] * DEG, B);
    if (q) {
      ctx.fillStyle = "#ffd666";
      ctx.beginPath(); ctx.arc(q[0], q[1], 4.5, 0, 2 * Math.PI); ctx.fill();
      ctx.strokeStyle = "rgba(255,214,102,.35)"; ctx.lineWidth = 6;
      ctx.beginPath(); ctx.arc(q[0], q[1], 8, 0, 2 * Math.PI); ctx.stroke();
      ctx.font = "600 12px Inter, system-ui, sans-serif";
      ctx.fillStyle = "#fff"; ctx.shadowColor = "rgba(0,0,0,.85)"; ctx.shadowBlur = 4;
      ctx.fillText("ISS", q[0] + 12, q[1] + 4);
      if (iss.info) { ctx.font = "11px Inter, system-ui, sans-serif"; ctx.fillStyle = "#d5dbe4"; ctx.fillText(iss.info, q[0] + 12, q[1] + 18); }
      ctx.shadowBlur = 0;
    }
  }
}

/* =====================================================================
   Interface
   ===================================================================== */
function $(id) { return document.getElementById(id); }
const hm = t => new Date(t).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const ago = t => {
  const m = Math.max(0, Math.round((Date.now() - t) / 60e3));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${pad(m % 60, 2)}`;
};

function renderSats() {
  $("satList").innerHTML = SATS.map(s => {
    const last = s.times.length ? s.times[s.times.length - 1] : null;
    return `<div class="sat${s === state.active ? " on" : ""}"><b>${s.name}</b>
      <span class="a${s.err ? " err" : ""}">${s.err ? s.err : last ? "il y a " + ago(last) : "…"}</span>
      <span class="r">${s.region}</span></div>`;
  }).join("");
  const fresh = Math.max(0, ...SATS.map(s => s.times.length ? s.times[s.times.length - 1] : 0));
  if (fresh) $("fresh").textContent = `Image la plus récente : ${hm(fresh)} · il y a ${ago(fresh)}`;
}

function renderClock() {
  const t = state.t;
  if (!t) return;
  const live = state.end - t < 60e3;
  const today = new Date().toDateString() === new Date(t).toDateString();
  $("hm").textContent = (today ? "" : "hier ") + hm(t);
  const waiting = state.playing && PREP.wait, pct = Math.floor(PREP.pct * 100);
  $("prep").classList.toggle("show", waiting);
  if (waiting) {
    const e = Math.ceil(PREP.eta), eta = e > 0 && e < 3600 ? (e >= 60 ? `${Math.floor(e / 60)} min ${pad(e % 60, 2)}` : `${e} s`) : "";
    $("prepTxt").innerHTML = `Chargement de la vidéo des 24&nbsp;h · <b>${pct} %</b>` + (eta ? `<br><small>lecture dans ${eta} environ</small>` : "");
    $("prepBar").style.width = pct + "%";
  }
  $("ago").textContent = waiting ? `préparation de la vidéo · ${pct} %` : state.buffering ? "chargement des images…" : live ? `dernière image reçue · prise il y a ${ago(t)}` : `il y a ${ago(t)}`;
  $("pill").classList.toggle("off", !live);
  const f = state.end > state.start ? (t - state.start) / (state.end - state.start) : 1;
  $("fill").style.width = (f * 100) + "%";
  $("knob").style.left = (f * 100) + "%";
  renderNext();
}
function renderNext() {
  const n = nextImage(), el = $("next");
  if (!n) return;
  const sec = Math.round(n.left / 1000);
  el.innerHTML = sec > 0
    ? `Prochaine image dans <b>${Math.floor(sec / 60)}:${pad(sec % 60, 2)}</b> · ${n.s.name}`
    : sec > -240
      ? `Image de ${hm(n.shot)} <b>en cours de réception…</b> · ${n.s.name}`
      : `Image de ${hm(n.shot)} <b>en retard</b> chez ${n.s.name} · on surveille`;
  el.classList.toggle("soon", sec <= 30);
}

function setPlaying(on) {
  state.playing = on;
  $("playIcon").setAttribute("d", on ? "M2.5 1.5h3.2v11H2.5zM8.3 1.5h3.2v11H8.3z" : "M3 1.5v11l9-5.5z");
}
$("play").onclick = () => {
  if (!state.playing && state.t >= state.end - 60e3) { state.t = state.start; reconcile(); }   // en direct : relire les 24 h
  setLive(false);
  const on = !state.playing;
  setPlaying(on);
  if (on) prepStart();
};
// Bouton « Direct » : affiche tout de suite la dernière image reçue, et la suit quand une nouvelle arrive
function setLive(on) {
  state.live = on;
  $("bLive").classList.toggle("on", on);
  if (on) { setPlaying(false); state.t = state.end; dirty = true; reconcile(); }
}
$("bLive").onclick = () => setLive(true);

const scrub = $("scrub");
function scrubTo(e) {
  const r = scrub.getBoundingClientRect();
  state.t = state.start + clamp((e.clientX - r.left) / r.width, 0, 1) * (state.end - state.start);
  setLive(false); dirty = true;
  if (streaming()) { clearTimeout(scrubTimer); scrubTimer = setTimeout(reconcile, 120); }
}
let scrubTimer = null;
scrub.addEventListener("pointerdown", e => {
  setPlaying(false); scrubTo(e); scrub.setPointerCapture(e.pointerId);
  scrub.onpointermove = scrubTo;
  scrub.onpointerup = () => { scrub.onpointermove = null; reconcile(); };
});

function segment(id, attr, cb) {
  $(id).addEventListener("click", e => {
    const b = e.target.closest("button"); if (!b) return;
    $(id).querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
    cb(b.dataset[attr]);
  });
}
segment("spd", "s", v => { state.speed = +v; });
segment("modes", "mode", v => {
  if (v === "france") { if (!state.frOnly) setFranceOnly(true); return; }
  if (state.frOnly) { state.frOnly = false; PREP.key = ""; if (v === "flat") { setMode("flat", false); onViewChange(); planDetail(); return; } }
  if (view.mode === v) return;
  const s = groundScale();
  setMode(v, false);
  if (v === "flat") view.k = s * Math.cos(view.lat); else view.alt = (view.H / 2) / (TAN_HALF * s);
  onViewChange();
});
$("bBorders").onclick = e => { state.borders = !state.borders; e.currentTarget.classList.toggle("on", state.borders); overlayDirty = true; };
$("bIss").onclick = e => { state.iss = !state.iss; e.currentTarget.classList.toggle("on", state.iss); overlayDirty = true; if (state.iss) issUpdate(); };
$("bSats").onclick = e => { const on = $("sats").classList.toggle("open"); e.currentTarget.classList.toggle("on", on); phMenu(false); stMenu(false); };

/* --- Panneau « Stockage » : ce qui est déjà prêt chez Cloudflare (images France HD gardées 24 h par le
   collecteur, voir src/collect.js) et sur cet appareil, pour savoir si la vidéo se lira sans attendre. --- */
const ST = { data: null, err: false, at: 0, timer: null };
const LAYER_FR = { rgb_truecolour: "couleur", vis06_hrfi: "noir et blanc 500 m", ir105_hrfi: "infrarouge (nuit)" };
const dayHm = t => (new Date(t).toDateString() === new Date().toDateString() ? "" : "hier ") + hm(t);
function stMenu(open, focus) {
  $("store").classList.toggle("open", open);
  $("bStore").classList.toggle("on", open);
  clearInterval(ST.timer); ST.timer = null;
  // mise en avant de l'explication de l'indicateur sur lequel on a cliqué
  for (const id of ["stIndFr", "stIndHd"]) $(id).classList.toggle("hl", open && focus === id);
  if (!open) return;
  $("sats").classList.remove("open"); $("bSats").classList.remove("on");
  if ($("photos").classList.contains("open")) phMenu(false);
  stRefresh(true);
  ST.timer = setInterval(() => stRefresh(false), 5000);
  if (focus) requestAnimationFrame(() => $(focus).scrollIntoView({ block: "nearest", behavior: "smooth" }));
  else $("store").scrollTop = 0;
}
// Explication détaillée des deux pourcentages affichés en bas de l'écran
function stIndicators(avg, cfPct) {
  const P = (a, b) => b ? Math.round(a / b * 100) + " %" : "–";
  const set = (id, title, ps) => { $(id).querySelector("b").textContent = title;
    $(id).querySelectorAll("p").forEach(e => e.remove()); $(id).insertAdjacentHTML("beforeend", ps.filter(Boolean).map(t => `<p>${t}</p>`).join("")); };
  // France HD 24 h
  const f = HDI.fr;
  if (f && f.n) {
    const left = f.n - f.ok - f.dead, done = left === 0;
    set("stIndFr", `« France HD 24 h ${done ? "100" : hdFr} % »${done ? " · complet, l'indicateur est masqué" : ""}`, [
      `<b style="display:inline">${f.ok} moments sur ${f.n}</b> des 24 dernières heures sont déjà reçus par votre appareil, en haute définition France (${P(f.ok, f.n)}).`,
      `Un moment = une prise de vue de Meteosat-12, toutes les 10 minutes. Chacun compte 2 ou 3 fichiers : l'image couleur, l'image noir et blanc à 500 m (le jour) et l'infrarouge (la nuit).`,
      done ? `Tout est là : la France se rejoue en HD sans rien télécharger.` :
        `Il en manque ${left} (environ ${mo(left * 2.4 * avg)}). Ils se téléchargent en ce moment, 4 moments à la fois.`,
      `Ces images viennent du <b style="display:inline">stock Cloudflare</b>, préparé à l'avance${cfPct != null ? ` (complet à ${Math.floor(cfPct * 100)} %)` : ""} : chacune arrive en quelques millisecondes, seule votre connexion compte.` +
        (cfPct != null && cfPct < 1 ? ` Celles qui n'y sont pas encore sont demandées à EUMETSAT, plus lentement.` : ""),
      f.dead ? `${f.dead} moment(s) introuvable(s) chez EUMETSAT, ignorés.` : "",
      !f.on && !f.ok ? `La France n'est pas à l'écran : ces images ne se téléchargent que lorsqu'on la regarde.` : "",
    ]);
  } else set("stIndFr", "« France HD 24 h »", ["En attente de la liste des images de Meteosat-12."]);
  // Netteté (ou photo en vue rapprochée)
  const ph = HDI.photo, a = HDI.sat;
  if (ph) {
    set("stIndHd", `« ${ph.label} ${ph.ok < ph.n ? Math.round(100 * ph.ok / ph.n) : 100} % »`, [
      `<b style="display:inline">${ph.ok} morceaux sur ${ph.n}</b> de la photo affichée sont reçus (${P(ph.ok, ph.n)}). La photo est découpée en carrés, téléchargés selon la zone et le zoom.`,
      `Ces photos viennent directement de la NASA (GIBS), pas du stock Cloudflare. Elles sont fixes (une par jour ou par nuit).`,
    ]);
  } else if (a && a.n) {
    const done = a.ok >= a.n;
    set("stIndHd", `« Netteté ${done ? 100 : hdSat} % »${done ? " · complet, l'indicateur est masqué" : ""}`, [
      `<b style="display:inline">${a.ok} images détaillées sur ${a.n}</b> sont prêtes pour la zone que vous regardez, au zoom actuel (${P(a.ok, a.n)}).`,
      `Le globe arrive d'abord en résolution moyenne. Pour être net à ce zoom, chaque moment a besoin d'une image plus fine, limitée à la zone visible. Le pourcentage compte les moments en mémoire autour de l'instant affiché, pas toutes les 24 h.`,
      `Par satellite : ${a.per.map(p => `${p.name} ${p.ok} / ${p.n}`).join(" · ")}.`,
      `Ces images <b style="display:inline">ne sont pas dans le stock Cloudflare</b>, qui ne contient que la France HD : il faudrait trop d'enregistrements pour la limite gratuite. Elles viennent d'EUMETSAT, et du CIRA pour les GOES, Himawari et Meteosat-9, en passant par Cloudflare. Elles arrivent plus vite si quelqu'un les a déjà demandées.`,
      `Zoomer ou se déplacer demande de nouvelles images : le pourcentage repart alors.`,
    ]);
  } else set("stIndHd", "« Netteté » · rien à charger", [
    `À ce zoom, la vue d'ensemble suffit : aucune image détaillée n'est nécessaire. L'indicateur apparaît dès qu'on zoome.`]);
}
async function stRefresh(force) {
  stRender();
  if (!force && Date.now() - ST.at < 30e3) return;
  ST.at = Date.now();
  try {
    const r = await fetch("/etat-collecte", { cache: "no-store" });
    if (!r.ok) throw new Error(r.status);
    ST.data = await r.json(); ST.err = false;
  } catch (e) { ST.err = true; }
  try { ST.usage = (await navigator.storage.estimate()).usage; } catch (e) { /* non disponible */ }
  stRender();
}
// fichiers nécessaires à la vidéo 24 h de la vue actuelle, et ceux déjà présents sur l'appareil
function stDevice() {
  if (!state.end) return null;
  const key = prepKey();
  if (key !== PREP.key) { PREP.key = key; prepBuild(); }
  let done = 0;
  for (const u of PREP.list) if (prepDone(u)) done++;
  let frN = 0, frDone = 0;
  if (FR.on) for (const t of MTG.times) for (const u of frUrls(t)) if (u) { frN++; if (prepDone(absUrl(u))) frDone++; }
  return { n: PREP.list.length, done, frN, frDone };
}
const mo = n => n == null ? "?" : n >= 1e9 ? +(n / 1e9).toFixed(2) + " Go" : n >= 1e7 ? Math.round(n / 1e6) + " Mo" : (n / 1e6).toFixed(1) + " Mo";
const dur = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${pad(s % 60, 2)}` : `${Math.floor(s / 3600)} h ${pad(Math.floor(s % 3600 / 60), 2)}`; };
const pct = (a, b) => b ? Math.floor(a / b * 100) + " %" : "–";
function stRender() {
  if (!$("store").classList.contains("open")) return;
  const d = ST.data, dev = stDevice(), now = Date.now();
  const rows = r => r.filter(Boolean).map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join("");
  const badge = (id, ok, txt) => { $(id).className = "stBadge" + (ok ? " ok" : ""); $(id).textContent = txt; };
  // --- Cloudflare ---
  let cfPct = null, stale = false, full = false, cfEnd = 0;
  if (d && d.attendues) {
    cfPct = d.presentes / d.attendues; full = d.reste === 0;
    stale = !d.dernierPassage || now - d.dernierPassage > 25 * 60e3;
    const passes = Math.ceil(d.reste / (d.imagesParPassage || 40));
    cfEnd = full ? 0 : (d.prochainPassage || now) + Math.max(0, passes - 1) * d.cadenceMin * 60e3 + 60e3;
    badge("stCfBadge", full, full ? "COMPLET" : "PAS COMPLET");
    $("stCfBar").style.width = (cfPct * 100).toFixed(1) + "%";
    $("stCfNum").textContent = `${d.presentes} / ${d.attendues} images des 24 h enregistrées (${pct(d.presentes, d.attendues)})`;
    const H = d.heures || [];
    $("stHours").innerHTML = H.map(([h, ok, want]) =>
      `<u class="${ok >= want ? "ok" : ok ? "part" : ""}" title="${hm(h)} – ${hm(h + 3600e3)} : ${ok} / ${want} images"></u>`).join("");
    $("stH0").textContent = H.length ? dayHm(H[0][0]) : ""; $("stH1").textContent = H.length ? hm(H[H.length - 1][0] + 3600e3) : "";
    const hoursOk = H.filter(h => h[1] >= h[2]).length;
    const layers = Object.entries(d.parCouche || {}).map(([k, L]) => typeof L === "number" ? `${L} ${LAYER_FR[k] || k}` :
      `${L.images} ${LAYER_FR[k] || k}${L.octets ? " · " + mo(L.octets) : ""}`).join("<br>");
    const upToDate = d.plusRecente && d.derniereEumetsat && d.plusRecente >= d.derniereEumetsat;
    $("stCfTab").innerHTML = rows([
      ["État", full ? "✅ complet" : `⏳ pas complet · ${pct(d.presentes, d.attendues)}`],
      ["Heures complètes", `${hoursOk} / ${H.length}`],
      ["Images stockées", `${d.stockees} (dont ${d.presentes} dans les 24 h)`],
      ["Restent à télécharger", full ? "aucune" : `${d.reste} images${d.resteOctets ? ` · environ ${mo(d.resteOctets)}` : ""}`],
      !full && ["Complet dans", `environ ${dur(cfEnd - now)} (vers ${hm(cfEnd)})`],
      ["Vitesse du collecteur", `jusqu'à ${d.imagesParPassage || 40} images toutes les ${d.cadenceMin} min`],
      ["Stockage utilisé", d.octets ? `${mo(d.octets)} / ${mo(d.limiteStockage)} gratuits (${(d.octets / d.limiteStockage * 100).toFixed(1)} %)` : "?"],
      d.tailleMoyenne && ["Taille moyenne d'une image", `${Math.round(d.tailleMoyenne / 1e3)} Ko`],
      layers && ["Par type", layers],
      d.jour && ["Téléchargé aujourd'hui par Cloudflare", `${d.jour.images} images · ${mo(d.jour.octets)}`],
      d.total && ["Téléchargé au total", `${d.total.images} images · ${mo(d.total.octets)}<br>depuis le ${new Date(d.total.depuis).toLocaleDateString("fr-FR")} ${hm(d.total.depuis)}`],
      d.plusRecente && ["Dernière image enregistrée", `${hm(d.plusRecente)} (il y a ${ago(d.plusRecente)})`],
      d.derniereEumetsat && ["Dernière image publiée par EUMETSAT", `${hm(d.derniereEumetsat)} · ${upToDate ? "✅ à jour" : "⏳ en cours"}`],
      d.delaiMoyen && ["Délai prise de vue → disponible", `environ ${Math.round(d.delaiMoyen / 60e3)} min`],
      d.plusAncienne && ["Plus ancienne gardée", `${dayHm(d.plusAncienne)} (effacée après ${d.conservationH || 26} h)`],
      ["Dernier passage du collecteur", d.dernierPassage ? `il y a ${ago(d.dernierPassage)}` +
        (d.passage ? `<br>+${d.passage.images} images · ${mo(d.passage.octets)} en ${dur(d.passage.dureeMs)}` : "") : "jamais"],
      d.prochainPassage && ["Prochain passage", `dans ${dur(Math.max(0, d.prochainPassage - now))} (${hm(d.prochainPassage)})`],
      ["Pas encore publiées par EUMETSAT", d.enAttente || 0],
      ["Introuvables chez EUMETSAT", d.echecs ? `${d.echecs}<br>jamais publiées par EUMETSAT ; la nuit, le site<br>utilise alors l'infrarouge seul` : 0],
      ["Écritures aujourd'hui", `${d.ecrituresJour} / ${d.limiteEcrituresJour} gratuites (plafond ${d.plafondEcritures || 900})`],
    ]);
  } else {
    badge("stCfBadge", false, "");
    $("stCfBar").style.width = "0";
    $("stCfNum").textContent = ST.err ? "État indisponible pour le moment" : d ? "Aucune image enregistrée pour l'instant" : "Chargement…";
    $("stHours").innerHTML = ""; $("stCfTab").innerHTML = "";
  }
  // --- Appareil ---
  const avg = NET.files >= 5 ? NET.bytes / NET.files : d && d.tailleMoyenne || 150e3;
  const left = dev ? dev.n - dev.done : 0, devFull = dev && left === 0, speed = netSpeed();
  if (dev) {
    badge("stDevBadge", devFull, devFull ? "COMPLET" : "PAS COMPLET");
    $("stDevBar").style.width = (dev.n ? dev.done / dev.n * 100 : 100).toFixed(1) + "%";
    $("stDevNum").textContent = `${dev.done} / ${dev.n} fichiers des 24 h reçus (${pct(dev.done, dev.n)})`;
    const e = PREP.on && PREP.eta > 0 && PREP.eta < 3600 ? PREP.eta * 1000 : 0;
    const src = NET.src, srcTxt = [src.kv && `${src.kv} du stock Cloudflare`, src.cache && `${src.cache} du cache Cloudflare`,
      src.agences && `${src.agences} des agences (via Cloudflare)`, src.direct && `${src.direct} d'autres sources (photos)`].filter(Boolean).join("<br>");
    $("stDevTab").innerHTML = rows([
      ["État", devFull ? "✅ complet : lecture immédiate" : `⏳ pas complet · ${pct(dev.done, dev.n)}`],
      dev.frN ? ["dont France HD", `${dev.frDone} / ${dev.frN} (${pct(dev.frDone, dev.frN)})`] : ["France HD", "pas dans la vue actuelle"],
      ["Restent à recevoir", devFull ? "aucun" : `${left} fichiers · environ ${mo(left * avg)}`],
      !devFull && ["Temps pour tout recevoir", speed > 0 ? `environ ${dur(left * avg / speed * 1000)}` : "démarre avec le bouton lecture ▶"],
      e ? ["Lecture possible dans", dur(e)] : null,
      ["Vitesse de réception", speed > 0 ? `${mo(speed)}/s` : "en pause (rien à recevoir en ce moment)"],
      ["Reçu pendant cette visite", `${NET.files} fichiers · ${mo(NET.bytes)}`],
      srcTxt && ["Provenance (cette visite)", srcTxt],
      ["Réserve de l'appareil", `${cachedUrls.size + [...fetchedUrls].filter(u => !cachedUrls.has(u)).length} fichiers` +
        (ST.usage ? ` · ${mo(ST.usage)}` : "") + "<br>gardés 26 h, pour relire sans retélécharger"],
    ]);
  }
  stIndicators(avg, cfPct);
  // --- Verdict ---
  let cls, title, sub;
  if (devFull) { cls = "ok"; title = "Vidéo prête : lecture immédiate"; sub = "Toutes les images des 24 h de cette vue sont déjà sur votre appareil."; }
  else if (d && d.attendues && stale) { cls = "bad"; title = "Le collecteur Cloudflare est en retard";
    sub = `Dernier passage il y a ${ago(d.dernierPassage)}. Les images manquantes seront demandées directement à EUMETSAT, plus lentement.`; }
  else if (cfPct !== null && full) { cls = "ok"; title = "Stock Cloudflare complet : la vidéo France se chargera vite";
    sub = `${left} fichiers (environ ${mo(left * avg)}) à recevoir sur votre appareil au lancement` +
      (FR.on ? "." : ". Hors de France, une partie vient des agences : un peu plus long."); }
  else if (cfPct !== null) { cls = "mid"; title = `Stock Cloudflare pas complet : ${pct(d.presentes, d.attendues)}`;
    sub = `Complet vers ${hm(cfEnd)}. En attendant, les images manquantes viennent d'EUMETSAT, plus lentement.`; }
  else { cls = "mid"; title = ST.err ? "État de Cloudflare indisponible" : "Vérification…"; sub = left ? `${left} fichiers à recevoir sur votre appareil.` : ""; }
  $("stVerdict").className = cls; $("stTitle").textContent = title; $("stSub").textContent = sub;
}
$("bStore").onclick = () => stMenu(!$("store").classList.contains("open"));
$("hdFr").onclick = e => { e.stopPropagation(); stMenu(true, "stIndFr"); };
$("hd").onclick = e => { e.stopPropagation(); stMenu(true, "stIndHd"); };

/* --- Photos du jour : menu et bandeau --- */
function renderPhotos() {
  $("phList").innerHTML = [`<button class="ph${PH.cur ? "" : " on"}" data-id=""><b>Vidéo en direct</b><span class="a">●</span>` +
    `<span class="r">Meteosat · une image toutes les 10 min</span></button>`,
    ...PHOTOS.map(p => {
      const d = PH.latest[p.id];
      return (p.night && !PHOTOS[PHOTOS.indexOf(p) - 1].night ? `<h4>Nuit · lumières des villes</h4>` : "") +
        `<button class="ph${PH.cur === p ? " on" : ""}" data-id="${p.id}"${d === "" ? " disabled" : ""}><b>${p.name}</b>` +
        `<span class="a">${d === undefined ? "…" : d ? (p.night ? "nuit du " + nightFr(d) : dayFr(d)) : "indisponible"}</span>` +
        `<span class="r">${p.res} par pixel · passage ${p.pass}${p.night ? " · vraie photo de nuit, noir et blanc" : ""}</span></button>`;
    })].join("");
}
function phMenu(open) {
  $("photos").classList.toggle("open", open);
  if (open) { $("sats").classList.remove("open"); $("bSats").classList.remove("on"); stMenu(false); PHOTOS.forEach(phProbe); renderPhotos(); }
  phBarUpdate();
}
function phBarUpdate() {
  const p = PH.cur;
  $("phBar").classList.toggle("show", !!p);
  $("bPhoto").classList.toggle("on", !!p || $("photos").classList.contains("open"));
  if (!p) return;
  $("phTxt").innerHTML = `<b>${p.name}</b> <span>${p.night ? "nuit du " + nightFr(PH.date) : dayFr(PH.date)}` +
    ` · passage ${p.pass} · ${p.res}/pixel</span>`;
  $("phNext").disabled = PH.date >= PH.latest[p.id];
}
// Cadrage de toute la France métropolitaine, dans l'espace libre entre les boutons du haut et la barre du bas
let frFitCache = null;
function frFit(fresh) {
  if (frFitCache && !fresh && frFitCache.W === view.W && frFitCache.H === view.H) return frFitCache;
  const top = $("tools").getBoundingClientRect().bottom + 8, bot = $("bar").getBoundingClientRect().top - (MOBILE || view.W < 640 ? 64 : 48);
  const m0 = merc(41.3 * DEG), m1 = merc(51.15 * DEG);
  const k = Math.min(view.W * 0.94 / (15.2 * DEG), Math.max(100, bot - top) * 0.96 / (m1 - m0));
  return frFitCache = { W: view.W, H: view.H, k, lon: 2.4 * DEG, lat: imerc((m0 + m1) / 2 + ((top + bot) / 2 - view.H / 2) / k) };
}
// Mode « France » : la carte reste sur la France et seules ses images HD sont téléchargées
function setFranceOnly(on) {
  state.frOnly = on;
  if (on) {
    const fit = frFit(true);
    setMode("flat", false);
    view.k = fit.k; view.lon = fit.lon; view.lat = fit.lat;
  }
  PREP.key = "";
  onViewChange(); planDetail();
}
async function phSelect(id) {
  phMenu(false);
  const p = PHOTOS.find(x => x.id === id);
  if (!p) { PH.cur = PH.date = null; }
  else {
    const d = PH.latest[p.id] ?? await phProbe(p);
    if (!d) return;
    PH.cur = p; PH.date = d;
    // cadrer toute la France métropolitaine (sauf si on regarde déjà de plus près)
    const fit = frFit(true);
    if (!(view.mode === "flat" && inPhotoBox(view.lat, view.lon) && view.k >= fit.k * 0.9)) {
      setMode("flat", false);
      view.k = fit.k; view.lon = fit.lon; view.lat = fit.lat;
    }
  }
  orthoSlots.splice(0).forEach(freeOrtho);
  renderPhotos(); phBarUpdate(); onViewChange(); updateHd();
}
function phDay(dir) {
  if (!PH.cur) return;
  const d = ymd(Date.parse(PH.date + "T12:00:00Z") + dir * 864e5);
  if (d > PH.latest[PH.cur.id] || d < ymd(Date.now() - 365 * 864e5)) return;
  PH.date = d; phBarUpdate(); onViewChange();
}
$("bPhoto").onclick = () => phMenu(!$("photos").classList.contains("open"));
$("phList").onclick = e => { const b = e.target.closest(".ph"); if (b && !b.disabled) phSelect(b.dataset.id); };
$("phPrev").onclick = () => phDay(-1);
$("phNext").onclick = () => phDay(1);
$("phLive").onclick = () => phSelect("");
$("bHelp").onclick = () => $("help").classList.add("open");
$("hClose").onclick = () => $("help").classList.remove("open");
$("help").onclick = e => { if (e.target.id === "help") $("help").classList.remove("open"); };
document.addEventListener("keydown", e => {
  if (e.code === "Space") { e.preventDefault(); $("play").click(); }
  if (e.code === "Escape") { $("help").classList.remove("open"); if ($("store").classList.contains("open")) stMenu(false); else if ($("photos").classList.contains("open")) phMenu(false); else if (PH.cur) phSelect(""); }
  if (PH.cur && (e.code === "ArrowLeft" || e.code === "ArrowRight")) phDay(e.code === "ArrowLeft" ? -1 : 1);
});

/* --- Souris / tactile --- */
const pointers = new Map();
let pinch = null, lastTap = { t: 0, x: 0, y: 0 }, moved = 0;
function pan(dx, dy) {
  if (view.mode === "globe") {
    const s = globeScale();
    view.lon -= dx / s / Math.max(0.35, Math.cos(view.lat));
    view.lat += dy / s;
  } else {
    view.lon -= dx / view.k;
    view.lat = imerc(merc(view.lat) + dy / view.k);
  }
}
function zoomAt(factor, cx, cy) {
  if (view.mode === "globe") {
    const before = unproject(cx, cy, basis());
    view.alt /= factor; clampView();
    const after = unproject(cx, cy, basis());
    if (before && after) {      // garde le point sous le doigt / la souris à peu près immobile
      view.lon += before[1] - after[1];
      view.lat += before[0] - after[0];
    }
    // Au-dessus de la France, en zoomant plus loin que les satellites, le globe devient une carte
    // (même endroit, même échelle) pour continuer jusqu'aux photos aériennes
    if (factor > 1 && globeScale() > AUTO_FLAT && inOrtho(view.lat, view.lon)) {
      clampView();
      view.k = globeScale() * Math.cos(view.lat);
      setMode("flat", true);
    }
  } else {
    const lon0 = view.lon + (cx - view.W / 2) / view.k, my0 = merc(view.lat) - (cy - view.H / 2) / view.k;
    view.k *= factor; clampView();
    view.lon = lon0 - (cx - view.W / 2) / view.k;
    view.lat = imerc(my0 + (cy - view.H / 2) / view.k);
    if (view.auto && factor < 1 && groundScale() < AUTO_FLAT * 0.9) {   // en dézoomant, on retrouve le globe
      view.alt = (view.H / 2) / (TAN_HALF * groundScale());
      setMode("globe", false);
    }
  }
  onViewChange();
}
function setMode(m, auto) {
  view.mode = m; view.auto = auto;
  $("modes").querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.mode === (state.frOnly ? "france" : m)));
  dirty = overlayDirty = true;
}
glc.addEventListener("pointerdown", e => {
  glc.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
  glc.classList.add("drag"); moved = 0;
  $("sats").classList.remove("open"); $("bSats").classList.remove("on");
  if ($("photos").classList.contains("open")) phMenu(false);
  if ($("store").classList.contains("open")) stMenu(false);
});
glc.addEventListener("pointermove", e => {
  if (!pointers.has(e.pointerId)) return;
  const prev = pointers.get(e.pointerId);
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
  if (pointers.size === 1) {
    moved += Math.abs(e.clientX - prev[0]) + Math.abs(e.clientY - prev[1]);
    pan(e.clientX - prev[0], e.clientY - prev[1]); onViewChange();
  } else if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (pinch) zoomAt(d / pinch, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    pinch = d; moved = 99;
  }
});
function endPointer(e) {
  pointers.delete(e.pointerId); pinch = null;
  if (!pointers.size) glc.classList.remove("drag");
  if (e.type === "pointerup" && e.pointerType !== "mouse" && moved < 10) {   // double tape = zoom
    const now = performance.now();
    if (now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40) {
      zoomAt(2, e.clientX, e.clientY); lastTap.t = 0;
    } else lastTap = { t: now, x: e.clientX, y: e.clientY };
  }
  schedulePlan(150);
}
glc.addEventListener("pointerup", endPointer);
glc.addEventListener("pointercancel", endPointer);
glc.addEventListener("wheel", e => { e.preventDefault(); zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY); }, { passive: false });
glc.addEventListener("dblclick", e => zoomAt(2, e.clientX, e.clientY));

let firstResize = true;
function resize() {
  view.dpr = Math.min(window.devicePixelRatio || 1, 2);
  view.W = innerWidth; view.H = innerHeight;
  for (const c of [glc, ov]) { c.width = Math.round(view.W * view.dpr); c.height = Math.round(view.H * view.dpr); }
  if (firstResize) { view.alt = fitAlt(); view.k = kMin(); firstResize = false; }
  onViewChange();
}
addEventListener("resize", resize);

/* =====================================================================
   ISS
   ===================================================================== */
const ISS_API = "https://api.wheretheiss.at/v1/satellites/25544";
async function issUpdate() {
  if (!state.iss) return;
  try {
    const d = await (await fetch(ISS_API)).json();
    iss.pos = [d.latitude, d.longitude];
    iss.info = `${Math.round(d.altitude)} km · ${Math.round(d.velocity).toLocaleString("fr-FR")} km/h`;
    overlayDirty = true;
    if (Date.now() - iss.trackTime > 10 * 60e3) {
      iss.trackTime = Date.now();
      const now = Math.floor(Date.now() / 1000), ts = [];
      for (let m = -40; m <= 50; m += 5) ts.push(now + m * 60);
      const pts = [];
      for (const chunk of [ts.slice(0, 10), ts.slice(10)]) {
        const r = await fetch(`${ISS_API}/positions?timestamps=${chunk.join(",")}`);
        for (const p of await r.json()) pts.push([p.latitude, p.longitude]);
      }
      iss.track = [];
      for (let i = 0; i < pts.length - 1; i++) {
        let [a0, o0] = pts[i], [a1, o1] = pts[i + 1];
        if (o1 - o0 > 180) o1 -= 360; else if (o0 - o1 > 180) o1 += 360;
        for (let j = 0; j < 8; j++) iss.track.push([a0 + (a1 - a0) * j / 8, o0 + (o1 - o0) * j / 8]);
      }
      overlayDirty = true;
    }
  } catch (e) { /* on réessaiera */ }
}

/* =====================================================================
   Boucle principale (avec résolution adaptative si l'appareil peine)
   ===================================================================== */
let lastFrame = performance.now(), lastClock = 0, slow = 0, fast = 0, slowFor = 0;

/* --- Préparation de la vidéo : quand on lance la lecture, toutes les images des 24 h nécessaires à la vue
   (images de base, images détail de la zone regardée, France en très haute définition) sont d'abord
   téléchargées dans la réserve de l'appareil, avec la progression affichée. La lecture démarre ensuite,
   et peut aller très vite sans jamais attendre ni montrer d'image floue. Si l'on zoome ou se déplace
   pendant la lecture, les nouvelles images sont préparées de la même façon. --- */
const PREP_CONC = MOBILE ? 8 : 12;
const PREP = { on: false, wait: false, key: "", list: [], listT: [], byT: new Map(), fails: new Map(), busy: new Set(),
  total: 0, done: 0, pct: 1, last: 0, hist: [], eta: -1, since: 0 };
const prepDone = u => fetchedUrls.has(u) || cachedUrls.has(u) || (PREP.fails.get(u)?.n || 0) >= 3;
function prepKey() {
  return [state.start, state.end, baseLevel(), FR.on, ...SATS.map(s => `${s.id}${s.err ? "x" : ""}${s.vis === false ? "h" : ""}${s.times.length}` +
    (state.detSats.includes(s) ? (s.detNext || s.det || {}).key : ""))].join("|");
}
function prepBuild() {
  const byT = new Map(), level = baseLevel();
  const add = (t, urls) => {
    if (t < state.start - 600e3 || t > state.end) return;
    let a = byT.get(t); if (!a) byT.set(t, a = []);
    for (const u of urls) if (u) a.push(absUrl(u));
  };
  for (const s of SATS) {
    if (s.err || s.vis === false || !s.times.length) continue;
    const d = state.detSats.includes(s) && (s.detNext || s.det);
    for (const t of s.times) { add(t, baseUrls(s, t, level)); if (d) add(t, detailUrls(s, d, t)); }
  }
  if (FR.on) for (const t of MTG.times) add(t, frUrls(t));
  PREP.byT = byT;
  // ordre : à partir de l'instant lu jusqu'au présent, puis le début des 24 h
  const from = state.t - 1200e3, times = [...byT.keys()].sort((a, b) => (a < from) - (b < from) || a - b);
  PREP.list = times.flatMap(t => byT.get(t));
  PREP.listT = times.flatMap(t => byT.get(t).map(() => t));
}
function prepPump() {
  if (!PREP.on || !state.end) return;
  const key = prepKey();
  if (key !== PREP.key) { PREP.key = key; prepBuild(); }
  let done = 0;
  const now = performance.now(), todo = [];
  for (const u of PREP.list) {
    if (prepDone(u)) { done++; continue; }
    if (PREP.busy.has(u) || (PREP.fails.get(u)?.at || 0) > now) continue;
    if (todo.length < PREP_CONC) todo.push(u);
  }
  if (done > PREP.done || PREP.list.length !== PREP.total) PREP.last = now;
  PREP.total = PREP.list.length; PREP.done = done;
  PREP.pct = PREP.total ? done / PREP.total : 1;
  // Débit mesuré (fichiers par seconde, sur les 30 dernières secondes)
  const H = PREP.hist;
  if (!H.length || now - H[H.length - 1].at > 500) H.push({ at: now, done });
  while (H.length > 2 && now - H[1].at > 30e3) H.shift();
  const rate = H.length > 1 && now - H[0].at > 3000 ? (done - H[0].done) / ((now - H[0].at) / 1000) : 0;
  // Attente nécessaire pour que la lecture, une fois lancée, ne rattrape jamais le téléchargement
  // (avec une marge : on suppose le débit 30 % plus faible que mesuré)
  let missing = 0, wait = 0;
  const v = state.speed * 60e3;
  for (let i = 0; i < PREP.list.length; i++) {
    if (prepDone(PREP.list[i])) continue;
    missing++;
    const t = PREP.listT[i];
    if (t < state.t - 1200e3) continue;                // début des 24 h : la lecture s'arrête au présent
    const playAt = Math.max(0, t - state.t) / v;
    wait = Math.max(wait, rate > 0 ? (missing - 0.7 * rate * playAt) / rate : Infinity);
  }
  PREP.eta = done >= PREP.total ? 0 : rate > 0 && now - PREP.since > 8000 ? wait : -1;
  // prête : tout est là, ou le reste arrivera à temps ; ou plus aucun progrès depuis 40 s (source en panne)
  if (PREP.wait && (done >= PREP.total || (PREP.eta >= 0 && PREP.eta <= 0) || now - PREP.last > 40e3)) PREP.wait = false;
  for (const u of todo) {
    if (PREP.busy.size >= PREP_CONC) break;
    PREP.busy.add(u);
    fetchBlob(u, 1).catch(() => {
      const f = PREP.fails.get(u) || { n: 0 };
      f.n++; f.at = performance.now() + 15e3; PREP.fails.set(u, f);
    }).finally(() => { PREP.busy.delete(u); prepPump(); updateLoaded(); });
  }
  if (!prepPump.timer && done < PREP.total) prepPump.timer = setTimeout(() => { prepPump.timer = null; prepPump(); }, 3000);
}
function prepStart() {
  PREP.on = true; PREP.key = ""; PREP.last = PREP.since = performance.now(); PREP.hist = [];
  prepPump();
  PREP.wait = PREP.pct < 1;
  updateLoaded();
}

// Avance déjà chargée devant la lecture (en temps des images), pour les satellites à l'écran.
// withDetail : compter aussi les images détail (netteté) de la zone regardée.
function readyAhead(withDetail) {
  let ahead = Infinity;
  for (const s of SATS) {
    if (s.err || s.vis === false || !s.imgs.size) continue;
    const d = withDetail && state.detSats.includes(s) && (s.det || s.detNext);
    const fr = withDetail && FR.on && s === MTG;
    let reach = state.t, blocked = false;
    for (const t of s.times) {
      if (t <= state.t) continue;
      if (t > state.end) break;
      const img = s.imgs.get(t);
      if (!img || !img.tex) {
        if (img && (img.fails || 0) >= 2) continue;
        blocked = true; break;
      }
      if (d) {
        const r = d.imgs.get(t);
        if (!(r && r.tex) && !(r && r.failed >= 2)) { blocked = true; break; }
      }
      if (fr && !FR.imgs.get(t)?.tex && !frRawDead(t) && !FR.imgs.get(t)?.failed) { blocked = true; break; }
      reach = t;
    }
    if (blocked) ahead = Math.min(ahead, reach - state.t);
  }
  return ahead;
}

// Vitesse de lecture adaptée au chargement : au lieu de s'arrêter net puis repartir (saccades), la lecture
// ralentit en douceur quand les images suivantes tardent, et reprend sa vitesse dès qu'elles arrivent.
function playbackRate(dt) {
  const span = state.speed * 60e3;                       // temps des images parcouru en 1 seconde
  const full = readyAhead(true) / span;                  // secondes de lecture prêtes, netteté comprise
  let ahead = full;
  // à grande vitesse, la fenêtre d'images gardées en mémoire couvre moins de secondes : on se contente de moins d'avance
  const need = Math.min(2, Math.max(0.3, (PROFILE.window - 3) * 600e3 / span * 0.5));
  // la netteté passe avant tout : on ne montre jamais une étape sans son image détaillée ; si elle tarde
  // (connexion lente), la lecture ralentit puis attend, au lieu d'afficher une image floue
  if (full < Math.min(0.6, need)) slowFor += dt; else slowFor = 0;
  if (slowFor > 45) ahead = readyAhead(false) / span;    // source en panne : on finit par avancer quand même
  const target = clamp((ahead - 0.15) / need, 0, 1);
  state.rate += (target - state.rate) * Math.min(1, dt * (target < state.rate ? 6 : 1.5));
  if (target === 0 && state.rate < 0.02) state.rate = 0;
  state.buffering = state.rate < 0.05 && target === 0;
  return state.rate;
}

function frame(now) {
  const dtMs = now - lastFrame, dt = Math.min(0.1, dtMs / 1000);
  lastFrame = now; lastRaf = performance.now();
  releaseUpload();
  if (state.playing && state.end && PREP.wait) state.buffering = false;
  else if (state.playing && state.end) {
    {
      const before = state.t;
      state.t += dt * state.speed * 60e3 * playbackRate(dt);
      if (state.t >= state.end) setLive(true);        // arrivé au présent : on reste sur la dernière image
      if (streaming() && Math.floor(before / 120e3) !== Math.floor(state.t / 120e3)) reconcile();
    }
    dirty = true;
    if (!document.hidden) {
      if (dtMs > 30) { slow++; fast = 0; } else if (dtMs < 19) { fast++; slow = 0; }
      if (slow > 90 && view.scale > 0.75) { view.scale = Math.max(0.75, view.scale * 0.9); slow = 0; }
      if (fast > 120 && view.scale < 1) { view.scale = Math.min(1, view.scale / 0.9); fast = 0; }
    }
  } else state.buffering = false;
  if (dirty) { draw(); dirty = false; }
  if (overlayDirty) { drawOverlay(); overlayDirty = false; }
  if (now - lastClock > 250) { renderClock(); lastClock = now; }
  requestAnimationFrame(frame);
}

/* =====================================================================
   Démarrage
   ===================================================================== */
resize();
setPlaying(true);
requestAnimationFrame(frame);
state.intro = true;
refreshTimes().then(() => { state.intro = false; schedulePlan(0); }).finally(schedulePoll);
setInterval(renderSats, 30e3);
issUpdate();
setInterval(issUpdate, 5000);

// (plus de Terre de fond « Blue Marble » : on ne montre que ce que les satellites voient)

fetch("lib/countries-50m.json").then(r => r.json()).then(world => { borders = parseBorders(world); overlayDirty = true; phMask(world); }).catch(() => {});
