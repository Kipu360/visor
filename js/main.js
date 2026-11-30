// Arranque: junta catálogo, mapa y panel. Es el único archivo que conoce a los tres.
import { CATALOGO, ENCENDIDA, PALETA, TODAS, PANEL_ABIERTO } from "./config.js";
import { cargarCatalogo } from "./catalogo.js";
import { crearMapa } from "./mapa.js";
import { crearPanel } from "./panel.js";

const $ = id => document.getElementById(id);
const estado = $("estado");
const avisar = texto => { estado.textContent = texto; estado.hidden = !texto; };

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

async function iniciar() {
  avisar("Cargando el catálogo…");
  // La lista no espera al mapa base: si el mapa base tarda o falla, el catálogo igual se ve.
  const cols = await cargarCatalogo();
  const color = new Map(cols.map((c, i) => [c.id, PALETA[i % PALETA.length]]));
  cols.forEach(c => colecciones.set(c.id, c));
  panel.pintarLista(cols, id => color.get(id), id => TODAS || id === ENCENDIDA);
  avisar("Cargando el mapa…");
  await mapa.listo;
  const prendidas = new Set(panel.encendidas());
  for (const c of cols) {
    mapa.agregar(c, color.get(c.id));
    mapa.mostrar(c.id, prendidas.has(c.id));
  }
  panel.pintarLeyenda();
  avisar("");
}

iniciar().catch(e => { console.error(e); avisar("No se pudo cargar el catálogo."); });
