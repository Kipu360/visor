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
    let t0 = performance.now(), motor = 0;
    let filas, resumen, fc = { type: "FeatureCollection", features: [] }, mb = 0;
    if (p.precalculada) { // no se corre en el navegador: trae sus filas
      ({ filas, resumen } = p.precalculada);
    } else {
      resultados.avisar("Preparando…", id);
      const consulta = await import("./consulta.js"); // DuckDB se carga recién aquí, no al abrir el visor
      await consulta.arrancar(); // los MB y segundos de DuckDB y spatial no cuentan como de la pregunta
      motor = (performance.now() - t0) / 1000; t0 = performance.now();
      if (!sigue()) return;
      const b0 = consulta.bytesLeidos();
      await consulta.preparar(p.colecciones.map(c => ({ id: c, url: colecciones.get(c).enlaces.geoparquet, mb: colecciones.get(c).mb })),
        texto => { if (sigue()) resultados.avisar(texto, id); });
      if (!sigue()) return;
      resultados.avisar("Calculando…", id);
      // Entre consulta y consulta se mira si ya se pidió otra pregunta, para no dejarla esperando.
      if (p.previa) { await consulta.correr(p.previa); if (!sigue()) return; }
      filas = await consulta.correr(p.tabla); if (!sigue()) return;
      resumen = (await consulta.correr(p.resumen))[0]; if (!sigue()) return;
      if (p.resalte) {
        const resalte = await consulta.correr(p.resalte); if (!sigue()) return;
        fc.features = resalte.map(r => ({ type: "Feature", properties: { nombre: r.nombre }, geometry: JSON.parse(r.geojson) }));
      }
      mb = (consulta.bytesLeidos() - b0) / 1048576;
    }
    for (const c of p.colecciones) { mapa.mostrar(c, true); panel.encender(c); }
    if (fc.features.length) {
      panel.fijarResalte({ texto: p.leyenda || "Resultado de la pregunta", color: RESALTE.relleno });
      // El acercamiento deja libre lo que tapan la leyenda (arriba) y, en el celular, la zona (abajo).
      const caja = el => el.hidden ? null : el.getBoundingClientRect();
      const m = $("mapa").getBoundingClientRect(), ley = caja($("leyenda")), z = movil() && !zona.classList.contains("cerrado") ? caja(zona) : null;
      const margen = { top: (ley ? ley.bottom - m.top : 0) + 30, bottom: (z ? m.bottom - z.top : 0) + 60, left: 40, right: 60 }; // abajo, además, la atribución
      mapa.resaltar(fc, margen).catch(e => console.warn("resalte", e));
    } else { mapa.limpiarResalte(); panel.fijarResalte(null); } // sin geometría que mostrar: se borra el resalte anterior
    resultados.respuesta({
      titulo: p.titulo, frase: p.frase(resumen), nota: p.nota, filas,
      sql: [p.previa, p.tabla].filter(Boolean).map(x => x.trim()).join(";\n\n") + (p.precalculada ? "" : ";"),
      colecciones: p.colecciones.map(c => ({ titulo: colecciones.get(c).titulo, agents: colecciones.get(c).enlaces.agents })),
      segundos: (performance.now() - t0) / 1000, mb, resaltados: fc.features.length, precalculada: !!p.precalculada, motor,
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
}

iniciar().catch(e => { console.error(e); avisar("No se pudo cargar el catálogo."); });
