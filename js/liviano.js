// Motor liviano: hyparquet. Lee por rangos, en paralelo, solo las columnas que pide una consulta simple,
// y hace la cuenta en JavaScript. Pesa ~100 KB, contra ~10 MB de DuckDB. No toca la página.
// Ver specs/features/021-hyparquet/ y docs/motores-del-visor.md.
//
// Consulta simple (JSON):
//   { capa, archivo,                                               // archivo: uno del índice de cruces de la capa
//                                                                  //   ("puente-<otra>" o "celdas"); sin él, su GeoParquet
//     op: "contar" | "distintos" | "agrupar" | "leer", como,       // como: nombre de la columna del resultado
//     columna,                                                     // distintos: la columna
//     columnas,                                                    // leer: columnas que devuelve, más `n` (número de fila, desde 0)
//     por, medida: { op: "contar" | "sumar", columna, como },      // agrupar: por qué columna y qué se calcula
//     filtro: [ { columna, igual } | { columna, en: [...] } | { columna, desde, hasta } | { columna, vacio: true|false }
//               | { columna, de: { capa, filtro: [...] } } ],      // de: el valor es el número de fila de otra capa que cumple su filtro
//     caja: [oeste, sur, este, norte],                             // solo filas cuya caja (bbox) toca la caja
//     orden: "desc" | "asc", limite }                              // agrupar: orden por la medida
const HYPARQUET = "1.33.1", COMPRESORES = "1.1.3"; // versiones fijas (jsDelivr)
const RENOVAR_MS = 45 * 60 * 1000; // la dirección firmada del CDN dura 60 minutos

let lib = null;
const archivos = new Map(); // url -> promesa de {file, metadata, desde}
let bytes = 0;

export const bytesLeidos = () => bytes;

// URL de un archivo del índice de cruces de una capa: <capa>.<archivo>.parquet, al lado de su GeoParquet.
export function urlArchivo(urlDe, capa, archivo) {
  const u = urlDe(capa);
  return archivo ? u.replace(/\.parquet$/, `.${archivo}.parquet`) : u;
}

// Carga hyparquet y sus descompresores (zstd) la primera vez.
export function arrancar() {
  if (!lib) {
    lib = Promise.all([
      import(`https://cdn.jsdelivr.net/npm/hyparquet@${HYPARQUET}/+esm`),
      import(`https://cdn.jsdelivr.net/npm/hyparquet-compressors@${COMPRESORES}/+esm`),
    ]).then(([h, c]) => ({ ...h, compressors: c.compressors }));
    lib.catch(() => { lib = null; });
  }
  return lib;
}

// Abre un GeoParquet: resuelve la dirección del CDN (como consulta.js) y lee su pie de metadatos.
function abrir(url) {
  const previo = archivos.get(url);
  if (previo) return previo.then(a => (Date.now() - a.desde > RENOVAR_MS ? (archivos.delete(url), abrir(url)) : a));
  const p = (async () => {
    const { parquetMetadataAsync } = await arrancar();
    const r = await fetch(url, { headers: { Range: "bytes=0-0" } });
    if (r.status !== 206) throw new Error(`${url}: no acepta rangos (${r.status})`);
    await r.arrayBuffer();
    const total = Number(r.headers.get("content-range").split("/")[1]);
    const directa = r.url;
    const file = {
      byteLength: total,
      async slice(ini, fin = total) {
        const rr = await fetch(directa, { headers: { Range: `bytes=${ini}-${fin - 1}` } });
        if (!rr.ok) throw new Error(`${url}: ${rr.status}`);
        const b = await rr.arrayBuffer();
        bytes += b.byteLength;
        return b;
      },
    };
    // Primera lectura del pie: 64 KB en vez de los 512 KB por defecto (en 4G son ~2 s menos). Si el pie es más grande,
    // hyparquet pide lo que falte.
    return { file, metadata: await parquetMetadataAsync(file, { initialFetchSize: 1 << 16 }), desde: Date.now() };
  })();
  archivos.set(url, p);
  p.catch(() => archivos.delete(url));
  return p;
}

const num = v => (typeof v === "bigint" ? Number(v) : v);
const vacio = v => v == null || (typeof v === "string" && v.trim() === "");

function pasa(fila, f) {
  const v = num(fila[f.columna]);
  if (f.filas) return f.filas.has(v); // filtro `de`, ya resuelto
  if ("vacio" in f) return f.vacio ? vacio(v) : !vacio(v);
  if ("igual" in f) return v === f.igual;
  if ("en" in f) return f.en.includes(v);
  if (v == null) return false;
  return (f.desde == null || v >= f.desde) && (f.hasta == null || v <= f.hasta);
}

// Nombre de la columna de caja de cada fila (covering de GeoParquet 1.1).
function columnaCaja(metadata) {
  const kv = (metadata.key_value_metadata || []).find(k => k.key === "geo");
  if (!kv) return null;
  const geo = JSON.parse(kv.value);
  return geo.columns?.[geo.primary_column]?.covering?.bbox?.xmin?.[0] || null;
}

// Corre una consulta simple sobre el archivo de `url`. Devuelve filas como objetos.
// urlDe(capa): URL del GeoParquet de una capa; hace falta para los filtros `de`.
export async function correr(q, url, urlDe = null) {
  const { parquetReadObjects, compressors } = await arrancar();
  const { file, metadata } = await abrir(url);
  // Filtros `de`: se resuelven antes, leyendo solo las columnas del filtro de la otra capa.
  const filtros = await Promise.all((q.filtro || []).map(async f => {
    if (!f.de) return f;
    if (!urlDe) throw new Error("el filtro `de` necesita urlDe");
    const otra = await correr({ capa: f.de.capa, op: "leer", columnas: [], filtro: f.de.filtro || [] }, urlArchivo(urlDe, f.de.capa, f.de.archivo), urlDe);
    return { columna: f.columna, filas: new Set(otra.map(r => r.n)) };
  }));
  const como = q.como || "n";
  // Contar sin filtros: está en el pie del archivo, no hace falta leer filas.
  if (q.op === "contar" && !filtros.length && !q.caja) return [{ [como]: Number(metadata.num_rows) }];

  const caja = q.caja ? columnaCaja(metadata) : null;
  if (q.caja && !caja) throw new Error("la capa no tiene columna de caja (bbox)");
  const columnas = new Set(filtros.map(f => f.columna));
  if (q.columna) columnas.add(q.columna);
  for (const c of q.columnas || []) columnas.add(c);
  if (q.por) columnas.add(q.por);
  if (q.medida?.columna) columnas.add(q.medida.columna);
  if (caja) columnas.add(caja);
  let filas = columnas.size ? await parquetReadObjects({ file, metadata, columns: [...columnas], compressors })
                            : Array.from({ length: Number(metadata.num_rows) }, () => ({}));
  if (q.op === "leer") filas.forEach((f, i) => { f.__n = i; }); // el número de fila, antes de filtrar
  filas = filas.filter(f => filtros.every(x => pasa(f, x)));
  if (q.caja) {
    const [o, s, e, n] = q.caja;
    filas = filas.filter(f => { const b = f[caja]; return b && b.xmin <= e && b.xmax >= o && b.ymin <= n && b.ymax >= s; });
  }

  if (q.op === "leer") {
    return filas.map(f => ({ ...Object.fromEntries((q.columnas || []).map(c => [c, num(f[c])])), n: f.__n }));
  }
  if (q.op === "contar") return [{ [como]: filas.length }];
  if (q.op === "distintos") return [{ [como]: new Set(filas.map(f => num(f[q.columna])).filter(v => v != null)).size }];
  if (q.op === "agrupar") {
    const m = q.medida || { op: "contar" };
    const grupos = new Map();
    for (const f of filas) {
      const k = num(f[q.por]);
      const v = m.op === "sumar" ? Number(num(f[m.columna]) || 0) : 1;
      grupos.set(k, (grupos.get(k) || 0) + v);
    }
    const signo = q.orden === "asc" ? 1 : -1;
    let r = [...grupos].map(([k, v]) => ({ [q.como || q.por]: k, [m.como || "n"]: v }))
      .sort((a, b) => signo * (a[m.como || "n"] - b[m.como || "n"]) || String(a[q.como || q.por]).localeCompare(String(b[q.como || q.por]), "es"));
    if (q.limite) r = r.slice(0, q.limite);
    return r;
  }
  throw new Error(`operación desconocida: ${q.op}`);
}
