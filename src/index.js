// Worker Vue d'en haut : sert le site (dossier public/), les relais d'images et, toutes les 10 minutes,
// le collecteur qui garde les images France HD prêtes dans Cloudflare KV.
// Les fichiers de public/ sont servis directement par Cloudflare ; seules les autres adresses arrivent ici.

import { wms } from "./eum.js";
import { slider } from "./slider.js";
import { collect, status } from "./collect.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url), wait = p => ctx.waitUntil(p);
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Méthode refusée", { status: 405 });
    if (url.pathname === "/eum/wms") return wms(request, env, wait);
    if (url.pathname.startsWith("/slider/")) return slider(request, url.pathname.slice(8), wait);
    if (url.pathname === "/etat-collecte") return status(env);
    return new Response("Introuvable", { status: 404 });
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(collect(env));
  },
};
