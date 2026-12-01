// Panel de capas y leyenda. No conoce MapLibre: avisa con alCambiar y alElegir.
import { MOVIL } from "./config.js";

const miles = n => typeof n === "number" ? n.toLocaleString("es-PE") : "";

function enlace(texto, href) {
  const a = document.createElement("a");
  a.textContent = texto; a.href = href; a.target = "_blank"; a.rel = "noopener";
  return a;
}

// Muestra de color según el tipo de geometría: círculo (punto), raya (línea) o cuadrado con borde (polígono).
function pintarMuestra(el, tipo, color) {
  el.classList.add(tipo || "poligono");
  el.style.background = color;
  if (tipo === "poligono" || !tipo) {
    el.style.background = `color-mix(in srgb, ${color} 40%, transparent)`; // si el navegador no lo entiende, queda el color lleno
    el.style.border = `1.5px solid ${color}`;
  }
}

export function crearPanel({ panel, lista, leyenda, abrir, cerrar }, { alCambiar, alElegir }) {
  const filas = new Map(); // id -> {col, color, caja}

  // En el celular, "Capas" abre y cierra el panel.
  const fijar = abierto => { panel.classList.toggle("cerrado", !abierto); abrir.setAttribute("aria-expanded", String(abierto)); };
  const cerrarEnMovil = () => { if (matchMedia(MOVIL).matches) fijar(false); };
  abrir.addEventListener("click", () => fijar(panel.classList.contains("cerrado")));
  cerrar.addEventListener("click", () => fijar(false));
  fijar(true);

  function fila(col, color, encendida) {
    const div = document.createElement("div"); div.className = "capa";
    const caja = document.createElement("input"); caja.type = "checkbox"; caja.checked = encendida;
    caja.setAttribute("aria-label", "Mostrar " + col.titulo);
    caja.addEventListener("change", () => alCambiar(col.id, caja.checked));
    const muestra = document.createElement("span"); muestra.className = "muestra"; pintarMuestra(muestra, col.tipo, color);
    const texto = document.createElement("div");
    const nombre = document.createElement("div"); nombre.className = "titulo"; nombre.textContent = col.titulo;
    nombre.addEventListener("click", () => { caja.checked = true; alElegir(col.id); cerrarEnMovil(); });
    const datos = document.createElement("div"); datos.className = "datos";
    datos.textContent = [col.objetos ? miles(col.objetos) + " objetos" : "", col.fecha ? "bajada el " + col.fecha : ""].filter(Boolean).join(" · ");
    const enlaces = document.createElement("div"); enlaces.className = "enlaces";
    if (col.enlaces.fuente) enlaces.append(enlace("Fuente oficial", col.enlaces.fuente));
    if (col.enlaces.geoparquet) enlaces.append(enlace("GeoParquet", col.enlaces.geoparquet));
    if (col.enlaces.agents) enlaces.append(enlace("AGENTS.md", col.enlaces.agents));
    texto.append(nombre, datos, enlaces);
    div.append(caja, muestra, texto);
    filas.set(col.id, { col, color, caja });
    return div;
  }

  // Una sección por institución, en orden alfabético.
  function pintarLista(cols, colorDe, encendida) {
    const grupos = new Map();
    for (const col of cols) {
      const inst = col.productores[0] || "Otras";
      if (!grupos.has(inst)) grupos.set(inst, []);
      grupos.get(inst).push(fila(col, colorDe(col.id), encendida(col.id)));
    }
    lista.textContent = "";
    for (const inst of [...grupos.keys()].sort((a, b) => a.localeCompare(b, "es"))) {
      const g = document.createElement("section"); g.className = "grupo";
      const h = document.createElement("h2"); h.textContent = inst;
      g.append(h, ...grupos.get(inst));
      lista.append(g);
    }
  }

  let resalte = null; // {texto, color, borde, tipo} de la respuesta resaltada, o null
  function fijarResalte(r) { resalte = r; pintarLeyenda(); }

  function pintarLeyenda() {
    leyenda.textContent = "";
    if (resalte) {
      const d = document.createElement("div"), s = document.createElement("span");
      s.className = "resalte"; pintarMuestra(s, resalte.tipo, resalte.color);
      if (resalte.borde && resalte.tipo !== "linea") s.style.border = `1.5px solid ${resalte.borde}`; // como el resalte en el mapa
      d.append(s, document.createTextNode(resalte.texto)); leyenda.append(d);
    }
    // Mismo orden que en el mapa, de arriba hacia abajo: puntos, líneas, polígonos.
    const ARRIBA = { punto: 0, linea: 1, poligono: 2 };
    const orden = [...filas.values()].sort((a, b) => (ARRIBA[a.col.tipo] ?? 2) - (ARRIBA[b.col.tipo] ?? 2));
    for (const { col, color, caja } of orden) {
      if (!caja.checked) continue;
      const d = document.createElement("div"), s = document.createElement("span");
      pintarMuestra(s, col.tipo, color); d.append(s, document.createTextNode(col.titulo)); leyenda.append(d);
    }
    leyenda.hidden = !leyenda.childElementCount;
  }

  // Marca o desmarca la casilla de una capa (la prende o apaga quien llama, en el mapa). No cuenta como cambio de la persona.
  const encender = id => { const f = filas.get(id); if (f) f.caja.checked = true; };
  const apagar = id => { const f = filas.get(id); if (f) f.caja.checked = false; };

  const encendidas = () => [...filas.values()].filter(f => f.caja.checked).map(f => f.col.id);

  return { pintarLista, pintarLeyenda, encendidas, encender, apagar, fijarResalte, cerrarEnMovil };
}
