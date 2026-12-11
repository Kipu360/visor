// Chat del visor: la persona escribe, el Worker llama a Claude y el navegador corre las herramientas que pide.
// La conversación vive aquí (se manda completa en cada turno, con los bloques del modelo tal cual).
// Solo aparece con ?chat=<url del Worker> (config.js). Ver specs/features/022-chat-en-el-visor/.
import { crearHerramientas } from "./herramientas.js";
import { leerArea, validarArea } from "./area.js";

const MAX_TURNOS = 8; // pedidos de herramientas por pregunta
// Fase 21: una respuesta que se rinde. Antes de aceptarla, el modelo tiene que haber buscado con buscar_valor.
const ABANDONA = /no (puedo|es posible|se puede) (responder|contar|saber|calcular|decir|separar|determinar|identificar)|no (hay|existe|tengo) (una |ninguna )?capa|el cat[aá]logo no (tiene|incluye|contiene|trae)|no (est[aá]|aparece)n? en el cat[aá]logo|no tengo (datos|forma|manera|c[oó]mo)/i;
const AVISO_BUSCAR = "Antes de decir que no se puede, usa buscar_valor con las palabras clave de la pregunta (lugares, nombres, temas) " +
  "y revisa si el dato está dentro de una columna de alguna capa. Responde de nuevo, completo, como si fuera la primera vez.";
// Se rinde si lo dice en su primer párrafo, donde va la respuesta: un "el catálogo no tiene X" más abajo suele ser la
// explicación de una respuesta que sí da el dato por otro camino.
const seRinde = texto => ABANDONA.test((String(texto).trim().split(/\n\s*\n/).find(b => b.trim()) || "").slice(0, 400));
// Hay pistas si alguna búsqueda encontró algo para TODOS sus términos: el dato parece estar y el modelo se rindió igual.
// Si un término no aparece en ningún lado ("colegio"), el "no hay" es creíble y no se escala.
function pistas(busquedas) {
  return busquedas.some(({ terminos, resultado }) => {
    const ts = Array.isArray(terminos) ? terminos : [terminos];
    const con = new Set(["coincidencias", "columnas", "capas"].flatMap(k => (resultado[k] || []).map(x => x.termino)));
    return ts.length > 0 && ts.every(t => con.has(t));
  });
}
const AVISO = nums => `Revisa tu respuesta: estos números no aparecen en ningún resultado de tus herramientas: ${nums.join(", ")}. ` +
  "Si salen de una cuenta tuya, hazla con una herramienta; si no, quítalos. Responde de nuevo, completo, como si fuera " +
  "la primera vez: no repitas los números quitados ni expliques la corrección.";

// Números de un texto, con coma o punto como decimal o como miles (todas las lecturas posibles).
function numeros(texto) {
  const out = new Set();
  for (const tok of String(texto).match(/\d[\d.,\u00a0\u202f ]*\d|\d/g) || []) {
    const t = tok.replace(/[\u00a0\u202f ]/g, "").replace(/^[.,]+|[.,]+$/g, "");
    for (const [dec, mil] of [[".", ","], [",", "."]]) {
      const s = t.split(mil).join("");
      if (s.split(dec).length > 2) continue;
      const x = Number(s.replace(dec, "."));
      if (!Number.isNaN(x)) out.add(x);
    }
  }
  return out;
}

// Números de la respuesta sin respaldo en los resultados de las herramientas ni en la pregunta (feature 023).
// Un número escrito con separadores ("5.284") tiene varias lecturas: basta con que una tenga respaldo.
// Proyecciones (EPSG:32718) y horas no son resultados.
function sinRespaldo(texto, pregunta, resultados) {
  const base0 = [...new Set([...numeros(pregunta), ...resultados.flatMap(r => [...numeros(r)])])];
  // también vale la suma de dos números con respaldo (32 917 en blanco + 1 482 nulos = 34 399 sin cuenca)
  const grandes = base0.filter(b => Math.abs(b) >= 10).sort((a, b) => a - b).slice(0, 400);
  const base = [...new Set([...base0, ...grandes.flatMap((a, i) => grandes.slice(i).map(b => a + b))])];
  const respaldado = x => base.some(b => Math.abs(x - b) <= Math.max(0.006 * Math.abs(b), 0.051) || Math.abs(Math.round(b) - x) < 0.51);
  const limpio = String(texto).replace(/EPSG:\s*\d+|OGC:CRS\d+|\b\d{1,2}:\d{2}(:\d{2})?\b/g, " ");
  const malos = [];
  for (const tok of limpio.match(/\d[\d.,\u00a0\u202f ]*\d|\d/g) || []) {
    const lecturas = [...numeros(tok)];
    if (!lecturas.length || lecturas.every(x => x < 10 && Number.isInteger(x))) continue; // cardinales chicos
    if (!lecturas.some(respaldado)) malos.push(tok.trim()); // tal como está escrito en la respuesta
  }
  return [...new Set(malos)];
}

// Markdown mínimo de las respuestas (párrafos, listas con "- ", **negrita** y `código`), armado con nodos:
// el texto del modelo nunca pasa por innerHTML.
function enLinea(padre, texto) {
  for (const parte of texto.split(/(\*\*[^*]+\*\*|`[^`]+`)/)) {
    if (!parte) continue;
    if (parte.startsWith("**") && parte.endsWith("**")) padre.append(el("strong", null, parte.slice(2, -2)));
    else if (parte.startsWith("`") && parte.endsWith("`")) padre.append(el("code", null, parte.slice(1, -1)));
    else padre.append(document.createTextNode(parte));
  }
}
function markdown(texto) {
  const caja = el("div", "chat-texto");
  let lista = null;
  for (const linea of texto.split("\n")) {
    const item = linea.match(/^\s*[-*]\s+(.*)$/);
    if (item) {
      if (!lista) { lista = el("ul"); caja.append(lista); }
      const li = el("li"); enLinea(li, item[1]); lista.append(li);
    } else {
      lista = null;
      if (linea.trim()) { const p = el("p"); enLinea(p, linea); caja.append(p); }
    }
  }
  return caja;
}

function el(tag, clase, texto) {
  const e = document.createElement(tag);
  if (clase) e.className = clase;
  if (texto != null) e.textContent = texto;
  return e;
}

// url: el Worker. contenedor: donde va la zona del chat. ctx: lo que necesitan las herramientas (herramientas.js).
export function crearChat(url, contenedor, ctx) {
  let area = null; // área de estudio subida o dibujada: { nombre, geojson, km2, caja, origen }. No sale del navegador (027, 028).
  ctx = { ...ctx, area: () => area };
  const herramientas = crearHerramientas(ctx);
  let mensajes = [];
  let ocupado = false;

  const zona = el("section", "chat");
  zona.append(el("h2", null, "Pregúntale a las capas"));
  const lista = el("div", "chat-mensajes"); lista.setAttribute("aria-live", "polite");
  const form = el("form", "chat-form");
  const entrada = el("textarea"); entrada.rows = 2; entrada.placeholder = "Por ejemplo: ¿cuántos sismos hubo dentro de la RN de Paracas?";
  entrada.setAttribute("aria-label", "Tu pregunta");
  const enviar = el("button", null, "Preguntar"); enviar.type = "submit";
  const nueva = el("button", "chat-nueva", "Nueva conversación"); nueva.type = "button";
  form.append(entrada, enviar, nueva);
  // Área de estudio: un GeoJSON subido (feature 027) o dibujada en el mapa (feature 028). Una sola a la vez.
  const AYUDA = "Sube un GeoJSON con polígonos (hasta 5 MB) o dibuja el área en el mapa";
  const NOMBRES = { poligono: "polígono", rectangulo: "rectángulo", circulo: "círculo" };
  const boton = (texto, oculto = false) => { const b = el("button", null, texto); b.type = "button"; b.hidden = oculto; return b; };
  const filaArea = el("div", "chat-area");
  const archivo = el("input"); archivo.type = "file"; archivo.accept = ".geojson,.json,application/geo+json,application/json"; archivo.hidden = true;
  const subir = boton("Subir área de estudio");
  const dibujarBtn = boton("Dibujar área"); dibujarBtn.setAttribute("aria-expanded", "false");
  const quitar = boton("Quitar", true);
  const descargar = boton("Descargar", true);
  const infoArea = el("span", "zona-ayuda", AYUDA);
  // Las formas y los controles mientras se dibuja
  const filaDibujo = el("div", "chat-area chat-dibujo"); filaDibujo.hidden = true;
  const formas = Object.entries(NOMBRES).map(([f, n]) => { const b = boton(n[0].toUpperCase() + n.slice(1)); b.dataset.forma = f; return b; });
  const deshacerBtn = boton("Deshacer punto", true), cerrarBtn = boton("Cerrar", true), cancelarBtn = boton("Cancelar", true);
  filaDibujo.append(...formas, deshacerBtn, cerrarBtn, cancelarBtn);
  filaArea.append(subir, dibujarBtn, quitar, descargar, infoArea, archivo);
  subir.addEventListener("click", () => { dibujo?.cancelar(); archivo.click(); });
  quitar.addEventListener("click", () => fijarArea(null));
  descargar.addEventListener("click", () => {
    if (!area) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([textoArea()], { type: "application/geo+json" }));
    a.download = area.origen === "dibujada" ? "area-dibujada.geojson" : "area-estudio.geojson";
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  archivo.addEventListener("change", async () => {
    const f = archivo.files[0]; archivo.value = "";
    if (!f) return;
    infoArea.textContent = "Leyendo el área…";
    try { fijarArea(await leerArea(f)); }
    catch (e) { infoArea.textContent = `No se pudo usar el archivo: ${e.message || e}`; }
  });

  let dibujo = null; // dibujo.js, al primer uso
  dibujarBtn.addEventListener("click", () => {
    const abrir = filaDibujo.hidden;
    if (!abrir) dibujo?.cancelar();
    filaDibujo.hidden = !abrir; dibujarBtn.setAttribute("aria-expanded", String(abrir));
    if (abrir) infoArea.textContent = "Elige la forma y marca sus puntos en el mapa";
    else if (!area) infoArea.textContent = AYUDA;
  });
  for (const b of formas) b.addEventListener("click", () => empezarDibujo(b.dataset.forma));
  deshacerBtn.addEventListener("click", () => dibujo?.deshacer());
  cerrarBtn.addEventListener("click", () => dibujo?.cerrar());
  cancelarBtn.addEventListener("click", () => dibujo?.cancelar());

  const AYUDA_FORMA = {
    poligono: "Un clic por punto; cierra con doble clic, en el primer punto, con Enter o con Cerrar",
    rectangulo: "Clic en dos esquinas opuestas",
    circulo: "Clic en el centro y otro en el borde",
  };
  let sesion = 0; // si se elige otra forma a mitad de un dibujo, el anterior se cancela sin tocar los botones del nuevo
  async function empezarDibujo(forma) {
    if (!ctx.mapaGL) return null;
    const mia = ++sesion;
    if (!dibujo) {
      const { crearDibujo } = await import("./dibujo.js");
      dibujo = crearDibujo(ctx.mapaGL, { pausarFichas: ctx.pausarFichas });
    }
    const n = NOMBRES[forma];
    for (const b of formas) b.setAttribute("aria-pressed", String(b.dataset.forma === forma));
    deshacerBtn.hidden = cerrarBtn.hidden = forma !== "poligono"; cancelarBtn.hidden = false;
    infoArea.textContent = AYUDA_FORMA[forma];
    document.body.classList.add("dibujando"); // en el celular, el chat se encoge a las filas del área (visor.css)
    let medida = 0;
    const r = await dibujo.empezar(forma, {
      validar: g => validarArea(g, `Área dibujada (${n})`, { origen: "dibujada", exigirValida: true }),
      avisar: texto => { infoArea.textContent = texto; },
      cambio: async (g, puntos) => { // el área en vivo
        const yo = ++medida;
        if (!g) { infoArea.textContent = puntos ? `${puntos} punto${puntos > 1 ? "s" : ""}. ${AYUDA_FORMA[forma]}` : AYUDA_FORMA[forma]; return; }
        const { describirArea } = await import("./zona.js");
        const d = await describirArea(g).catch(() => null);
        if (d && yo === medida && dibujo.activo()) infoArea.textContent = `${d.km2.toLocaleString("es-PE")} km²${d.valida ? "" : " (se cruza a sí mismo)"}`;
      },
    });
    medida++;
    if (mia !== sesion) return r;
    document.body.classList.remove("dibujando");
    for (const b of formas) b.removeAttribute("aria-pressed");
    deshacerBtn.hidden = cerrarBtn.hidden = cancelarBtn.hidden = true;
    if (r) { filaDibujo.hidden = true; dibujarBtn.setAttribute("aria-expanded", "false"); fijarArea(r); }
    else infoArea.textContent = area ? resumen(area) : AYUDA;
    return r;
  }

  const resumen = a => `${a.nombre}: ${a.km2.toLocaleString("es-PE")} km²`;
  const textoArea = () => JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature",
    properties: { nombre: area.nombre, km2: area.km2, origen: area.origen }, geometry: area.geojson }] });
  function fijarArea(a) {
    area = a;
    quitar.hidden = descargar.hidden = !a;
    infoArea.textContent = a ? resumen(a) : AYUDA;
    ctx.mostrarArea?.(a ? a.geojson : null);
  }
  zona.append(lista, form, filaArea, filaDibujo);
  contenedor.prepend(zona);

  nueva.addEventListener("click", () => { if (!ocupado) { mensajes = []; lista.textContent = ""; ctx.limpiar?.(); } });
  form.addEventListener("submit", e => { e.preventDefault(); const t = entrada.value.trim(); if (t && !ocupado) { entrada.value = ""; preguntar(t).catch(() => {}); } });
  entrada.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });

  // turno = 0 en el primer pedido de cada pregunta: el Worker solo clasifica (router) y cuenta preguntas ahí
  async function turno(nivel = 1, n = 0) {
    const r = await fetch(`${url}/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: mensajes, nivel, turno: n }) });
    const d = await r.json().catch(() => ({ error: `el Worker respondió ${r.status}` }));
    if (!r.ok) throw new Error(d.error || `el Worker respondió ${r.status}`);
    return d;
  }

  // Una vuelta de la pregunta en un nivel: bucle de herramientas, chequeo de números y de abstención.
  // Devuelve { escalar: motivo | null }. Escribe en medido y pasos.
  async function resolver(texto, nivel, estado, medido, pasos) {
    const largo = mensajes.length;
    const resultadosTexto = []; // lo que devolvieron las herramientas (respaldo de los números)
    const busquedas = []; // [{terminos, resultado}] de buscar_valor
    let revisado = false, pidioBuscar = false, escalar = null;
    mensajes.push({ role: "user", content: texto });
    try {
      for (let i = 0; i <= MAX_TURNOS + 2; i++) {
        const d = await turno(nivel, i);
        medido.turnos += 1; medido.usd += d.usd || 0;
        medido.entrada += d.usage.input_tokens; medido.salida += d.usage.output_tokens;
        medido.cache_lectura += d.usage.cache_read_input_tokens || 0; medido.cache_escritura += d.usage.cache_creation_input_tokens || 0;
        medido.stop_reason = d.stop_reason;
        if (d.router) medido.router = d.router; // "fuera": el Worker respondió sin llamar al agente
        mensajes.push({ role: "assistant", content: d.content });
        if (d.stop_reason !== "tool_use") {
          medido.texto = d.content.filter(b => b.type === "text").map(b => b.text).join("\n").trim();
          if (d.stop_reason === "refusal" || d.router) { medido.texto = medido.texto || "No puedo responder esa pregunta."; break; }
          const malos = sinRespaldo(medido.texto, texto, resultadosTexto);
          if (malos.length && !revisado && i < MAX_TURNOS + 1) { // una sola vuelta de corrección
            revisado = true; medido.sin_respaldo = malos;
            estado.textContent = "Revisando los números…";
            mensajes.push({ role: "user", content: AVISO(malos) });
            continue;
          }
          if (seRinde(medido.texto)) { // se rinde: ¿buscó antes?
            medido.abstencion = { busco: busquedas.length > 0 };
            if (!busquedas.length && !pidioBuscar && i < MAX_TURNOS + 1) {
              pidioBuscar = true;
              estado.textContent = "Buscando el dato en las capas…";
              mensajes.push({ role: "user", content: AVISO_BUSCAR });
              continue;
            }
            if (pistas(busquedas)) escalar = "se rindió aunque buscar_valor encontró pistas";
          }
          if (malos.length) {
            medido.aviso = malos; escalar = escalar || "números sin respaldo";
            medido.texto += `\n\n⚠ Estos números no tienen respaldo en una consulta: ${malos.join(", ")}.`;
          }
          break;
        }
        if (i >= MAX_TURNOS) { // tope: las herramientas pedidas se contestan con un aviso y el modelo tiene un turno más
          const usos = d.content.filter(b => b.type === "tool_use");
          mensajes.push({ role: "user", content: usos.map(u => ({ type: "tool_result", tool_use_id: u.id, content: "Tope de consultas alcanzado: responde con lo que ya tienes.", is_error: true })) });
          if (i === MAX_TURNOS + 2) { // ni así: se cierra sin respuesta, con la conversación en orden
            medido.texto = "No llegué a una respuesta con las consultas permitidas.";
            mensajes.push({ role: "assistant", content: [{ type: "text", text: medido.texto }] });
          }
          continue;
        }
        const resultados = [];
        for (const u of d.content.filter(b => b.type === "tool_use")) { // una a la vez: DuckDB usa una sola conexión
          estado.textContent = `Consultando (${u.name})…`;
          medido.herramientas.push(u.name);
          const t0 = performance.now();
          try {
            const res = await herramientas[u.name](u.input);
            resultados.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(res) });
            resultadosTexto.push(JSON.stringify(res));
            if (u.name === "buscar_valor") busquedas.push({ terminos: u.input.terminos, resultado: res });
            pasos.push({ nombre: u.name, entrada: u.input, segundos: (performance.now() - t0) / 1000, mb: res.mb_leidos, ok: true, nivel });
          } catch (e) {
            resultados.push({ type: "tool_result", tool_use_id: u.id, content: `Error: ${e.message || e}`, is_error: true });
            pasos.push({ nombre: u.name, entrada: u.input, segundos: (performance.now() - t0) / 1000, ok: false, error: String(e.message || e), nivel });
          }
        }
        mensajes.push({ role: "user", content: resultados });
      }
    } catch (e) {
      medido.error = String(e.message || e);
      mensajes.length = largo; // la pregunta que falló no queda a medias en la conversación
    }
    return { escalar: nivel === 1 ? escalar : null };
  }

  // Corre una pregunta hasta la respuesta. Devuelve lo medido (lo usan las pruebas: window.__chat).
  async function preguntar(texto) {
    ocupado = true; enviar.disabled = true;
    const yo = el("p", "chat-yo", texto);
    lista.append(yo);
    lista.scrollTop = yo.offsetTop - lista.offsetTop; // la pregunta nueva arriba, entera
    const estado = el("p", "chat-estado", "Pensando…"); lista.append(estado);
    const pasos = [];
    const medido = { texto: "", turnos: 0, usd: 0, entrada: 0, cache_lectura: 0, cache_escritura: 0, salida: 0, herramientas: [], stop_reason: null, error: null };
    const largo = mensajes.length;
    // nivel 1 (Haiku); si se rinde con pistas o deja números sin respaldo, la pregunta se repite en el nivel 2 (Fase 21)
    // Si hay un área subida o dibujada, el modelo sabe que existe (nombre, área y caja); su geometría no sale del navegador.
    if (area) texto = `${texto}\n\n[Área de estudio ${area.origen === "dibujada" ? "dibujada en el mapa" : "subida"}: "${area.nombre}", ${area.km2} km², caja [${area.caja.join(", ")}]. ` +
      "Para lo que cae dentro, usa en_zona con zona='area'.]";
    let r1 = await resolver(texto, 1, estado, medido, pasos);
    if (r1.escalar && !medido.error) {
      const guardado = mensajes.slice();
      mensajes.length = largo;
      estado.textContent = "Consultando con un modelo mayor…";
      const antes = { texto: medido.texto, aviso: medido.aviso };
      medido.escalada = { motivo: r1.escalar, texto_antes: antes.texto };
      try {
        medido.texto = ""; medido.aviso = undefined; medido.abstencion = undefined;
        await resolver(texto, 2, estado, medido, pasos);
        if (medido.error) throw new Error(medido.error);
      } catch (e) { // sin escalada (límite del día o error): queda la respuesta del nivel 1, con su aviso
        medido.error = null; mensajes.length = 0; mensajes.push(...guardado);
        medido.texto = antes.texto; medido.aviso = antes.aviso; medido.escalada.error = String(e.message || e);
      }
    }
    estado.remove();
    if (medido.error) lista.append(el("p", "chat-error", `No se pudo responder: ${medido.error}`));
    else {
      const r = el("div", "chat-respuesta");
      r.append(markdown(medido.texto || "Sin respuesta."));
      const det = el("details", "chat-como"); det.append(el("summary", null, `Cómo se calculó (${pasos.length} consultas)`));
      det.addEventListener("toggle", () => { if (det.open) det.scrollIntoView({ block: "nearest", behavior: "smooth" }); });
      for (const p of pasos) {
        const q = p.entrada.sql || p.entrada.consulta || p.entrada.id || p.entrada.texto || (p.nombre === "buscar_capas" ? "(todas)" : "");
        det.append(el("p", null, `${p.nivel === 2 ? "modelo mayor · " : ""}${p.nombre}${p.ok ? "" : " (error)"} · ${p.segundos.toFixed(1)} s${p.mb != null ? ` · ${p.mb} MB` : ""}`));
        const cuerpo = p.ok ? q : `${q}\n${p.error}`.trim();
        if (cuerpo) det.append(el("pre", null, cuerpo));
      }
      if (medido.escalada && !medido.escalada.error) r.append(el("p", "zona-ayuda", "Respondió un modelo mayor: el primero no llegó a una respuesta segura."));
      r.append(det, el("p", "zona-ayuda", `${medido.turnos} turnos · ${medido.entrada + medido.cache_lectura + medido.cache_escritura} tokens de entrada (${medido.cache_lectura} de caché) · ${medido.salida} de salida · ${medido.usd.toFixed(4)} USD`));
      lista.append(r);
    }
    lista.scrollTop = yo.offsetTop - lista.offsetTop; // la pregunta y el comienzo de la respuesta a la vista
    ocupado = false; enviar.disabled = false;
    return { ...medido, pasos };
  }

  window.__chat = { preguntar, herramientas, fijarArea, area: () => area, empezarDibujo, dibujo: () => dibujo, textoArea: () => (area ? textoArea() : null), reiniciar: () => { mensajes = []; lista.textContent = ""; } }; // para las pruebas
  return { preguntar };
}
