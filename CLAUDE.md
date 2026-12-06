# Notes pour Claude

## Communication
- L'utilisateur écrit en français : réponds en français, simplement.

## Déploiement
- Site : https://vuedenhaut.pages.dev, projet Cloudflare Pages `vuedenhaut`, relié à GitHub `zuulaxx/vuedenhaut`.
- **Publier = pousser sur `main`.** Cloudflare reconstruit tout seul, sans commande de build, avec `public/` comme dossier publié.
- Les autres branches donnent des aperçus en `*.vuedenhaut.pages.dev`.
- Reste sur l'offre **gratuite** de Cloudflare : aucune fonction payante.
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
- GOES, Meteosat-9 et Himawari passent par `functions/slider` (relais CIRA).
- Photos du jour, France seulement : WMTS NASA GIBS (MODIS, VIIRS, HLS_S30 pour Sentinel-2). Pour Sentinel-2, `phTile` assemble une composition sans nuages par tuile.

## Tester
- `npx --yes wrangler@4 pages dev --port 8790` (configuration `pages-dev` dans `.claude/launch.json`).
- Vérifier sur ordinateur et sur téléphone (375×812), de jour comme de nuit.
