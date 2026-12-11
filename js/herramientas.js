// Herramientas del chat: corren en el navegador cuando el modelo las pide. Sus descripciones y esquemas viven en el
// Worker (worker/src/sistema.ts); aquí está lo que hacen. Cada una devuelve un objeto que el chat manda como resultado,
// o lanza un error con un texto que el modelo pueda leer para corregir su pedido.
// Ver specs/features/022-chat-en-el-visor/ y docs/indice-cruces.md.
import { urlArchivo } from "./liviano.js";

const MAX_FILAS = 50, TOPE_SQL = 1000, MAX_RESALTE = 2000, MAX_TEXTO = 200;
const sinTildes = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Valores que se pueden mandar al modelo: números y textos cortos; la geometría (bytes) no se manda.
function limpio(v) {
  if (v instanceof Uint8Array || ArrayBuffer.isView(v)) return "<geometría>";
  if (typeof v === "string" && v.length > MAX_TEXTO) return v.slice(0, MAX_TEXTO) + "…";
  if (v && typeof v === "object" && !Array.isArray(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, limpio(x)]));
  return v;
}

const sinPuntoYComa = sql => String(sql).trim().replace(/;+\s*$/, "");

// ---- cruzar y contar: arman el SQL correcto (mismas reglas que scripts/ensayo/servidor_mcp.py)
const COMODIN = String.raw`^\s*(unk|unknown|desconocido|s/n|s\.n\.?|sin nombre|n/[ap]|nn|-+|\.+|\?+)\s*$`; // textos que significan "sin dato" (igual que scripts/perfil_capa.py)
const REFERENCIAS = ["sernanp-areas-naturales-protegidas", "sernanp-areas-conservacion-privada", "senamhi-clasificacion-climatica"];
const literal = v => v == null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replaceAll("'", "''")}'`;
// el mismo nombre normalizado que el perfil: sin tildes, minúsculas, espacios simples, sin "Río"/"Laguna" adelante
const normalSql = e => `regexp_replace(regexp_replace(lower(strip_accents(trim(CAST(${e} AS VARCHAR)))), '\\s+', ' ', 'g'), '^(rio|laguna|lago) ', '')`;
const normalJs = v => String(v).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/\s+/).filter(Boolean).join(" ").replace(/^(rio|laguna|lago) /, "");

function filtrosSql(filtros, alias) {
  const partes = [];
  for (const f of filtros || []) {
    let c = `${alias}."${f.columna}"`;
    const lit = f.parecido ? (v => literal(normalJs(v))) : literal;
    if (f.parecido) c = normalSql(c);
    if (f.vacio != null) {
      const v = `(nullif(trim(CAST(${c} AS VARCHAR)), '') IS NULL OR regexp_matches(lower(trim(CAST(${c} AS VARCHAR))), '${COMODIN}'))`;
      partes.push(f.vacio ? v : `NOT ${v}`);
    }
    if (f.igual != null) partes.push(`${c} = ${lit(f.igual)}`);
    if (f.en?.length) partes.push(`${c} IN (${f.en.map(lit).join(", ")})`);
    if (f.desde != null) partes.push(`${c} >= ${literal(f.desde)}`);
    if (f.hasta != null) partes.push(`${c} <= ${literal(f.hasta)}`);
  }
  return partes;
}

// ---- buscar_valor (Fase 21): en qué capa y columna aparece un término, con los valores del perfil
const SINONIMOS = { mar: ["oceano", "oceanico", "maritimo"], oceano: ["mar"], lago: ["laguna"], laguna: ["lago"] };
const VALORES_EN_VER_CAPA = 10;

// Formas de un término: sin tildes ni mayúsculas, singular y sinónimos generales.
export function formas(termino) {
  const t = normalJs(termino);
  const base = [t];
  if (/[^s]s$/.test(t)) base.push(t.slice(0, -1));
  if (/es$/.test(t)) base.push(t.slice(0, -2));
  return [...new Set(base.flatMap(x => [x, ...(SINONIMOS[x] || [])]))].filter(x => x.length >= 3);
}

// Busca los términos en títulos, nombres de columna y valores de los perfiles. perfiles: [{id, titulo, columnas, perfil}].
export function buscarEn(perfiles, terminos) {
  const lista = (Array.isArray(terminos) ? terminos : String(terminos).split(/[,;]/)).map(s => String(s).trim()).filter(Boolean);
  const out = { coincidencias: [], columnas: [], capas: [], sin_lista_completa: [] };
  for (const termino of lista) {
    for (const f of formas(termino)) {
      const re = new RegExp(`(^|[^a-z0-9])${f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`);
      for (const c of perfiles) {
        if (re.test(normalJs(c.titulo || "")) || re.test(normalJs(c.id))) out.capas.push({ termino, capa: c.id, titulo: c.titulo });
        for (const col of c.columnas || []) if (re.test(normalJs(col.replace(/_/g, " ")))) out.columnas.push({ termino, capa: c.id, columna: col });
        for (const [col, v] of Object.entries(c.perfil?.valores || {})) {
          for (const [valor, filas] of v.lista) if (re.test(normalJs(valor))) out.coincidencias.push({ termino, capa: c.id, columna: col, valor, filas });
        }
      }
    }
  }
  for (const c of perfiles) for (const [col, v] of Object.entries(c.perfil?.valores || {}))
    if (!v.completo) out.sin_lista_completa.push({ capa: c.id, columna: col, distintos: v.distintos });
  const uno = (arr, k) => [...new Map(arr.map(x => [k(x), x])).values()];
  out.capas = uno(out.capas, x => x.capa);
  out.columnas = uno(out.columnas, x => x.capa + "." + x.columna);
  out.coincidencias = uno(out.coincidencias, x => [x.capa, x.columna, x.valor].join("|")).sort((a, b) => b.filas - a.filas);
  out.total_coincidencias = out.coincidencias.length;
  out.coincidencias = out.coincidencias.slice(0, 25);
  out.nota = out.coincidencias.length || out.columnas.length || out.capas.length
    ? "Valores tal como están escritos: para filtrar usa contar o cruzar con parecido=true, o el valor exacto en SQL."
    : "Ningún título, columna ni valor listado coincide. En las columnas de sin_lista_completa solo se listan los valores más comunes: " +
      "si el término podría estar ahí, búscalo con contar (filtro con parecido) o SQL. Si no, el catálogo no lo tiene.";
  return out;
}

// Si un filtro usa un lugar con homónimos (MIRAFLORES de LIMA y de AREQUIPA), el resultado lo dice.
const normH = v => String(v).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/\s+/).filter(Boolean).join(" ");
export function avisosHomonimos(p, filtros) {
  const hs = new Map((p?.homonimos || []).map(h => [h.columna, h]));
  const out = [];
  for (const f of filtros || []) {
    const h = hs.get(f.columna);
    if (!h) continue;
    const ej = new Map(h.ejemplos.map(e => [e.valor, e.en]));
    for (const v of f.igual != null ? [f.igual] : (f.en || [])) {
      const en = ej.get(normH(v));
      if (en) out.push(`${f.columna} = '${v}' está en varios ${h.padre}: ${Object.entries(en).map(([k, n]) => `${k} (${n})`).join(", ")}. ` +
                       `Son lugares distintos (o un error de la fuente): separa por ${h.padre} y dilo.`);
    }
  }
  return out;
}

// El perfil para ver_capa: los valores recortados a los más comunes, para no inflar el contexto (buscar_valor ve todos).
export function perfilCorto(p) {
  if (!p || !p.valores) return p;
  const valores = Object.fromEntries(Object.entries(p.valores).map(([c, v]) =>
    [c, { distintos: v.distintos, mas_comunes: v.lista.slice(0, VALORES_EN_VER_CAPA) }]));
  const homonimos = (p.homonimos || []).map(h => ({ ...h, ejemplos: h.ejemplos.slice(0, 5) }));
  return { ...p, valores, homonimos };
}

export function sqlCruzar(a, columnasDe) {
  const { referencia: ref, capa } = a;
  if (!REFERENCIAS.includes(ref)) throw new Error(`'${ref}' no es una capa de referencia; las referencias son: ${REFERENCIAS.join(", ")}. Para otras zonas usa consultar_sql.`);
  if (!capa || capa === ref) throw new Error(`no hay una capa "${capa}" para cruzar con ${ref}.`);
  let grupo = null;
  if (a.agrupar_por === "zona") grupo = "p.zona";
  else if (a.agrupar_por) {
    grupo = `${columnasDe(ref).includes(a.agrupar_por) ? "z" : "b"}."${a.agrupar_por}"`;
    if (a.juntar_variantes) grupo = normalSql(grupo);
  }
  const donde = [...filtrosSql(a.filtro_capa, "b"), ...filtrosSql(a.filtro_zona, "z")];
  return `SELECT ${grupo ? grupo + " AS grupo, " : ""}count(DISTINCT p.fila) AS objetos, round(sum(p.medida), 3) AS medida ` +
    `FROM read_parquet('${ref}.puente-${capa}.parquet') p ` +
    `JOIN read_parquet('${capa}.parquet', file_row_number = true) b ON b.file_row_number = p.fila ` +
    `JOIN read_parquet('${ref}.parquet', file_row_number = true) z ON z.file_row_number = p.zona ` +
    (donde.length ? `WHERE ${donde.join(" AND ")} ` : "") +
    (grupo ? `GROUP BY 1 ORDER BY ${a.ordenar_por === "objetos" ? "objetos" : "medida"} DESC LIMIT ${parseInt(a.limite || 20)}` : "");
}

export function sqlContar(a) {
  const agg = { contar: null, contar_distintos: "count_distinct", sumar: "sum", promedio: "avg", maximo: "max", minimo: "min" }[a.operacion || "contar"];
  if (agg === undefined) throw new Error(`operación desconocida: ${a.operacion}`);
  if (agg && !a.columna) throw new Error(`la operación ${a.operacion} necesita una columna`);
  const grupo = a.agrupar_por ? (a.juntar_variantes ? normalSql(`c."${a.agrupar_por}"`) : `c."${a.agrupar_por}"`) : null;
  const donde = filtrosSql(a.filtro, "c");
  const orden = agg && a.ordenar_por !== "objetos" ? "valor" : "objetos";
  return `SELECT ${grupo ? grupo + " AS grupo, " : ""}count(*) AS objetos${!agg ? "" : agg === "count_distinct" ? `, count(DISTINCT c."${a.columna}") AS valor` : `, round(${agg}(c."${a.columna}"), 3) AS valor`} ` +
    `FROM read_parquet('${a.capa}.parquet') c ` + (donde.length ? `WHERE ${donde.join(" AND ")} ` : "") +
    (grupo ? `GROUP BY 1 ORDER BY ${orden} ${a.orden === "asc" ? "ASC" : "DESC"} LIMIT ${parseInt(a.limite || 20)}` : "");
}

// ctx: { colecciones: Map(id -> resumen de catalogo.js), urlDe(id), mbDe(id), dibujar(fc, leyenda) }
export function crearHerramientas(ctx) {
  const stac = new Map(); // id -> promesa de collection.json
  const columnasConocidas = new Map(); // id -> nombres de columnas (de ver_capa)
  const perfilesCache = new Map(); // id -> promesa del perfil completo (buscar_valor, avisos)

  // El perfil completo de una capa (con su collection.json), una sola vez por capa.
  async function perfilDe(id) {
    const c = ctx.colecciones.get(id);
    if (!c) return null;
    if (!stac.has(id)) stac.set(id, fetch(c.stac).then(r => r.json()));
    if (!perfilesCache.has(id)) perfilesCache.set(id, stac.get(id).then(j => perfil(id, j)));
    return perfilesCache.get(id);
  }

  // El perfil de la capa (scripts/perfil_capa.py), publicado al lado de su GeoParquet. Si no está, null.
  async function perfil(id, j) {
    columnasConocidas.set(id, (j["table:columns"] || []).map(k => k.name));
    const url = ctx.urlDe(id).replace(/\.parquet$/, ".perfil.json");
    try { const r = await fetch(url); return r.ok ? await r.json() : null; } catch (_) { return null; }
  }

  function archivoA(a) {
    const nombre = String(a).replace(/\.parquet$/, "");
    if (ctx.colecciones.has(nombre)) return { id: nombre, url: ctx.urlDe(nombre), mb: ctx.mbDe(nombre) };
    const [capa, ...resto] = nombre.split(".");
    if (!ctx.colecciones.has(capa) || !resto.length) throw new Error(`no existe el archivo "${a}". Usa buscar_capas y ver_capa para ver los nombres.`);
    return { id: nombre, url: urlArchivo(ctx.urlDe, capa, resto.join(".")), mb: 3 }; // más de 2 MiB: por rangos
  }

  async function sql(archivos, consulta, tope) {
    const c = await import("./consulta.js");
    await c.arrancar();
    const b0 = c.bytesLeidos(), t0 = performance.now(); // cuenta también lo que se baja entero al preparar
    await c.preparar(archivos.map(archivoA));
    const filas = await c.correr(`SELECT * FROM (${sinPuntoYComa(consulta)}) LIMIT ${tope + 1}`);
    return { filas, segundos: (performance.now() - t0) / 1000, mb: (c.bytesLeidos() - b0) / 1048576 };
  }

  return {
    async buscar_capas({ texto }) {
      const q = sinTildes(texto).split(/\s+/).filter(Boolean);
      const capas = [...ctx.colecciones.values()].filter(c => {
        const h = sinTildes(`${c.id} ${c.titulo} ${c.productores.join(" ")}`);
        return q.every(w => h.includes(w));
      });
      return { capas: capas.map(c => ({ id: c.id, titulo: c.titulo, institucion: c.productores.join(", "), geometria: c.tipo, objetos: c.objetos })),
               nota: capas.length ? undefined : "ninguna capa coincide; prueba con texto vacío para ver todas" };
    },

    async ver_capa({ id }) {
      const c = ctx.colecciones.get(id);
      if (!c) throw new Error(`no hay una capa "${id}". Usa buscar_capas.`);
      if (!stac.has(id)) stac.set(id, fetch(c.stac).then(r => r.json()));
      const j = await stac.get(id);
      const indice = Object.entries(j.assets || {}).filter(([, a]) => (a.roles || []).includes("index"))
        .map(([k, a]) => ({ archivo: k, que_es: a.description || a.title || "" }));
      return {
        id, titulo: c.titulo, institucion: c.productores.join(", "), descripcion: limpio(j.description || ""),
        geometria: c.tipo, objetos: c.objetos, caja: c.bbox,
        columnas: (j["table:columns"] || []).map(k => ({ nombre: k.name, tipo: k.type })),
        indice_de_cruces: indice,
        perfil: perfilCorto(await perfil(id, j)),
      };
    },

    async buscar_valor({ terminos }) {
      const ids = [...ctx.colecciones.keys()];
      const perfiles = await Promise.all(ids.map(async id => {
        const p = await perfilDe(id);
        return { id, titulo: ctx.colecciones.get(id).titulo, columnas: columnasConocidas.get(id) || [], perfil: p };
      }));
      return buscarEn(perfiles, terminos);
    },

    async cruzar(a) {
      if (!columnasConocidas.has(a.referencia) && ctx.colecciones.has(a.referencia)) await this.ver_capa({ id: a.referencia });
      const s = sqlCruzar(a, ref => columnasConocidas.get(ref) || []);
      const archivos = [a.capa, a.referencia, `${a.referencia}.puente-${a.capa}`];
      const r = await sql(archivos, s, TOPE_SQL);
      const avisos = [...avisosHomonimos(await perfilDe(a.capa), a.filtro_capa), ...avisosHomonimos(await perfilDe(a.referencia), a.filtro_zona)];
      return { filas: r.filas.slice(0, MAX_FILAS).map(limpio), total_filas: r.filas.length, sql: s, segundos: +r.segundos.toFixed(2), mb_leidos: +r.mb.toFixed(2),
               nota: "objetos = objetos distintos de la capa (por número de fila); medida = lo que cae dentro (1 por punto, km o km²)",
               ...(avisos.length ? { avisos } : {}) };
    },

    async contar(a) {
      if (!ctx.colecciones.has(a.capa)) throw new Error(`no hay una capa "${a.capa}". Usa buscar_capas.`);
      const s = sqlContar(a);
      const r = await sql([a.capa], s, TOPE_SQL);
      const avisos = avisosHomonimos(await perfilDe(a.capa), a.filtro);
      return { filas: r.filas.slice(0, MAX_FILAS).map(limpio), total_filas: r.filas.length, sql: s, segundos: +r.segundos.toFixed(2), mb_leidos: +r.mb.toFixed(2),
               nota: "objetos = filas (cada fila es un objeto)", ...(avisos.length ? { avisos } : {}) };
    },

    async consultar_sql({ archivos, sql: consulta }) {
      const r = await sql(archivos, consulta, TOPE_SQL);
      const total = r.filas.length > TOPE_SQL ? `más de ${TOPE_SQL}` : r.filas.length;
      return { columnas: r.filas.length ? Object.keys(r.filas[0]) : [], filas: r.filas.slice(0, MAX_FILAS).map(limpio), total_filas: total,
               segundos: +r.segundos.toFixed(2), mb_leidos: +r.mb.toFixed(2) };
    },

    async consulta_simple({ consulta }) {
      let q;
      try { q = JSON.parse(consulta); } catch (e) { throw new Error(`la consulta no es un JSON válido: ${e.message}`); }
      if (!ctx.colecciones.has(q.capa)) throw new Error(`no hay una capa "${q.capa}". Usa buscar_capas.`);
      const liv = await import("./liviano.js");
      const b0 = liv.bytesLeidos(), t0 = performance.now();
      const filas = await liv.correr(q, urlArchivo(ctx.urlDe, q.capa, q.archivo), ctx.urlDe);
      return { filas: filas.slice(0, MAX_FILAS).map(limpio), total_filas: filas.length,
               segundos: +((performance.now() - t0) / 1000).toFixed(2), mb_leidos: +((liv.bytesLeidos() - b0) / 1048576).toFixed(2) };
    },

    // Feature 027: lo que cae dentro del área subida, una caja o un círculo. El archivo (FlatGeobuf o GeoParquet) lo
    // elige zona.js con la guía de la capa (elegirFormato), no el modelo.
    async en_zona(a) {
      if (!ctx.colecciones.has(a.capa)) throw new Error(`no hay una capa "${a.capa}". Usa buscar_capas.`);
      let zona;
      if (a.zona === "area") {
        if (!ctx.area?.()) throw new Error("la persona no subió un área de estudio: pídele que la suba con el botón del panel (un GeoJSON)");
        zona = { area: ctx.area().geojson };
      } else if (a.zona === "caja") zona = { caja: a.caja };
      else if (a.zona === "circulo") zona = { punto: a.punto, radio_km: a.radio_km };
      else throw new Error("zona tiene que ser 'area', 'caja' o 'circulo'");
      const op = a.operacion || "contar";
      if (!["contar", "sumar", "medir", "listar"].includes(op)) throw new Error(`operación desconocida: ${op}`);
      if (op === "sumar" && !a.columna) throw new Error("sumar necesita una columna");
      const { leerEnZona } = await import("./zona.js");
      const r = await leerEnZona({ capa: a.capa, urlParquet: ctx.urlDe(a.capa), zona, filtro: a.filtro || [], medir: op === "medir" });
      const tipo = r.objetos[0]?.tipo || ctx.colecciones.get(a.capa).tipo;
      const unidad = op === "medir" ? (tipo === "linea" ? "km" : tipo === "poligono" ? "km2" : "objetos") : op === "sumar" ? a.columna : "objetos";
      const valor = o => (op === "medir" ? o.medida : op === "sumar" ? Number(o.properties[a.columna]) || 0 : 1);
      const redondo = x => Math.round(x * 1000) / 1000;
      const base = { capa: a.capa, zona: a.zona, zona_km2: r.zona_km2, formato: r.formato, por_que: r.motivo,
                     candidatos_leidos: r.candidatos, segundos: +r.segundos.toFixed(2) };
      if (a.resaltar && r.objetos.length) {
        const fs = r.objetos.slice(0, MAX_RESALTE).map(o => ({ type: "Feature", properties: { nombre: String(o.properties.nombre ?? o.properties.NOMBRE ?? "") }, geometry: o.geometry }));
        ctx.dibujar({ type: "FeatureCollection", features: fs }, a.leyenda || ctx.colecciones.get(a.capa).titulo, [a.capa]);
      }
      if (op === "listar") {
        return { ...base, objetos: r.objetos.length, filas: r.objetos.slice(0, a.limite || MAX_FILAS).map(o => limpio(o.properties)),
                 nota: "objetos que tocan la zona, con sus columnas" };
      }
      if (a.agrupar_por) {
        const g = new Map();
        for (const o of r.objetos) {
          const k = o.properties[a.agrupar_por] ?? null;
          const x = g.get(k) || { grupo: k, objetos: 0, valor: 0 };
          x.objetos += 1; x.valor += valor(o); g.set(k, x);
        }
        const filas = [...g.values()].map(x => ({ ...x, valor: redondo(x.valor) })).sort((p, q) => q.valor - p.valor || q.objetos - p.objetos);
        return { ...base, unidad, grupos: filas.length, filas: filas.slice(0, a.limite || MAX_FILAS),
                 total: { objetos: r.objetos.length, valor: redondo(r.objetos.reduce((t, o) => t + valor(o), 0)) } };
      }
      return { ...base, unidad, objetos: r.objetos.length, ...(op !== "contar" ? { valor: redondo(r.objetos.reduce((t, o) => t + valor(o), 0)) } : {}),
               nota: op === "medir" ? "valor = lo que cae dentro de la zona (recortado al borde)" : "objetos = los que tocan la zona" };
    },

    async resaltar({ archivos, sql: consulta, leyenda }) {
      const r = await sql(archivos, consulta, MAX_RESALTE);
      if (r.filas.length && !("geojson" in r.filas[0])) throw new Error("la consulta tiene que devolver una columna geojson (ST_AsGeoJSON)");
      const features = r.filas.slice(0, MAX_RESALTE).filter(f => f.geojson)
        .map(f => ({ type: "Feature", properties: { nombre: f.nombre ?? "" }, geometry: JSON.parse(f.geojson) }));
      // también se prenden las capas que usó la consulta: así se ve, por ejemplo, el borde del área bajo los puntos
      const capas = [...new Set(archivos.map(a => String(a).replace(/\.parquet$/, "").split(".")[0]))].filter(c => ctx.colecciones.has(c));
      if (features.length) ctx.dibujar({ type: "FeatureCollection", features }, leyenda, capas);
      return { dibujados: features.length, recortado: r.filas.length > MAX_RESALTE };
    },
  };
}
