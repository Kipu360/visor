// Elige el motor de cada pregunta y la corre. No toca la página: devuelve filas, resumen, resalte y medidas.
// - liviano (hyparquet, liviano.js): preguntas que vienen como consulta simple (sin geometría), incluidas las que
//   leen el índice de cruces (docs/indice-cruces.md). Si la pregunta además dibuja objetos (resalte), el dibujo sale
//   después con DuckDB, sin frenar la respuesta (resalteTarde).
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
    const url = q => liv.urlArchivo(urlDe, q.capa, q.archivo);
    let filas, resumen;
    if (s.consultas) { // varias lecturas, en paralelo; la pregunta arma su tabla y su resumen
      const nombres = Object.keys(s.consultas);
      const res = await Promise.all(nombres.map(k => liv.correr(s.consultas[k], url(s.consultas[k]), urlDe)));
      if (!sigue()) return null;
      ({ filas, resumen } = s.armar(Object.fromEntries(nombres.map((k, i) => [k, res[i]]))));
    } else {
      filas = await liv.correr(s.tabla, url(s.tabla), urlDe); if (!sigue()) return null;
      const extra = {};
      for (const [k, q] of Object.entries(s.extra || {})) { extra[k] = await liv.correr(q, url(q), urlDe); if (!sigue()) return null; }
      resumen = s.resumen(filas, extra);
    }
    const consultas = s.consultas || { tabla: s.tabla, ...(s.extra || {}) };
    return { cual, filas, resumen, fc, motor, segundos: (performance.now() - t0) / 1000, mb: (liv.bytesLeidos() - b0) / 1048576,
             sql: JSON.stringify(consultas, null, 2),
             resalteTarde: p.resalte ? () => resalteConDuckdb(p, { urlDe, mbDe, sigue }) : null };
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

// Dibujo de una pregunta respondida con el índice: los objetos salen de la geometría, con DuckDB, en segundo plano.
// Devuelve la FeatureCollection, o null si ya se pidió otra pregunta.
async function resalteConDuckdb(p, { urlDe, mbDe, sigue }) {
  const consulta = await import("./consulta.js");
  await consulta.arrancar(); if (!sigue()) return null;
  await consulta.preparar(p.colecciones.map(c => ({ id: c, url: urlDe(c), mb: mbDe(c) }))); if (!sigue()) return null;
  if (p.previa) { await consulta.correr(p.previa); if (!sigue()) return null; }
  const filas = await consulta.correr(p.resalte); if (!sigue()) return null;
  return { type: "FeatureCollection", features: filas.map(r => ({ type: "Feature", properties: { nombre: r.nombre }, geometry: JSON.parse(r.geojson) })) };
}
