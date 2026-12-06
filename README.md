# Vue d'en haut

La Terre en direct vue de l'espace, avec un zoom très fin sur la France.
Le site marche sur ordinateur, tablette et téléphone.

**Site en ligne : https://vuedenhaut.pages.dev**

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
| `functions/slider/[[path]].js` | Pages Function qui relaie les images du CIRA, avec cache Cloudflare |
| `wrangler.toml` | configuration Cloudflare Pages (projet `vuedenhaut`, dossier publié `public`) |

Il n'y a aucune étape de build : les fichiers de `public/` sont publiés tels quels.

## Publication

Le projet Cloudflare Pages `vuedenhaut` est relié à ce dépôt GitHub :

- chaque `git push` sur `main` republie le site en production ;
- les autres branches obtiennent une adresse de prévisualisation.

Il n'y a pas de commande de build : le dossier publié est `public`.

## Tester sur sa machine

```
npx --yes wrangler@4 pages dev --port 8790
```

Ouvrir ensuite http://localhost:8790. Cette commande lance aussi le relais `functions/`.
