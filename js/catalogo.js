// Lee el catálogo STAC publicado. No toca la página ni el mapa: devuelve datos.
import { CATALOGO } from "./config.js";

export const segura = u => /^https:\/\//.test(u); // solo enlaces https salen del catálogo
const resolver = (href, desde) => new URL(href, desde).href;
const caja4 = b => !b ? null : b.length >= 6 ? [b[0], b[1], b[3], b[4]] : b.slice(0, 4); // bbox STAC 2D o 3D
// El primer archivo de ese tipo que no sea del índice de cruces (rol `index`, docs/indice-cruces.md).
const asset = (c, tipo) => Object.values(c.assets || {}).find(a => a.type === tipo && !(a.roles || []).includes("index"));

async function json(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} respondió ${r.status}`);
  return r.json();
}

// Tipo de geometría según el estilo de la colección: "punto", "linea" o "poligono" (para las muestras de la leyenda).
function tipoGeometria(estilo) {
  const tipos = new Set((estilo?.layers || []).map(l => l.type));
  return tipos.has("circle") ? "punto" : tipos.has("fill") ? "poligono" : tipos.has("line") ? "linea" : "poligono";
}

// Lo que el resto del visor necesita de una colección, sin saber de STAC.
function resumir(c, url, estilo, pmtiles) {
  const pq = asset(c, "application/vnd.apache.parquet");
  const via = (c.links || []).find(l => l.rel === "via");
  const urlPq = pq ? resolver(pq.href, url) : "";
  return {
    id: c.id,
    titulo: c.title || c.id,
    stac: url, // su collection.json (columnas, archivos del índice): lo lee el chat
    productores: (c.providers || []).filter(p => (p.roles || []).includes("producer")).map(p => p.name).filter(Boolean),
    objetos: c["geoparquet:feature_count"] || c["table:row_count"] || null,
    fecha: c.extent?.temporal?.interval?.[0]?.[0]?.slice(0, 10) || "",
    bbox: caja4(c.extent?.spatial?.bbox?.[0]),
    estilo,
    tipo: tipoGeometria(estilo),
    pmtiles,
    mb: pq && pq["file:size"] ? pq["file:size"] / 1048576 : null, // peso del GeoParquet
    enlaces: {
      fuente: via && segura(via.href) ? via.href : "",
      geoparquet: segura(urlPq) ? urlPq : "",
      agents: segura(url) ? resolver("AGENTS.md", url) : "",
    },
  };
}

// Colección y estilo en paralelo; una colección que falla no tumba las demás.
// Devuelve las colecciones ordenadas por título, sin ids repetidos.
export async function cargarCatalogo() {
  const cat = await json(CATALOGO);
  const hijos = (cat.links || []).filter(l => l.rel === "child").map(l => resolver(l.href, CATALOGO)).filter(segura);
  const cols = await Promise.all(hijos.map(async url => {
    try {
      const c = await json(url);
      const est = asset(c, "application/vnd.mapbox.style+json");
      const pm = asset(c, "application/vnd.pmtiles");
      const urlPm = pm ? resolver(pm.href, url) : "";
      if (!c.id || !est || !segura(urlPm)) return null;
      return resumir(c, url, await json(resolver(est.href, url)), urlPm);
    } catch (e) { console.warn(e); return null; }
  }));
  const vistos = new Set();
  return cols.filter(x => x && !vistos.has(x.id) && vistos.add(x.id))
    .sort((a, b) => a.titulo.localeCompare(b.titulo, "es"));
}
