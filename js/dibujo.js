// Dibujar el área de estudio en el mapa (feature 028, Fase 25): polígono, rectángulo o círculo, con los eventos de MapLibre
// y sin dependencias. Lo cerrado pasa por la misma validación que un área subida (area.js) y se vuelve el área del chat.
// Mientras se dibuja, el clic no abre la ficha de una capa y el doble clic no hace zoom.
import { circuloZona } from "./zona.js";

const VACIO = { type: "FeatureCollection", features: [] };
const CERCA_PX = 10;   // clic a menos de esto del primer vértice: cierra el polígono
const REPETIDO_PX = 3; // el doble clic manda dos clics en el mismo lugar: el segundo no es un vértice

// Radio en km entre dos puntos, plano local (solo para la vista previa; el círculo final se hace en UTM con circuloZona).
const radioKm = (c, p) => Math.hypot((p[0] - c[0]) * 111.32 * Math.cos(c[1] * Math.PI / 180), (p[1] - c[1]) * 110.57);

function circuloPrevio(c, r) {
  const anillo = Array.from({ length: 65 }, (_, i) => {
    const a = (2 * Math.PI * (i % 64)) / 64;
    return [c[0] + (r * Math.cos(a)) / (111.32 * Math.cos(c[1] * Math.PI / 180)), c[1] + (r * Math.sin(a)) / 110.57];
  });
  return { type: "Polygon", coordinates: [anillo] };
}

const rectangulo = (a, b) => {
  const [o, e] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])], [s, n] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  return { type: "Polygon", coordinates: [[[o, s], [e, s], [e, n], [o, n], [o, s]]] };
};

// mapa: la instancia de MapLibre. pausarFichas(si): apaga y prende las fichas de las capas (mapa.js).
export function crearDibujo(mapa, { pausarFichas = () => {} } = {}) {
  let e = null; // en curso: { forma, puntos, cursor, ok, avisar, cambio, validar, zoomDoble }

  function asegurar() {
    if (mapa.getSource("dibujo")) return;
    mapa.addSource("dibujo", { type: "geojson", data: VACIO });
    const tipo = t => ["in", ["geometry-type"], ["literal", t]];
    mapa.addLayer({ id: "dibujo-relleno", type: "fill", source: "dibujo", filter: tipo(["Polygon"]), paint: { "fill-color": "#c2410c", "fill-opacity": 0.12 } });
    mapa.addLayer({ id: "dibujo-linea", type: "line", source: "dibujo", filter: tipo(["Polygon", "LineString"]),
      paint: { "line-color": "#c2410c", "line-width": 2 } });
    mapa.addLayer({ id: "dibujo-vertice", type: "circle", source: "dibujo", filter: tipo(["Point"]),
      paint: { "circle-color": "#fff", "circle-radius": 4.5, "circle-stroke-color": "#c2410c", "circle-stroke-width": 2 } });
  }

  // La forma que se ve ahora: los puntos más el cursor (en el celular no hay cursor: solo los puntos).
  function previa() {
    const p = e.cursor ? [...e.puntos, e.cursor] : e.puntos;
    if (e.forma === "poligono") {
      if (p.length >= 3) return { type: "Polygon", coordinates: [[...p, p[0]]] };
      return p.length === 2 ? { type: "LineString", coordinates: p } : null;
    }
    if (p.length < 2) return null;
    return e.forma === "rectangulo" ? rectangulo(p[0], p[1]) : circuloPrevio(p[0], radioKm(p[0], p[1]));
  }

  function pintar() {
    const g = previa();
    const fs = e.puntos.map(c => ({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: c } }));
    if (g) fs.unshift({ type: "Feature", properties: {}, geometry: g });
    mapa.getSource("dibujo").setData({ type: "FeatureCollection", features: fs });
    e.cambio?.(g && g.type === "Polygon" ? g : null, e.puntos.length);
  }

  const px = c => mapa.project(c);
  const lejos = (a, b, d) => { const p = px(a), q = px(b); return Math.hypot(p.x - q.x, p.y - q.y) > d; };

  function alClic(ev) {
    if (!e) return;
    const c = [+ev.lngLat.lng.toFixed(6), +ev.lngLat.lat.toFixed(6)];
    const u = e.puntos[e.puntos.length - 1];
    if (u && !lejos(u, c, REPETIDO_PX)) return;
    if (e.forma === "poligono" && e.puntos.length >= 3 && !lejos(e.puntos[0], c, CERCA_PX)) { cerrar(); return; }
    e.puntos.push(c);
    pintar();
    if (e.forma !== "poligono" && e.puntos.length === 2) cerrar();
  }
  function alMover(ev) { if (e) { e.cursor = [ev.lngLat.lng, ev.lngLat.lat]; pintar(); } }
  function alDoble(ev) { if (e) { ev.preventDefault(); if (e.forma === "poligono") cerrar(); } }
  function alTecla(ev) {
    if (!e || ["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) return;
    if (ev.key === "Escape") cancelar();
    else if (ev.key === "Backspace") { ev.preventDefault(); deshacer(); }
    else if (ev.key === "Enter") cerrar();
  }

  // forma: "poligono" | "rectangulo" | "circulo". Devuelve una promesa con lo que dé validar(geojson) al cerrar,
  // o null si se cancela. cambio(geojson|null, puntos) se llama en cada cambio; avisar(texto) con un error de validación.
  function empezar(forma, { validar = async g => g, cambio, avisar } = {}) {
    if (e) cancelar();
    asegurar();
    return new Promise(ok => {
      e = { forma, puntos: [], cursor: null, ok, validar, cambio, avisar, zoomDoble: mapa.doubleClickZoom.isEnabled() };
      mapa.doubleClickZoom.disable();
      pausarFichas(true);
      mapa.getCanvas().style.cursor = "crosshair";
      mapa.on("click", alClic); mapa.on("mousemove", alMover); mapa.on("dblclick", alDoble);
      document.addEventListener("keydown", alTecla);
      pintar();
    });
  }

  function terminar(resultado) {
    const x = e; e = null;
    mapa.off("click", alClic); mapa.off("mousemove", alMover); mapa.off("dblclick", alDoble);
    document.removeEventListener("keydown", alTecla);
    if (x.zoomDoble) setTimeout(() => mapa.doubleClickZoom.enable(), 0); // después del dblclick que cerró
    pausarFichas(false);
    mapa.getCanvas().style.cursor = "";
    mapa.getSource("dibujo").setData(VACIO);
    x.ok(resultado);
  }

  async function cerrar() {
    if (!e || e.cerrando) return;
    const p = e.puntos;
    let g = null;
    if (e.forma === "poligono" && p.length >= 3) g = { type: "Polygon", coordinates: [[...p, p[0]]] };
    else if (e.forma === "rectangulo" && p.length === 2) g = rectangulo(p[0], p[1]);
    else if (e.forma === "circulo" && p.length === 2) g = await circuloZona(p[0], radioKm(p[0], p[1]));
    if (!g) { e.avisar?.(e.forma === "poligono" ? "Faltan puntos: el polígono necesita al menos 3." : "Faltan puntos."); return; }
    e.cerrando = true;
    try { terminar(await e.validar(g)); }
    catch (err) {
      e.cerrando = false;
      if (e.forma !== "poligono") { e.puntos = []; pintar(); } // el polígono se puede deshacer; las otras formas se vuelven a marcar
      e.avisar?.(`No se puede usar: ${err.message || err}.`);
    }
  }

  function deshacer() { if (e && e.puntos.length) { e.puntos.pop(); pintar(); } }
  function cancelar() { if (e) terminar(null); }

  return { empezar, cerrar, deshacer, cancelar, activo: () => !!e, forma: () => e?.forma, puntos: () => (e ? e.puntos.slice() : []) };
}
