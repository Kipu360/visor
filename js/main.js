// Arranque: junta catálogo, mapa, panel y resultados. Es el único archivo que conoce a todos.
import { CATALOGO, ENCENDIDA, PALETA, TODAS, PANEL_ABIERTO, PREGUNTA, MOVIL, RESALTE } from "./config.js";
import { cargarCatalogo } from "./catalogo.js";
import { crearMapa } from "./mapa.js";
import { crearPanel } from "./panel.js";
import { crearResultados } from "./resultados.js";
import { PREGUNTAS } from "./preguntas.js";

const $ = id => document.getElementById(id);
const estado = $("estado");
const avisar = texto => { estado.textContent = texto; estado.hidden = !texto; };
const movil = () => matchMedia(MOVIL).matches;

const mapa = crearMapa("mapa", { alFallarBase: () => avisar("El mapa base no responde; la lista de capas sigue disponible.") });
window.__visor = { mapa: mapa.maplibre }; // para las pruebas con navegador sin interfaz

const colecciones = new Map(); // id -> colección resumida

const panel = crearPanel(
  { panel: $("panel"), lista: $("lista"), leyenda: $("leyenda"), abrir: $("abrir"), cerrar: $("cerrar") },
  {
    alCambiar: (id, si) => { mapa.mostrar(id, si); panel.pintarLeyenda(); },
    alElegir: id => { mapa.mostrar(id, true); panel.pintarLeyenda(); mapa.acercar(colecciones.get(id)?.bbox); },
  },
);
if (!PANEL_ABIERTO) panel.cerrarEnMovil();
$("enlace-catalogo").href = CATALOGO;

// Zona de resultados. En el celular sube desde abajo con el botón "Preguntas", y se turna con el panel.
const zona = $("zona");
const abrirZona = si => {
  zona.classList.toggle("cerrado", !si);
  $("preguntar").setAttribute("aria-expanded", String(si && !zona.hidden));
  if (si) panel.cerrarEnMovil();
};
$("preguntar").addEventListener("click", () => abrirZona(zona.classList.contains("cerrado")));
$("abrir").addEventListener("click", () => { if (movil()) abrirZona(false); });
if (movil()) abrirZona(false);
// Si la ventana pasa a ancho de celular (girar la tablet), se cierran los dos para que no se pisen.
matchMedia(MOVIL).addEventListener("change", e => { if (e.matches) { abrirZona(false); panel.cerrarEnMovil(); } });

let turno = 0; // si se toca otra pregunta antes de terminar, la anterior se descarta
const resultados = crearResultados(zona, {
  alPreguntar: id => preguntar(id),
  alQuitar: () => { turno++; mapa.limpiarResalte(); panel.fijarResalte(null); },
  alCerrar: () => abrirZona(false),
});

async function preguntar(id) {
  const p = PREGUNTAS.find(x => x.id === id);
  const yo = ++turno;
  const sigue = () => yo === turno;
  try {
    const faltan = p.colecciones.filter(c => !colecciones.get(c)?.enlaces.geoparquet);
    if (faltan.length) throw new Error("faltan capas en el catálogo: " + faltan.join(", "));
    const t0 = performance.now();
    resultados.avisar("Preparando…", id);
    const consulta = await import("./consulta.js"); // DuckDB se carga recién aquí, no al abrir el visor
    const mb = await consulta.preparar(p.colecciones.map(c => ({ id: c, url: colecciones.get(c).enlaces.geoparquet })),
      texto => { if (sigue()) resultados.avisar(texto, id); });
    if (!sigue()) return;
    resultados.avisar("Calculando…", id);
    // Entre consulta y consulta se mira si ya se pidió otra pregunta, para no dejarla esperando.
    await consulta.correr(p.previa); if (!sigue()) return;
    const filas = await consulta.correr(p.tabla); if (!sigue()) return;
    const resumen = (await consulta.correr(p.resumen))[0]; if (!sigue()) return;
    const resalte = await consulta.correr(p.resalte); if (!sigue()) return;
    const fc = { type: "FeatureCollection", features: resalte.map(r => ({ type: "Feature", properties: { nombre: r.nombre }, geometry: JSON.parse(r.geojson) })) };
    for (const c of p.colecciones) { mapa.mostrar(c, true); panel.encender(c); }
    panel.fijarResalte({ texto: "Resultado de la pregunta", color: RESALTE.relleno });
    // El acercamiento deja libre lo que tapan la leyenda (arriba) y, en el celular, la zona (abajo).
    const caja = el => el.hidden ? null : el.getBoundingClientRect();
    const m = $("mapa").getBoundingClientRect(), ley = caja($("leyenda")), z = movil() && !zona.classList.contains("cerrado") ? caja(zona) : null;
    const margen = { top: (ley ? ley.bottom - m.top : 0) + 30, bottom: (z ? m.bottom - z.top : 0) + 60, left: 40, right: 60 }; // abajo, además, la atribución
    mapa.resaltar(fc, margen).catch(e => console.warn("resalte", e));
    resultados.respuesta({
      titulo: p.titulo, frase: p.frase(resumen), nota: p.nota, filas,
      sql: `${p.previa.trim()};\n\n${p.tabla.trim()};`,
      colecciones: p.colecciones.map(c => ({ titulo: colecciones.get(c).titulo, agents: colecciones.get(c).enlaces.agents })),
      segundos: (performance.now() - t0) / 1000, mb, resaltados: fc.features.length,
    });
  } catch (e) {
    console.error(e);
    if (sigue()) resultados.error("No se pudo responder esta pregunta. Revisa tu conexión y vuelve a intentarlo.");
  }
}

async function iniciar() {
  avisar("Cargando el catálogo…");
  // La lista no espera al mapa base: si el mapa base tarda o falla, el catálogo igual se ve.
  const cols = await cargarCatalogo();
  const color = new Map(cols.map((c, i) => [c.id, PALETA[i % PALETA.length]]));
  cols.forEach(c => colecciones.set(c.id, c));
  panel.pintarLista(cols, id => color.get(id), id => TODAS || id === ENCENDIDA);
  resultados.mostrarPreguntas(PREGUNTAS.map(p => ({
    id: p.id, titulo: p.titulo, mb: p.colecciones.reduce((s, c) => s + (colecciones.get(c)?.mb || 0), 0),
  })));
  zona.hidden = false;
  $("preguntar").setAttribute("aria-expanded", String(!zona.classList.contains("cerrado")));
  avisar("Cargando el mapa…");
  await mapa.listo;
  const prendidas = new Set(panel.encendidas());
  for (const c of cols) {
    mapa.agregar(c, color.get(c.id));
    mapa.mostrar(c.id, prendidas.has(c.id));
  }
  panel.pintarLeyenda();
  avisar("");
  if (PREGUNTA && PREGUNTAS.some(p => p.id === PREGUNTA)) { abrirZona(true); preguntar(PREGUNTA); }
}

iniciar().catch(e => { console.error(e); avisar("No se pudo cargar el catálogo."); });
