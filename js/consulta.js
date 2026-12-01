// DuckDB-WASM en el navegador. No toca la página: recibe SQL y devuelve filas.
// Cada GeoParquet se registra con el id de su colección: el SQL lo lee como read_parquet('<coleccion>.parquet').
// Dos formas de leer cada archivo (specs/features/013-lectura-por-rangos/, regla en docs/capas-pesadas.md):
// - entero: se baja una vez y queda en memoria para toda la sesión. Conviene en capas chicas (hasta 2 MiB):
//   un solo pedido.
// - rangos: DuckDB pide solo los pedazos que usa la consulta. En capas grandes, contar o leer atributos baja
//   menos de 1 MB en vez del archivo entero; leer toda la geometría cuesta casi lo mismo que bajarla
//   (medido: logs/rangos-2026-12-01.csv). Si falla en un navegador, se baja entero.
import { DUCKDB, LIMITE_ENTERO_MB, CDN_DIRECTO } from "./config.js";

let db = null;      // promesa de {base, conn, duckdb}
const listas = new Map(); // id de colección -> promesa de su registro
let bytes = 0;      // bytes bajados del bucket (los cuenta el worker, más las bajadas enteras)
const porRangos = new Map(); // id -> {c, nombre, desde}: colecciones leídas por rangos y cuándo se resolvió su dirección
const RENOVAR_MS = 45 * 60 * 1000; // la dirección firmada del CDN de Hugging Face dura 60 minutos

// El worker de DuckDB hace los pedidos HTTP con XMLHttpRequest. Este prólogo cuenta el cuerpo de cada
// respuesta de datos (no las extensiones de DuckDB) y lo avisa como mensaje "LOG", que AsyncDuckDB entrega
// al logger sin tocar sus pedidos.
const PROLOGO = `
const XHR = self.XMLHttpRequest;
self.XMLHttpRequest = class extends XHR {
  open(m, u, ...r) { this.__m = m; this.__u = String(u); return super.open(m, u, ...r); }
  send(b) {
    super.send(b);
    try {
      if (this.__m === "GET" && !this.__u.includes("extensions.duckdb.org") && (this.status === 200 || this.status === 206) && this.response && this.response.byteLength)
        postMessage({ type: "LOG", data: { kipu: "bytes", n: this.response.byteLength } });
    } catch (e) {}
  }
};`;
const logger = { log: e => { if (e && e.kipu === "bytes") bytes += e.n; } };

// Arranca DuckDB y spatial (la primera vez baja unos MB del CDN). Se puede llamar varias veces.
export function arrancar() {
  if (!db) {
    db = (async () => {
      const duckdb = await import(`https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@${DUCKDB}/+esm`);
      const bundle = await duckdb.selectBundle(duckdb.getJsDelivrBundles());
      const url = URL.createObjectURL(new Blob([`${PROLOGO}\nimportScripts("${bundle.mainWorker}");`], { type: "text/javascript" }));
      const base = new duckdb.AsyncDuckDB(logger, new Worker(url));
      await base.instantiate(bundle.mainModule, bundle.pthreadWorker);
      URL.revokeObjectURL(url);
      // La 1.32.0 trae forceFullHTTPReads encendido: baja cada archivo entero aunque el servidor acepte rangos.
      await base.open({ filesystem: { forceFullHTTPReads: false, allowFullHTTPReads: true } });
      const conn = await base.connect();
      await conn.query("LOAD parquet; INSTALL spatial; LOAD spatial;"); // parquet se cargaría solo en la primera lectura
      // Pide de una vez los pedazos de cada grupo de filas: menos viajes al CDN (logs/rangos-cdn-grupos-2026-12-01.csv).
      await conn.query("SET prefetch_all_parquet_files = true;");
      return { base, conn, duckdb };
    })();
    db.catch(() => { db = null; });
  }
  return db;
}

// Bytes bajados del bucket desde que arrancó la página. Quien pregunta mide la diferencia.
export const bytesLeidos = () => bytes;

// Hugging Face responde cada pedido con un redirect a su CDN: con rangos, eso duplica los viajes.
// Se pide una vez la dirección final (firmada, dura 60 minutos) y DuckDB lee de ahí.
async function direccion(c) {
  if (!CDN_DIRECTO) return c.url;
  const r = await fetch(c.url, { headers: { Range: "bytes=0-0" } });
  if (r.status === 206) { await r.arrayBuffer(); return r.url; } // 1 byte
  try { await r.body?.cancel(); } catch (_) { /* nada que cancelar */ } // no aceptó el rango: no se baja el archivo
  if (!r.ok) throw new Error(`${c.id}: ${r.status}`);
  return c.url;
}

// Resuelve la dirección y recién después cambia el registro, para que el archivo nunca quede sin registrar.
async function registrarUrl({ base, duckdb }, c, nombre) {
  const url = await direccion(c);
  try { await base.dropFile(nombre); } catch (_) { /* no estaba registrado */ }
  await base.registerFileURL(nombre, url, duckdb.DuckDBDataProtocol.HTTP, false);
  porRangos.set(c.id, { c, nombre, desde: Date.now() });
}

// Vuelve a pedir las direcciones del CDN. todas=false: solo las que están por caducar.
// Una sola renovación a la vez: si ya hay una en curso, se espera esa.
let renovando = null;
function renovar(d, todas) {
  if (!renovando) {
    renovando = (async () => {
      for (const { c, nombre, desde } of [...porRangos.values()])
        if (todas || Date.now() - desde > RENOVAR_MS) await registrarUrl(d, c, nombre);
    })().finally(() => { renovando = null; });
  }
  return renovando;
}

// Baja entera una colección y la registra en memoria.
async function bajarEntera({ base }, c, nombre) {
  porRangos.delete(c.id);
  const r = await fetch(c.url);
  if (!r.ok) throw new Error(`${c.id}: ${r.status}`);
  const buf = new Uint8Array(await r.arrayBuffer());
  bytes += buf.byteLength; // se suma antes: al registrarlo, el buffer pasa al worker y queda vacío aquí
  try { await base.dropFile(nombre); } catch (_) { /* no estaba registrado */ }
  await base.registerFileBuffer(nombre, buf);
  return "entero";
}

// Registra una colección. c: {id, url, mb}. mb en MiB, como en catalogo.js. Por rangos si pesa más que
// LIMITE_ENTERO_MB; si no, o si los rangos fallan en este navegador, la baja entera.
async function registrar(d, c) {
  const nombre = `${c.id}.parquet`;
  if (!(c.mb > LIMITE_ENTERO_MB)) return bajarEntera(d, c, nombre);
  try {
    await registrarUrl(d, c, nombre);
    await d.conn.query(`select count(*) from read_parquet('${nombre}')`); // lee solo el pie: prueba que se puede abrir
    return "rangos";
  } catch (e) {
    console.warn(`${c.id}: sin lectura por rangos, se baja entero`, e);
    return bajarEntera(d, c, nombre);
  }
}

// Deja listas las colecciones pedidas. colecciones: [{id, url, mb}]. alAvanzar(texto) informa el paso.
export async function preparar(colecciones, alAvanzar = () => {}) {
  if (!db) alAvanzar("Preparando DuckDB…");
  const d = await arrancar();
  const nuevas = colecciones.filter(c => !listas.has(c.id));
  if (nuevas.length) alAvanzar(`Abriendo datos (${nuevas.length} archivo${nuevas.length > 1 ? "s" : ""})…`);
  for (const c of nuevas) {
    const p = registrar(d, c);
    listas.set(c.id, p);
    p.catch(() => listas.delete(c.id)); // si falla, el próximo intento lo vuelve a probar
  }
  await Promise.all(colecciones.map(c => listas.get(c.id)));
}

// Errores de red o de HTTP: los únicos que justifican renovar y reintentar. Los de SQL o memoria se relanzan.
const deRed = e => /HTTP|Range request|NetworkError|Failed to (fetch|execute 'send')|Opening file|status/i.test(String(e && e.message || e));

// Corre un SQL y devuelve filas como objetos simples (BigInt pasa a número).
// Si falla una lectura por rangos: renueva las direcciones y reintenta; si vuelve a fallar, baja enteras las
// colecciones que se leían por rangos y reintenta una última vez. El SQL debe poder repetirse (las consultas
// de preguntas.js son SELECT o CREATE OR REPLACE de una sola sentencia).
export async function correr(sql) {
  const d = await arrancar();
  try { await renovar(d, false); } catch (e) { console.warn("no se pudo renovar a tiempo; se sigue con las direcciones actuales", e); }
  let tabla;
  try { tabla = await d.conn.query(sql); }
  catch (e) {
    if (!porRangos.size || !deRed(e)) throw e;
    console.warn("consulta por rangos fallida: se renuevan las direcciones y se reintenta", e);
    try {
      await renovar(d, true);
      tabla = await d.conn.query(sql);
    } catch (e2) {
      if (!deRed(e2)) throw e2;
      console.warn("sigue fallando: se bajan enteras las capas leídas por rangos", e2);
      for (const { c, nombre } of [...porRangos.values()]) listas.set(c.id, bajarEntera(d, c, nombre));
      await Promise.all([...listas.values()]);
      tabla = await d.conn.query(sql);
    }
  }
  return tabla.toArray().map(fila => {
    const o = fila.toJSON();
    for (const k in o) if (typeof o[k] === "bigint") o[k] = Number(o[k]);
    return o;
  });
}
