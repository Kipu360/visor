// Elige con qué archivo leer una zona de una capa: FlatGeobuf ("fgb") o GeoParquet con hyparquet ("geoparquet").
// Feature 026 (Fase 23). Todavía no la usa el visor: la conecta la feature siguiente, junto con publicar los FlatGeobuf
// y la guía. Ver docs/elegir-formato.md.
//
// La regla estima el tiempo de cada camino con una red 4G (1,6 Mbit/s y 150 ms por pedido) usando solo la guía de la capa
// (pruebas/formatos/guia.json, de scripts/guia_formato.py), sin bajar datos:
//   FlatGeobuf  baja los objetos cuya caja toca la caja de la zona: los objetos grandes (con su caja en la guía) más la
//               parte de cada celda de 0,25° que cubre la caja; unos 6 pedidos.
//   GeoParquet  baja el pie y los grupos de filas cuya caja toca la caja de la zona; 3 pedidos más uno por grupo.
// Elige el menor. En las zonas de prueba de la 026 acierta en 98,5 % de los casos (scripts/regla_formato.py).

const LATENCIA = 0.15, ANCHO = 1.6384e6 / 8;

const cruza = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

// guiaCapa: la entrada de la capa en la guía; caja: [oeste, sur, este, norte]; celda: grados de la grilla de la guía.
export function estimar(guiaCapa, caja, celda) {
  const [x0, y0, x1, y1] = caja;
  let bc = 0;
  for (const o of guiaCapa.grandes) if (cruza(o, caja)) bc += o[4];
  for (let i = Math.floor(x0 / celda); i <= Math.floor(x1 / celda); i++)
    for (let j = Math.floor(y0 / celda); j <= Math.floor(y1 / celda); j++) {
      const b = guiaCapa.grilla[`${i},${j}`];
      if (!b) continue;
      const cx0 = i * celda, cy0 = j * celda;
      const fx = Math.max(0, Math.min(x1, cx0 + celda) - Math.max(x0, cx0)) / celda;
      const fy = Math.max(0, Math.min(y1, cy0 + celda) - Math.max(y0, cy0)) / celda;
      bc += b * fx * fy;
    }
  const tocados = guiaCapa.grupos.filter(g => g.caja === null || cruza(g.caja, caja));
  const bd = 65536 + tocados.reduce((s, g) => s + g.bytes, 0);
  return { fgb: 6 * LATENCIA + bc / ANCHO, geoparquet: (3 + tocados.length) * LATENCIA + bd / ANCHO, bytes_fgb: bc, bytes_geoparquet: bd };
}

// Sin caja (preguntas por atributo, sin zona) siempre GeoParquet: FlatGeobuf tendría que bajar el archivo entero.
export function elegirFormato(guia, capa, caja) {
  const g = guia?.capas?.[capa];
  if (!g || !caja) return "geoparquet";
  const e = estimar(g, caja, guia.celda_grados);
  return e.fgb < e.geoparquet ? "fgb" : "geoparquet";
}
