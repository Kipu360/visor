# Visor: capas vectoriales públicas del Perú

Página estática que muestra las capas del catálogo Portolan de Kipu360: cada capa se bajó de la fuente oficial de su institución y se publicó como GeoParquet y PMTiles.

- Visor: https://kipu360.github.io/visor/
- Catálogo (STAC): https://huggingface.co/buckets/Kipu360/pmtiles/resolve/catalog.json

El visor no tiene ninguna capa escrita a mano: lee `catalog.json` al abrir, así que una capa nueva del catálogo aparece sola. Usa MapLibre GL, PMTiles y el mapa base de OpenFreeMap (datos de OpenStreetMap).

Este repo solo publica la página. Se actualiza desde el repo de trabajo del proyecto; no editar aquí.
