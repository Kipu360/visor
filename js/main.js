// Arranque: junta catálogo, mapa, panel y resultados. Es el único archivo que conoce a todos.
import { CATALOGO, DE_PRUEBA, ENCENDIDA, PALETA, TODAS, PANEL_ABIERTO, PREGUNTA, MOVIL, RESALTE, CHAT } from "./config.js";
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
// Capas que prendió la pregunta en curso (las que estaban apagadas). Se apagan al pasar a otra pregunta o al quitarla.
// Si la persona toca una a mano, sale de aquí: lo último que hizo la persona manda.
const dePregunta = new Set();

const panel = crearPanel(
  { panel: $("panel"), lista: $("lista"), leyenda: $("leyenda"), abrir: $("abrir"), cerrar: $("cerrar") },
  {
    alCambiar: (id, si) => { dePregunta.delete(id); mapa.mostrar(id, si); panel.pintarLeyenda(); },
    alElegir: id => { dePregunta.delete(id); mapa.mostrar(id, true); panel.pintarLeyenda(); mapa.acercar(colecciones.get(id)?.bbox); },
  },
);
if (!PANEL_ABIERTO) panel.cerrarEnMovil();
$("enlace-catalogo").href = CATALOGO;
if (DE_PRUEBA) { // ?catalogo=: que se vea que no es el catálogo publicado
  const marca = document.createElement("span"); marca.className = "marca"; marca.textContent = " · PRUEBA";
  document.querySelector("#cabecera h1")?.append(marca);
  document.title = "PRUEBA · " + document.title;
}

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

// DuckDB pesa unos 10 MB comprimidos. Se adelanta su carga sin hacer esperar al mapa: cuando el mapa terminó de
// dibujar y el navegador está libre (también en el celular). Si la persona activó el ahorro de datos, recién al abrir
// "Preguntas" o al acercarse a la zona. Si pregunta antes, la carga arranca con la pregunta.
const precargar = () => import("./consulta.js").then(c => c.arrancar()).catch(e => console.warn("precarga de DuckDB", e));
const ahorroDeDatos = () => !!navigator.connection?.saveData; // lo informan Chrome y Edge; Safari y Firefox no
$("preguntar").addEventListener("click", precargar);
zona.addEventListener("pointerenter", precargar, { once: true });
zona.addEventListener("focusin", precargar, { once: true });

let turno = 0; // si se toca otra pregunta antes de terminar, la anterior se descarta
const resultados = crearResultados(zona, {
  alPreguntar: id => preguntar(id),
  alQuitar: () => { turno++; limpiarPregunta(); },
  alCerrar: () => abrirZona(false),
});

// Borra lo que dejó la pregunta anterior: su resalte y las capas que prendió.
function limpiarPregunta() {
  for (const c of dePregunta) { mapa.mostrar(c, false); panel.apagar(c); }
  dePregunta.clear();
  mapa.limpiarResalte();
  panel.fijarResalte(null); // vuelve a pintar la leyenda
}

const TIPO = { Point: "punto", MultiPoint: "punto", LineString: "linea", MultiLineString: "linea", Polygon: "poligono", MultiPolygon: "poligono" };

// Resalta en el mapa los objetos de una respuesta y pone su entrada en la leyenda.
function dibujar(p, fc, resumen) {
  const texto = typeof p.leyenda === "function" ? p.leyenda(resumen) : p.leyenda || "Resultado de la pregunta";
  const tipo = TIPO[fc.features.find(f => f.geometry)?.geometry.type] || "poligono";
  panel.fijarResalte({ texto, color: RESALTE.relleno, borde: RESALTE.borde, tipo });
  // El acercamiento deja libre lo que tapan la leyenda (arriba) y, en el celular, la zona (abajo).
  const caja = el => el.hidden ? null : el.getBoundingClientRect();
  const m = $("mapa").getBoundingClientRect(), ley = caja($("leyenda")), z = movil() && !zona.classList.contains("cerrado") ? caja(zona) : null;
  const margen = { top: (ley ? ley.bottom - m.top : 0) + 30, bottom: (z ? m.bottom - z.top : 0) + 60, left: 40, right: 60 }; // abajo, además, la atribución
  mapa.resaltar(fc, margen).catch(e => console.warn("resalte", e));
}

async function preguntar(id) {
  const p = PREGUNTAS.find(x => x.id === id);
  const yo = ++turno;
  const sigue = () => yo === turno;
  limpiarPregunta(); // mientras se calcula la nueva, no queda nada de la anterior
  try {
    const faltan = p.colecciones.filter(c => !colecciones.get(c)?.enlaces.geoparquet);
    if (faltan.length) throw new Error("faltan capas en el catálogo: " + faltan.join(", "));
    let filas, resumen, fc = { type: "FeatureCollection", features: [] }, mb = 0, motor = 0, segundos = 0, cual = null, sql = "", resalteTarde = null;
    if (p.precalculada) { // no se corre en el navegador: trae sus filas
      ({ filas, resumen } = p.precalculada);
      sql = p.tabla.trim();
    } else {
      resultados.avisar("Preparando…", id);
      const { responder } = await import("./motor.js");
      const r = await responder(p, {
        urlDe: c => colecciones.get(c).enlaces.geoparquet, mbDe: c => colecciones.get(c).mb,
        avisar: texto => { if (sigue()) resultados.avisar(texto, id); }, sigue,
      });
      if (!r || !sigue()) return;
      ({ filas, resumen, fc, mb, motor, segundos, cual, sql, resalteTarde } = r);
    }
    const prendidas = new Set(panel.encendidas());
    for (const c of p.colecciones) {
      if (!prendidas.has(c)) dePregunta.add(c); // las que ya estaban prendidas a mano se quedan así al terminar
      mapa.mostrar(c, true); panel.encender(c);
    }
    if (fc.features.length) dibujar(p, fc, resumen);
    else panel.pintarLeyenda(); // sin geometría que resaltar: solo las capas nuevas en la leyenda
    resultados.respuesta({
      titulo: p.titulo, frase: p.frase(resumen), nota: p.nota, filas,
      sql,
      colecciones: p.colecciones.map(c => ({ titulo: colecciones.get(c).titulo, agents: colecciones.get(c).enlaces.agents })),
      segundos, mb, resaltados: fc.features.length, precalculada: !!p.precalculada, motor, cual,
    });
    // Respondida con el índice: el dibujo llega después (DuckDB lee la geometría) y solo si no hubo otra pregunta.
    if (resalteTarde) resalteTarde().then(f => { if (f && sigue() && f.features.length) dibujar(p, f, resumen); })
      .catch(e => console.warn("resalte", e));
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
  resultados.mostrarPreguntas(PREGUNTAS.map(p => ({ id: p.id, titulo: p.titulo, nivel: p.nivel, lee: p.lee, precalculada: !!p.precalculada })));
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
  if (!ahorroDeDatos())
    mapa.maplibre.once("idle", () => window.requestIdleCallback ? requestIdleCallback(precargar, { timeout: 3000 }) : setTimeout(precargar, 500));
  if (PREGUNTA && PREGUNTAS.some(p => p.id === PREGUNTA)) { abrirZona(true); preguntar(PREGUNTA); }
  if (CHAT) { // el chat solo con ?chat=<Worker local> (Fase 19)
    const { crearChat } = await import("./chat.js");
    crearChat(CHAT, zona, {
      colecciones, urlDe: c => colecciones.get(c).enlaces.geoparquet, mbDe: c => colecciones.get(c).mb,
      dibujar: (fc, leyenda, capas = []) => { // una pregunta de ejemplo en curso se cancela
        turno++; limpiarPregunta();
        const prendidas = new Set(panel.encendidas());
        for (const c of capas) { if (!prendidas.has(c)) dePregunta.add(c); mapa.mostrar(c, true); panel.encender(c); }
        dibujar({ leyenda }, fc, null);
      },
      limpiar: () => { turno++; limpiarPregunta(); },
      mostrarArea: gj => mapa.mostrarArea(gj), // área de estudio subida (feature 027)
      mapaGL: mapa.maplibre, pausarFichas: si => mapa.pausarFichas(si), // dibujar el área (feature 028)
    });
    abrirZona(true);
  }
}

iniciar().catch(e => { console.error(e); avisar("No se pudo cargar el catálogo."); });
