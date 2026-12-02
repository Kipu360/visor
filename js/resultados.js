// Zona de resultados: preguntas de ejemplo, estado y respuesta. No conoce MapLibre ni DuckDB:
// avisa con alPreguntar(id) y alQuitar(), y main.js le pasa lo que tiene que mostrar.
const MAX_FILAS = 20;
const fmt = v => typeof v === "number" ? v.toLocaleString("es-PE", { maximumFractionDigits: 2 }) : v == null ? "" : String(v);

function el(tag, clase, texto) {
  const e = document.createElement(tag);
  if (clase) e.className = clase;
  if (texto != null) e.textContent = texto;
  return e;
}

// MB para leer: con un decimal, y "menos de 0,1 MB" cuando no llega.
const megas = mb => mb < 0.1 ? `menos de ${fmt(0.1)} MB` : `${fmt(Math.round(mb * 10) / 10)} MB`;

export function crearResultados(zona, { alPreguntar, alQuitar, alCerrar }) {
  zona.textContent = "";
  const cab = el("div", "zona-cab");
  const cerrar = el("button", "zona-cerrar", "×"); cerrar.setAttribute("aria-label", "Cerrar preguntas");
  cerrar.addEventListener("click", alCerrar);
  cab.append(el("h2", null, "Preguntas de ejemplo"), cerrar);
  const ayuda = el("p", "zona-ayuda", "Tu navegador cruza las capas con DuckDB, sin servidor. La primera pregunta tarda más: baja el motor y los datos.");
  const lista = el("div", "preguntas");
  const estado = el("p", "zona-estado"); estado.hidden = true; estado.setAttribute("aria-live", "polite");
  const caja = el("section", "respuesta"); caja.hidden = true;
  zona.append(cab, ayuda, lista, estado, caja);
  const botones = new Map();

  function mostrarPreguntas(preguntas) {
    lista.textContent = "";
    for (const p of preguntas) {
      const b = el("button", "pregunta");
      b.dataset.id = p.id;
      b.append(el("span", null, p.titulo), el("small", null, p.precalculada ? `${p.nivel} · precalculada` : `${p.nivel} · lee ${megas(p.lee)}`));
      b.addEventListener("click", () => alPreguntar(p.id));
      b.setAttribute("aria-pressed", "false");
      botones.set(p.id, b);
      lista.append(b);
    }
  }

  function marcar(id) { for (const [k, b] of botones) b.setAttribute("aria-pressed", String(k === id)); }

  function avisar(texto, id) {
    if (id) marcar(id);
    estado.textContent = texto; estado.hidden = !texto; estado.classList.remove("error");
    if (texto) caja.hidden = true;
  }

  function error(texto) {
    estado.textContent = texto; estado.hidden = false; estado.classList.add("error");
    caja.hidden = true;
  }

  function tabla(filas) {
    const envoltura = el("div", "tabla");
    if (!filas.length) { envoltura.append(el("p", null, "Sin filas.")); return envoltura; }
    const t = el("table"), cols = Object.keys(filas[0]);
    const h = t.createTHead().insertRow();
    for (const c of cols) h.append(el("th", null, c.replaceAll("_", " ")));
    const cuerpo = t.createTBody();
    for (const f of filas.slice(0, MAX_FILAS)) {
      const tr = cuerpo.insertRow();
      for (const c of cols) { const td = tr.insertCell(); td.textContent = fmt(f[c]); if (typeof f[c] === "number") td.className = "num"; }
    }
    envoltura.append(t);
    if (filas.length > MAX_FILAS) envoltura.append(el("p", "zona-ayuda", `Se muestran ${MAX_FILAS} de ${filas.length} filas.`));
    return envoltura;
  }

  // r: {titulo, frase, nota, filas, sql, colecciones: [{titulo, agents}], segundos, mb, resaltados, precalculada, motor, cual}
  function respuesta(r) {
    estado.hidden = true;
    caja.textContent = "";
    caja.append(el("h3", null, r.titulo), el("p", "frase", r.frase));
    if (r.nota) caja.append(el("p", "nota", r.nota));
    const partes = [];
    if (r.resaltados) partes.push(`${fmt(r.resaltados)} objetos resaltados en el mapa`);
    if (r.precalculada) partes.push("resultado calculado en el servidor: el navegador no leyó datos");
    else {
      const nombre = r.cual === "liviano" ? "hyparquet" : "DuckDB";
      partes.push(`${fmt(Math.round(r.segundos * 10) / 10)} s con ${nombre}`, r.mb ? `${megas(r.mb)} leídos` : "datos ya en memoria");
      if (r.motor > 0.5) partes.push(`más ${fmt(Math.round(r.motor * 10) / 10)} s para arrancar ${nombre} (solo la primera vez)`);
    }
    caja.append(el("p", "zona-ayuda", partes.join(" · ")));
    caja.append(tabla(r.filas));
    const sql = el("details", "sql");
    const pre = el("pre", null, r.sql.trim());
    const copiar = el("button", "copiar", "Copiar SQL");
    copiar.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(r.sql.trim()); copiar.textContent = "Copiado"; } catch { copiar.textContent = "No se pudo copiar"; }
    });
    sql.append(el("summary", null, "Ver SQL"), pre, copiar);
    caja.append(sql);
    const fuentes = el("p", "zona-ayuda", "Capas usadas: ");
    r.colecciones.forEach((c, i) => {
      if (i) fuentes.append(", ");
      if (c.agents) { const a = el("a", null, c.titulo); a.href = c.agents; a.target = "_blank"; a.rel = "noopener"; fuentes.append(a); }
      else fuentes.append(c.titulo);
    });
    caja.append(fuentes);
    const quitar = el("button", "quitar", "Quitar del mapa");
    quitar.addEventListener("click", () => { caja.hidden = true; marcar(null); alQuitar(); });
    caja.append(quitar);
    caja.hidden = false;
    zona.scrollTop += caja.getBoundingClientRect().top - zona.getBoundingClientRect().top - 8; // que se vea sin desplazarse
  }

  return { mostrarPreguntas, avisar, error, respuesta };
}
