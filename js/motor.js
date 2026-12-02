// Elige el motor de cada pregunta y la corre. No toca la página: devuelve filas, resumen, resalte y medidas.
// - liviano (hyparquet, liviano.js): preguntas que vienen como consulta simple (sin geometría).
// - DuckDB (consulta.js): preguntas en SQL, que cruzan o miden geometrías.
// La regla está aquí, en código; el chat (Fase 19) la usará igual. Ver docs/motores-del-visor.md.
import { MOTOR } from "./config.js";

export function elegir(p) {
  return p.simple && MOTOR !== "duckdb" ? "liviano" : "duckdb";
}

// p: la pregunta (preguntas.js). urlDe(id): URL del GeoParquet de una colección. mbDe(id): su peso en MiB.
// avisar(texto): estado para la persona. sigue(): false si ya se pidió otra pregunta.
export async function responder(p, { urlDe, mbDe, avisar, sigue }) {
  const cual = elegir(p);
  let t0 = performance.now(), motor = 0;
  const fc = { type: "FeatureCollection", features: [] };
  if (cual === "liviano") {
    const liv = await import("./liviano.js");
    await liv.arrancar();
    motor = (performance.now() - t0) / 1000; t0 = performance.now();
    if (!sigue()) return null;
    const b0 = liv.bytesLeidos();
    avisar("Calculando…");
    const s = p.simple;
    const filas = await liv.correr(s.tabla, urlDe(s.tabla.capa)); if (!sigue()) return null;
    const extra = {};
    for (const [k, q] of Object.entries(s.extra || {})) { extra[k] = await liv.correr(q, urlDe(q.capa)); if (!sigue()) return null; }
    return { cual, filas, resumen: s.resumen(filas, extra), fc, motor, segundos: (performance.now() - t0) / 1000,
             mb: (liv.bytesLeidos() - b0) / 1048576, sql: JSON.stringify({ tabla: s.tabla, ...(s.extra ? { extra: s.extra } : {}) }, null, 2) };
  }
  const consulta = await import("./consulta.js"); // DuckDB se carga recién aquí (o en la precarga), no al abrir el visor
  await consulta.arrancar(); // los MB y segundos de DuckDB y spatial no cuentan como de la pregunta
  motor = (performance.now() - t0) / 1000; t0 = performance.now();
  if (!sigue()) return null;
  const b0 = consulta.bytesLeidos();
  await consulta.preparar(p.colecciones.map(c => ({ id: c, url: urlDe(c), mb: mbDe(c) })), avisar);
  if (!sigue()) return null;
  avisar("Calculando…");
  // Entre consulta y consulta se mira si ya se pidió otra pregunta, para no dejarla esperando.
  if (p.previa) { await consulta.correr(p.previa); if (!sigue()) return null; }
  const filas = await consulta.correr(p.tabla); if (!sigue()) return null;
  const resumen = (await consulta.correr(p.resumen))[0]; if (!sigue()) return null;
  if (p.resalte) {
    const resalte = await consulta.correr(p.resalte); if (!sigue()) return null;
    fc.features = resalte.map(r => ({ type: "Feature", properties: { nombre: r.nombre }, geometry: JSON.parse(r.geojson) }));
  }
  return { cual, filas, resumen, fc, motor, segundos: (performance.now() - t0) / 1000,
           mb: (consulta.bytesLeidos() - b0) / 1048576, sql: [p.previa, p.tabla].filter(Boolean).map(x => x.trim()).join(";\n\n") + ";" };
}
