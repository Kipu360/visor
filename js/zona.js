// Lo que cae dentro de una zona: lee los objetos de una capa que tocan la zona, con FlatGeobuf o con GeoParquet
// (hyparquet y las estadísticas de bbox) según elegirFormato (formato.js), y hace el cálculo exacto con jsts y proj4.
// Feature 027 (Fase 24). Los lectores y el cálculo vienen de scripts/medir_formatos.html (025), que comprobó que los dos
// archivos dan la misma respuesta que DuckDB. Ver docs/elegir-formato.md.
//
// zona: { area: GeoJSON Polygon|MultiPolygon } | { caja: [oeste, sur, este, norte] } | { punto: [lon, lat], radio_km }
// Las medidas (km, km²) se calculan en EPSG:32718, como las del catálogo y las del prompt del chat.
import { elegirFormato, estimar } from "./formato.js";

const V = { fgb: "4.6.1", hyparquet: "1.33.1", compresores: "1.1.3", jsts: "2.12.1", proj4: "2.23.0" };
const RENOVAR_MS = 45 * 60 * 1000; // la dirección firmada del CDN dura 60 minutos
const LADO_MAX_KM = 500;
const params = new URLSearchParams(location.search);
const FORZADO = ["fgb", "geoparquet"].includes(params.get("formato")) ? params.get("formato") : null; // pruebas

const guion = src => new Promise((ok, mal) => {
  const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => mal(new Error(`no cargó ${src}`)); document.head.append(s);
});

let libs = null;
function arrancar() {
  if (!libs) {
    libs = Promise.all([
      import(`https://cdn.jsdelivr.net/npm/flatgeobuf@${V.fgb}/lib/mjs/geojson.js/+esm`),
      import(`https://cdn.jsdelivr.net/npm/hyparquet@${V.hyparquet}/+esm`),
      import(`https://cdn.jsdelivr.net/npm/hyparquet-compressors@${V.compresores}/+esm`),
      window.jsts ? null : guion(`https://cdn.jsdelivr.net/npm/jsts@${V.jsts}/dist/jsts.min.js`),
      window.proj4 ? null : guion(`https://cdn.jsdelivr.net/npm/proj4@${V.proj4}/dist/proj4.js`),
    ]).then(([fgb, h, c]) => ({ fgb, h, compressors: c.compressors, geo: utilGeo() }));
    libs.catch(() => { libs = null; });
  }
  return libs;
}

// ---- direcciones finales del CDN (el bucket responde con un 302; los rangos van directo al CDN)
const finales = new Map();
async function directa(url) {
  const f = finales.get(url);
  if (f && Date.now() - f.desde < RENOVAR_MS) return f;
  const r = await fetch(url, { headers: { Range: "bytes=0-0" } });
  if (!r.ok) throw new Error(`${url} respondió ${r.status}`);
  await r.arrayBuffer();
  const total = Number((r.headers.get("content-range") || "").split("/")[1]) || null;
  const x = { url: r.url, total, desde: Date.now() };
  finales.set(url, x);
  return x;
}

// ---- guías de formato (una por capa, ~10 KB)
const guias = new Map();
function guiaDe(url) {
  if (!guias.has(url)) guias.set(url, fetch(url).then(r => (r.ok ? r.json() : null)).catch(() => null));
  return guias.get(url);
}

// ---- geometría
function utilGeo() {
  const lector = new jsts.io.GeoJSONReader(), escritor = new jsts.io.GeoJSONWriter();
  proj4.defs("EPSG:32718", "+proj=utm +zone=18 +south +datum=WGS84 +units=m +no_defs");
  const aUTM = proj4("EPSG:4326", "EPSG:32718");
  const mapear = (c, f) => (typeof c[0] === "number" ? f(c) : c.map(x => mapear(x, f)));
  const utm = gj => gj.type === "GeometryCollection" ? { type: gj.type, geometries: gj.geometries.map(utm) }
    : { type: gj.type, coordinates: mapear(gj.coordinates, p => aUTM.forward(p)) };
  const leer = gj => lector.read(gj);
  const arreglar = g => (g.isValid() ? g : g.buffer(0));
  const enUTM = g => leer(utm(escritor.write(g)));
  return {
    leer, arreglar, escritor, aUTM,
    largoKm: g => (g.isEmpty() ? 0 : enUTM(g).getLength() / 1000),
    areaKm2: g => (g.isEmpty() ? 0 : enUTM(g).getArea() / 1e6),
  };
}

// La zona como polígono en EPSG:4326, con su caja. El círculo es un polígono de 64 lados medido en EPSG:32718.
export function poligonoZona(zona, geo) {
  if (zona.area) return zona.area;
  if (zona.caja) {
    const [o, s, e, n] = zona.caja.map(Number);
    if (![o, s, e, n].every(Number.isFinite) || o >= e || s >= n) throw new Error("la caja tiene que ser [oeste, sur, este, norte] en grados");
    return { type: "Polygon", coordinates: [[[o, s], [e, s], [e, n], [o, n], [o, s]]] };
  }
  if (zona.punto) {
    const [lon, lat] = zona.punto.map(Number), r = Number(zona.radio_km) * 1000;
    if (![lon, lat, r].every(Number.isFinite) || r <= 0) throw new Error("el punto necesita [lon, lat] y un radio_km mayor que 0");
    const [x, y] = geo.aUTM.forward([lon, lat]);
    const anillo = Array.from({ length: 65 }, (_, i) => {
      const a = (2 * Math.PI * (i % 64)) / 64;
      return geo.aUTM.inverse([x + r * Math.cos(a), y + r * Math.sin(a)]);
    });
    return { type: "Polygon", coordinates: [anillo] };
  }
  throw new Error("la zona tiene que ser el área subida, una caja o un punto con radio_km");
}

function cajaDe(gj) {
  let o = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const ir = c => { if (typeof c[0] === "number") { o = Math.min(o, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); } else c.forEach(ir); };
  ir(gj.coordinates);
  return [o, s, e, n];
}
const ladoKm = c => Math.max((c[2] - c[0]) * 111.32 * Math.cos(((c[1] + c[3]) / 2) * Math.PI / 180), (c[3] - c[1]) * 110.57);

// ---- lectores: devuelven [{ geometry (GeoJSON), properties }] de los objetos cuya caja toca la caja
async function leerFgb(L, url, caja) {
  const d = await directa(url);
  const out = [];
  const rect = { minX: caja[0], minY: caja[1], maxX: caja[2], maxY: caja[3] };
  for await (const f of L.fgb.deserialize(d.url, { rect })) out.push({ geometry: f.geometry, properties: f.properties || {} });
  return out;
}

const num = v => (typeof v === "bigint" ? Number(v) : v);
const stat = v => (v instanceof Uint8Array ? new DataView(v.buffer, v.byteOffset, 8).getFloat64(0, true) : num(v));
const abiertos = new Map();
async function abrirParquet(L, url) {
  const d = await directa(url);
  const k = d.url;
  if (!abiertos.has(k)) {
    const file = { byteLength: d.total, async slice(i, f = d.total) {
      const r = await fetch(d.url, { headers: { Range: `bytes=${i}-${f - 1}` } });
      if (!r.ok) throw new Error(`${url}: ${r.status}`);
      return r.arrayBuffer();
    } };
    const p = L.h.parquetMetadataAsync(file, { initialFetchSize: 1 << 16 }).then(metadata => ({ file, metadata }));
    p.catch(() => abiertos.delete(k));
    abiertos.set(k, p);
  }
  return abiertos.get(k);
}

async function leerParquet(L, url, caja) {
  const { file, metadata } = await abrirParquet(L, url);
  const columnas = L.h.parquetSchema(metadata).children.map(c => c.element.name); // columnas de primer nivel
  const tieneCaja = columnas.includes("bbox");
  let inicio = 0, filas = [];
  for (const g of metadata.row_groups) {
    const n = Number(g.num_rows);
    let toca = true;
    if (tieneCaja) {
      const s = k => g.columns.find(x => x.meta_data.path_in_schema.join(".") === `bbox.${k}`)?.meta_data?.statistics;
      const [xmin, ymin, xmax, ymax] = ["xmin", "ymin", "xmax", "ymax"].map(s);
      if (xmin && ymin && xmax && ymax)
        toca = stat(xmin.min_value) <= caja[2] && stat(xmax.max_value) >= caja[0] && stat(ymin.min_value) <= caja[3] && stat(ymax.max_value) >= caja[1];
    }
    if (toca) filas = filas.concat(await L.h.parquetReadObjects({ file, metadata, columns: columnas, rowStart: inicio, rowEnd: inicio + n, compressors: L.compressors }));
    inicio += n;
  }
  if (tieneCaja) filas = filas.filter(f => { const b = f.bbox; return b && b.xmin <= caja[2] && b.xmax >= caja[0] && b.ymin <= caja[3] && b.ymax >= caja[1]; });
  return filas.filter(f => f.geometry).map(f => {
    const props = {};
    for (const k of columnas) if (k !== "geometry" && k !== "bbox" && k !== "geometry_bbox") props[k] = num(f[k]);
    return { geometry: f.geometry instanceof Uint8Array ? wkbAGeoJSON(f.geometry) : f.geometry, properties: props };
  });
}

function wkbAGeoJSON(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); let o = 0;
  const leer = () => {
    const le = dv.getUint8(o) === 1; o += 1;
    let t = dv.getUint32(o, le); o += 4;
    const dims = t > 1000 && t < 4000 ? (t >= 3000 ? 4 : 3) : 2; t = t % 1000;
    const u32 = () => { const v = dv.getUint32(o, le); o += 4; return v; };
    const pt = () => { const p = []; for (let i = 0; i < dims; i++) { p.push(dv.getFloat64(o, le)); o += 8; } return p.slice(0, 2); };
    const anillo = () => { const n = u32(); const r = new Array(n); for (let i = 0; i < n; i++) r[i] = pt(); return r; };
    const poli = () => { const n = u32(); const r = []; for (let i = 0; i < n; i++) r.push(anillo()); return r; };
    if (t === 1) return { type: "Point", coordinates: pt() };
    if (t === 2) return { type: "LineString", coordinates: anillo() };
    if (t === 3) return { type: "Polygon", coordinates: poli() };
    const n = u32(); const partes = []; for (let i = 0; i < n; i++) partes.push(leer());
    if (t === 4) return { type: "MultiPoint", coordinates: partes.map(p => p.coordinates) };
    if (t === 5) return { type: "MultiLineString", coordinates: partes.map(p => p.coordinates) };
    if (t === 6) return { type: "MultiPolygon", coordinates: partes.map(p => p.coordinates) };
    return { type: "GeometryCollection", geometries: partes };
  };
  return leer();
}

// ---- filtros simples sobre los atributos (los mismos que contar y cruzar en herramientas.js)
const COMODIN = /^\s*(unk|unknown|desconocido|s\/n|s\.n\.?|sin nombre|n\/[ap]|nn|-+|\.+|\?+)\s*$/i;
const normal = v => String(v).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/\s+/).filter(Boolean).join(" ").replace(/^(rio|laguna|lago) /, "");
function pasa(props, f) {
  let v = props[f.columna];
  if (f.vacio != null) { const vac = v == null || String(v).trim() === "" || COMODIN.test(String(v)); if (vac !== !!f.vacio) return false; }
  const cmp = f.parecido ? (x => normal(x)) : (x => x);
  if (f.igual != null && !(v != null && cmp(v) === cmp(f.igual))) return false;
  if (f.en?.length && !(v != null && f.en.map(cmp).includes(cmp(v)))) return false;
  if (f.desde != null && !(v != null && Number(v) >= Number(f.desde))) return false;
  if (f.hasta != null && !(v != null && Number(v) <= Number(f.hasta))) return false;
  return true;
}

// ---- poda de polígonos grandes (arreglo del 2026-12-11, Fase 25): validar un polígono de clima entero (hasta 540 000
// vértices y 8 500 partes, medio país) congelaba la página casi dos minutos. De un polígono grande se quitan las partes y
// los huecos enteros cuya caja no toca la caja de la zona: no pueden cambiar lo que cae dentro, y lo que queda de un polígono
// válido sigue siendo válido (no se cortan anillos). Todos los polígonos del catálogo son válidos (ST_IsValid), así que a lo
// podado no se le corre la validación; si jsts igual protesta, se vuelve al polígono entero reparado.
const VERTICES_PODA = 2000;
const cajaAnillo = a => { let o = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of a) { if (x < o) o = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; } return [o, s, e, n]; };
const tocan = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
function verticesDe(gj) { let k = 0; const ir = c => { if (typeof c[0] === "number") k++; else c.forEach(ir); }; ir(gj.coordinates); return k; }
function podarPoligono(gj, caja) {
  const partes = gj.type === "Polygon" ? [gj.coordinates] : gj.coordinates;
  const out = [];
  for (const p of partes) if (tocan(cajaAnillo(p[0]), caja)) out.push([p[0], ...p.slice(1).filter(h => tocan(cajaAnillo(h), caja))]);
  return out.length ? { type: "MultiPolygon", coordinates: out } : null;
}

// Tipo de medida según la geometría: "punto" (cuenta), "linea" (km) o "poligono" (km²).
const tipoDe = t => (/Polygon/.test(t) ? "poligono" : /LineString/.test(t) ? "linea" : "punto");

// Lee y filtra. Devuelve { objetos: [{properties, geometry, medida}], formato, motivo, estimado, segundos, zona_km2 }.
// urlParquet: URL del GeoParquet de la capa; el FlatGeobuf y la guía están a su lado (<capa>.fgb, <capa>.guia.json).
export async function leerEnZona({ capa, urlParquet, zona, filtro = [], medir = false }) {
  const t0 = performance.now();
  const L = await arrancar();
  const gz = poligonoZona(zona, L.geo);
  const caja = cajaDe(gz);
  if (ladoKm(caja) > LADO_MAX_KM) throw new Error(`la zona mide más de ${LADO_MAX_KM} km de lado: para todo el país usa contar o consultar_sql`);
  const z = L.geo.arreglar(L.geo.leer(gz));
  const urlFgb = urlParquet.replace(/\.parquet$/, ".fgb");
  const guia = await guiaDe(urlParquet.replace(/\.parquet$/, ".guia.json"));
  let formato = FORZADO || (guia ? elegirFormato({ celda_grados: guia.celda_grados, capas: { [capa]: guia } }, capa, caja) : "geoparquet");
  const est = guia ? estimar(guia, caja, guia.celda_grados) : null;
  let crudos;
  try {
    crudos = formato === "fgb" ? await leerFgb(L, urlFgb, caja) : await leerParquet(L, urlParquet, caja);
  } catch (e) {
    if (formato !== "fgb" || FORZADO) throw e;
    formato = "geoparquet"; // sin FlatGeobuf publicado (capa nueva a medias): GeoParquet
    crudos = await leerParquet(L, urlParquet, caja);
  }
  const objetos = [];
  let pausa = performance.now();
  for (const f of crudos) {
    // cada ~100 ms se le devuelve el hilo a la página, para que no aparezca "la página no responde"
    if (performance.now() - pausa > 100) { await new Promise(r => setTimeout(r, 0)); pausa = performance.now(); }
    if (!filtro.every(x => pasa(f.properties, x))) continue;
    const tipo = tipoDe(f.geometry.type);
    const grande = tipo === "poligono" && verticesDe(f.geometry) > VERTICES_PODA;
    let g, si, medida = 1;
    const medirG = () => { const dentro = z.intersection(g); return tipo === "linea" ? L.geo.largoKm(dentro) : L.geo.areaKm2(dentro); };
    try {
      if (grande) { const podado = podarPoligono(f.geometry, caja); if (!podado) continue; g = L.geo.leer(podado); }
      else { g = L.geo.leer(f.geometry); if (tipo === "poligono") g = L.geo.arreglar(g); }
      si = z.intersects(g);
      if (si && medir && tipo !== "punto") medida = medirG();
    } catch (e) {
      if (!grande) throw e;
      g = L.geo.arreglar(L.geo.leer(f.geometry)); // jsts no aceptó lo podado: el camino lento, con el polígono entero reparado
      si = z.intersects(g);
      if (si && medir) medida = medirG();
    }
    if (!si) continue;
    objetos.push({ properties: f.properties, geometry: f.geometry, medida, tipo });
  }
  return { objetos, formato, motivo: FORZADO ? "forzado en la URL" : guia ? "elegido por la guía de la capa" : "la capa no tiene guía",
           estimado_s: est ? { fgb: +est.fgb.toFixed(2), geoparquet: +est.geoparquet.toFixed(2) } : null,
           candidatos: crudos.length, zona_km2: +L.geo.areaKm2(z).toFixed(3), segundos: (performance.now() - t0) / 1000 };
}

// Círculo dibujado (feature 028): el mismo polígono de 64 lados en EPSG:32718 que usa en_zona con zona='circulo'.
export async function circuloZona(punto, radio_km) {
  const L = await arrancar();
  return poligonoZona({ punto, radio_km }, L.geo);
}

// Área y caja de un GeoJSON subido, para mostrarlas y decírselas al chat. Valida forma y topes.
export async function describirArea(gj) {
  const L = await arrancar();
  const g = L.geo.arreglar(L.geo.leer(gj));
  return { km2: +L.geo.areaKm2(g).toFixed(3), caja: cajaDe(gj).map(x => +x.toFixed(5)), valida: L.geo.leer(gj).isValid() };
}
