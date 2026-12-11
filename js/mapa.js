// El mapa: MapLibre, mapa base, PMTiles, capas y ventana de atributos.
// No conoce el panel: recibe colecciones ya resumidas y devuelve funciones.
import { MAPA_BASE, PERU, RESALTE } from "./config.js";

const ORDEN = { fill: 0, line: 1, circle: 2 }; // polígonos abajo, líneas en medio, puntos arriba
const escapar = s => String(s).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

function pintura(tipo, color) {
  if (tipo === "fill") return { "fill-color": color, "fill-opacity": 0.25 };
  if (tipo === "line") return { "line-color": color, "line-width": ["interpolate", ["linear"], ["zoom"], 4, 0.4, 8, 1, 12, 2.2], "line-opacity": 0.85 };
  return { "circle-color": color, "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 2.5, 10, 6], "circle-stroke-color": "#fff", "circle-stroke-width": 0.8 };
}

export function crearMapa(contenedor, { alFallarBase }) {
  const protocolo = new pmtiles.Protocol();
  maplibregl.addProtocol("pmtiles", protocolo.tile);
  const mapa = new maplibregl.Map({ container: contenedor, style: MAPA_BASE, bounds: PERU, fitBoundsOptions: { padding: 20 } });
  const listo = new Promise(r => mapa.once("load", r));
  const capas = new Map(); // id de colección -> {titulo, ids, visible}
  let primerSimbolo; // nuestras capas van debajo de las etiquetas del mapa base
  let cargado = false; // mapa.loaded() es false mientras bajan teselas: no sirve para saber si el estilo cargó

  mapa.once("load", () => {
    cargado = true;
    for (const l of mapa.getStyle().layers) {
      if (l.type !== "symbol") continue;
      primerSimbolo = primerSimbolo || l.id;
      // Etiquetas en español donde existan; solo las que muestran nombres (no los escudos con códigos de vía).
      const tf = l.layout && l.layout["text-field"];
      if (tf && JSON.stringify(tf).includes("name")) mapa.setLayoutProperty(l.id, "text-field", ["coalesce", ["get", "name:es"], tf]);
    }
  });
  setTimeout(() => { if (!cargado) alFallarBase(); }, 20000);
  mapa.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  mapa.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");

  // Agrega una colección (sus capas quedan apagadas). Si su estilo es raro, no rompe el resto.
  function agregar(col, color) {
    const fuente = "src-" + col.id;
    const ids = [];
    try {
      mapa.addSource(fuente, { type: "vector", url: "pmtiles://" + col.pmtiles, attribution: col.productores.map(escapar).join(", ") });
      (col.estilo.layers || []).forEach((l, n) => {
        if (!(l.type in ORDEN)) return;
        const id = `${col.id}-${n}-${l.type}`;
        const base = { source: fuente, "source-layer": l["source-layer"] || col.id, layout: { visibility: "none" }, metadata: { orden: ORDEN[l.type] } };
        for (const k of ["filter", "minzoom", "maxzoom"]) if (l[k] !== undefined) base[k] = l[k];
        const sig = mapa.getStyle().layers.find(x => x.metadata && x.metadata.orden > ORDEN[l.type]);
        const antes = sig ? sig.id : primerSimbolo;
        mapa.addLayer({ ...base, id, type: l.type, paint: pintura(l.type, color) }, antes);
        ids.push(id);
        if (l.type === "fill") {
          mapa.addLayer({ ...base, id: id + "-borde", type: "line", paint: { "line-color": color, "line-width": 0.8 } }, antes);
          ids.push(id + "-borde");
        }
      });
    } catch (e) { console.warn(col.id, e); }
    capas.set(col.id, { titulo: col.titulo, ids, visible: false });
  }

  function mostrar(id, si) {
    const capa = capas.get(id);
    if (!capa) return;
    capa.visible = si;
    for (const l of capa.ids) mapa.setLayoutProperty(l, "visibility", si ? "visible" : "none");
  }

  function acercar(bbox) {
    if (bbox) mapa.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], { padding: 40, maxZoom: 9 });
  }

  const visibles = sinBordes => [...capas.values()].filter(c => c.visible).flatMap(c => c.ids).filter(id => !sinBordes || !id.endsWith("-borde"));

  let fichasPausadas = false; // mientras se dibuja un área (feature 028), el clic es un vértice, no una ficha
  const pausarFichas = si => { fichasPausadas = !!si; };
  mapa.on("click", e => {
    if (fichasPausadas) return;
    const ids = visibles(true);
    if (!ids.length) return;
    const f = mapa.queryRenderedFeatures(e.point, { layers: ids })[0];
    if (!f) return;
    const capa = [...capas.values()].find(c => c.ids.includes(f.layer.id));
    const caja = document.createElement("div");
    const h = document.createElement("h3"); h.textContent = capa ? capa.titulo : f.sourceLayer;
    const t = document.createElement("table");
    for (const [k, v] of Object.entries(f.properties)) {
      const tr = t.insertRow(); tr.insertCell().textContent = k; tr.insertCell().textContent = String(v);
    }
    caja.append(h, t);
    new maplibregl.Popup({ maxWidth: "340px" }).setLngLat(e.lngLat).setDOMContent(caja).addTo(mapa);
  });
  mapa.on("mousemove", e => {
    if (fichasPausadas) return;
    const ids = visibles(false);
    mapa.getCanvas().style.cursor = ids.length && mapa.queryRenderedFeatures(e.point, { layers: ids }).length ? "pointer" : "";
  });

  // Resalte de una respuesta: encima de todo, en cian. Recibe un FeatureCollection.
  const VACIO = { type: "FeatureCollection", features: [] };
  function asegurarResalte() {
    if (mapa.getSource("resalte")) return;
    mapa.addSource("resalte", { type: "geojson", data: VACIO });
    const { relleno, borde } = RESALTE;
    const tipo = t => ["in", ["geometry-type"], ["literal", t]];
    mapa.addLayer({ id: "resalte-relleno", type: "fill", source: "resalte", filter: tipo(["Polygon", "MultiPolygon"]), paint: { "fill-color": relleno, "fill-opacity": 0.55 } });
    // Polígonos: borde fino, para que los chicos no se vuelvan una mancha oscura. Líneas: contorno oscuro bajo el cian.
    mapa.addLayer({ id: "resalte-borde", type: "line", source: "resalte", filter: tipo(["Polygon", "MultiPolygon"]),
      paint: { "line-color": borde, "line-width": ["interpolate", ["linear"], ["zoom"], 4, 1, 10, 1.8] } });
    mapa.addLayer({ id: "resalte-linea", type: "line", source: "resalte", filter: tipo(["LineString", "MultiLineString"]),
      paint: { "line-color": borde, "line-width": ["interpolate", ["linear"], ["zoom"], 4, 3.5, 10, 7] } });
    mapa.addLayer({ id: "resalte-linea-color", type: "line", source: "resalte", filter: tipo(["LineString", "MultiLineString"]),
      paint: { "line-color": relleno, "line-width": ["interpolate", ["linear"], ["zoom"], 4, 2, 10, 4.5] } });
    mapa.addLayer({ id: "resalte-punto", type: "circle", source: "resalte", filter: tipo(["Point", "MultiPoint"]),
      paint: { "circle-color": relleno, "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 5, 10, 9], "circle-stroke-color": borde, "circle-stroke-width": 1.5 } });
  }

  function caja(fc) {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    const recorrer = c => { if (typeof c[0] === "number") { b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); } else c.forEach(recorrer); };
    const geom = g => { if (!g) return; if (g.type === "GeometryCollection") (g.geometries || []).forEach(geom); else if (g.coordinates) recorrer(g.coordinates); };
    fc.features.forEach(f => geom(f.geometry));
    return Number.isFinite(b[0]) ? b : null;
  }

  // margen: {top, bottom, left, right} en px, lo que tapan la leyenda o la zona de resultados.
  async function resaltar(fc, margen = 60) {
    await listo;
    asegurarResalte();
    mapa.getSource("resalte").setData(fc);
    const b = caja(fc);
    if (b) mapa.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: margen, maxZoom: 11 });
  }

  function limpiarResalte() {
    if (mapa.getSource("resalte")) mapa.getSource("resalte").setData(VACIO);
  }

  // Área de estudio subida (feature 027): borde oscuro punteado y relleno tenue, sin tapar las capas.
  async function mostrarArea(gj) {
    await listo;
    const fc = { type: "FeatureCollection", features: gj ? [{ type: "Feature", properties: {}, geometry: gj }] : [] };
    if (!mapa.getSource("area-estudio")) {
      mapa.addSource("area-estudio", { type: "geojson", data: fc });
      const antes = mapa.getLayer("resalte-relleno") ? "resalte-relleno" : undefined;
      mapa.addLayer({ id: "area-estudio-relleno", type: "fill", source: "area-estudio", paint: { "fill-color": "#1d2329", "fill-opacity": 0.06 } }, antes);
      mapa.addLayer({ id: "area-estudio-borde", type: "line", source: "area-estudio",
        paint: { "line-color": "#1d2329", "line-width": 2, "line-dasharray": [2, 1.5] } }, antes);
    } else mapa.getSource("area-estudio").setData(fc);
    const b = gj ? caja(fc) : null;
    if (b) mapa.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 60, maxZoom: 13 });
  }

  return { listo, agregar, mostrar, acercar, resaltar, limpiarResalte, mostrarArea, pausarFichas, maplibre: mapa };
}
