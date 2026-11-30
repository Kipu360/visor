// DuckDB-WASM en el navegador. No toca la página: recibe SQL y devuelve filas.
// Cada GeoParquet se baja una vez entero (fetch) y se registra con el id de su colección:
// el SQL lo lee como read_parquet('<coleccion>.parquet').
// (La lectura por rangos de DuckDB-WASM no funcionó con el redirect de Hugging Face; ver logs/fase10.)
import { DUCKDB } from "./config.js";

let db = null;      // promesa de la conexión
const bajados = new Map(); // id de colección -> promesa de bytes bajados

async function arrancar() {
  const duckdb = await import(`https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@${DUCKDB}/+esm`);
  const bundle = await duckdb.selectBundle(duckdb.getJsDelivrBundles());
  const url = URL.createObjectURL(new Blob([`importScripts("${bundle.mainWorker}");`], { type: "text/javascript" }));
  const base = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), new Worker(url));
  await base.instantiate(bundle.mainModule, bundle.pthreadWorker);
  URL.revokeObjectURL(url);
  const conn = await base.connect();
  await conn.query("INSTALL spatial; LOAD spatial;");
  return { base, conn };
}

// Prepara DuckDB (la primera vez baja unos MB del CDN) y deja listas las colecciones pedidas.
// colecciones: [{id, url}]. alAvanzar(texto) informa el paso. Devuelve los MB bajados en esta llamada.
export async function preparar(colecciones, alAvanzar = () => {}) {
  if (!db) { alAvanzar("Preparando DuckDB…"); db = arrancar(); db.catch(() => { db = null; }); }
  const { base } = await db;
  let bytes = 0;
  const nuevas = colecciones.filter(c => !bajados.has(c.id));
  if (nuevas.length) alAvanzar(`Bajando datos (${nuevas.length} archivo${nuevas.length > 1 ? "s" : ""})…`);
  const propias = [];
  for (const c of nuevas) {
    const p = (async () => {
      const r = await fetch(c.url);
      if (!r.ok) throw new Error(`${c.id}: ${r.status}`);
      const buf = new Uint8Array(await r.arrayBuffer());
      const tam = buf.byteLength; // se mide antes: al registrarlo, el buffer pasa al worker y queda vacío aquí
      await base.registerFileBuffer(`${c.id}.parquet`, buf);
      return tam;
    })();
    bajados.set(c.id, p);
    p.catch(() => bajados.delete(c.id)); // si falla, el próximo intento la vuelve a bajar
    propias.push(p);
  }
  const otras = colecciones.filter(c => !nuevas.includes(c)).map(c => bajados.get(c.id)).filter(Boolean); // las que ya se estaban bajando
  for (const tam of await Promise.all(propias)) bytes += tam;
  await Promise.all(otras);
  return bytes / 1048576;
}

// Corre un SQL y devuelve filas como objetos simples (BigInt pasa a número).
export async function correr(sql) {
  const { conn } = await db;
  const tabla = await conn.query(sql);
  return tabla.toArray().map(fila => {
    const o = fila.toJSON();
    for (const k in o) if (typeof o[k] === "bigint") o[k] = Number(o[k]);
    return o;
  });
}
