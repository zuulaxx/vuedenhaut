# Vue d'en haut

La Terre en direct vue de l'espace, avec un zoom très fin sur la France.
Le site marche sur ordinateur, tablette et téléphone.

**Site en ligne : Worker Cloudflare `vuedenhaut` (adresse en `workers.dev`)**

## Ce que montre le site

- **Le globe en direct**, assemblé à partir de 5 satellites géostationnaires : Meteosat (EUMETSAT), GOES-18/19, Meteosat-9 et Himawari-9. Les trois derniers passent par le relais CIRA.
- **La France en haute définition** à partir des canaux Meteosat : 500 m par pixel le jour, environ 1 à 2 km la nuit.
- **Le menu Photos** avec les photos du jour de MODIS (Aqua, Terra), VIIRS (NOAA-20, NOAA-21) et Sentinel-2. Elles viennent de NASA GIBS et ne couvrent que la France.

## Organisation

| Chemin | Rôle |
| --- | --- |
| `public/index.html` | page, styles et interface |
| `public/app.js` | tout le moteur : chargement des images et rendu WebGL2 |
| `public/lib/` | contours des pays (TopoJSON) et bibliothèque `topojson-client` |
| `src/index.js` | Worker : aiguillage des adresses et lancement du collecteur toutes les 10 min |
| `src/eum.js`, `src/slider.js` | relais des images EUMETSAT et CIRA, avec cache Cloudflare |
| `src/collect.js`, `src/france.js` | collecteur : garde les images France HD des dernières 24 h prêtes dans Cloudflare KV |
| `wrangler.toml` | configuration du Worker `vuedenhaut` (site, stockage KV, lancement toutes les 10 min) |

Il n'y a aucune étape de build : les fichiers de `public/` sont publiés tels quels.

## Publication

Le Worker Cloudflare `vuedenhaut` est relié à ce dépôt GitHub (Workers Builds) : chaque `git push` sur `main` republie le site. Il n'y a pas d'étape de build : les fichiers de `public/` sont publiés tels quels.

## Tester sur sa machine

```
npx --yes wrangler@4 dev --port 8790 --test-scheduled
```

Ouvrir ensuite http://localhost:8790. Pour lancer le collecteur à la main, ouvrir http://localhost:8790/__scheduled.
