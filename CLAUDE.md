# Notes pour Claude

## Communication
- L'utilisateur écrit en français : réponds en français, simplement.

## Déploiement
- Un seul Worker Cloudflare `vuedenhaut` (configuration `wrangler.toml`), relié à GitHub `zuulaxx/vuedenhaut` par Workers Builds. Il remplace l'ancien projet Pages.
  - Il sert le site : le dossier `public/`, publié tel quel, sans build.
  - Il porte les relais d'images (`src/`).
  - Il lance toutes les 10 min le collecteur des images France.
- Adresse : https://vuedenhaut.zuulaxx.workers.dev (l'ancien `vuedenhaut.pages.dev` est supprimé).
- **Publier = pousser sur `main`.** Cloudflare redéploie tout seul.
- Reste sur l'offre **gratuite** de Cloudflare, sans carte : aucune fonction payante.
- Ne touche jamais aux autres projets Cloudflare de l'utilisateur (`carbuzen`, `leveretcoucherdusoleil`).
- Les anciens projets se suppriment, sans site de redirection.
- Ne mets jamais l'adresse e-mail de l'utilisateur dans le code, les commits ou un service extérieur.

## Architecture (public/app.js)
- WebGL2. Passe principale `FS` dans un FBO, puis passe `FS_POST` : netteté, couleurs, superposition des tuiles sol ou photo.
- Unités de texture :
  - 15 = flow, ne jamais la réaffecter ;
  - 10–13 = détail ;
  - 14 = carte de base ;
  - 0–9 = satellites ;
  - dans la passe post : 0 = image FBO, 1–2 = ortho, 3 = masque France.
- Couche France HD :
  - emprise [-5.6, 41.2, 10.0, 51.3], 2600×2434 px ;
  - filtre guidé sur GPU (`GF_*`) : le canal 500 m (vis06_hrfi, ou ir105_hrfi la nuit) guide l'image couleur `rgb_geocolour`.
- Couches EUMETSAT en WMS (`view.eumetsat.int/geoserver`).
- GOES, Meteosat-9 et Himawari passent par `/slider/` (`src/slider.js`, relais CIRA).
- Photos du jour, France seulement : WMTS NASA GIBS (MODIS, VIIRS, HLS_S30 pour Sentinel-2). Pour Sentinel-2, `phTile` assemble une composition sans nuages par tuile.

## Pré-chargement France (collecteur)
- `src/collect.js` est lancé toutes les 10 min par le Worker. Il enregistre dans Cloudflare KV (lien `FRKV`, effacement automatique après 26 h) les images France HD des dernières 24 h.
- Son état est visible à l'adresse `/etat-collecte` (JSON). Le panneau « Stockage » du site (`stMenu`/`stRender` dans app.js) l'affiche, avec ce qui est déjà sur l'appareil.
- `src/eum.js` (relais `/eum/wms`) lit KV avant d'aller chez EUMETSAT (en-tête `X-Source: kv`).
- Les adresses viennent de `src/france.js`, qui doit rester identique à `frUrls()` dans app.js.
- Offre gratuite, sans carte : 1 000 écritures KV par jour (garde-fou à 900) et 100 000 lectures par jour.

## Tester
- `npx --yes wrangler@4 dev --port 8790 --test-scheduled --persist-to .wrangler/state` (configuration `dev` dans `.claude/launch.json`).
- Pour lancer le collecteur : appeler `/__scheduled`.
- Vérifier sur ordinateur et sur téléphone (375×812), de jour comme de nuit.
