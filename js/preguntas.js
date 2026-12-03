// Preguntas de ejemplo, con su SQL: las 5 de docs/potencial.md y una por nivel de costo (feature 013).
// Cada colección se lee como read_parquet('<coleccion>.parquet') (lo registra consulta.js).
// previa (opcional): prepara una tabla temporal. tabla: lo que se muestra. resumen: una fila para la frase.
// resalte (opcional): filas con `geojson` (y `nombre`) para el mapa.
// nivel: cuánto cuesta, según los MB que lee (umbrales en docs/capas-pesadas.md). lee: MB medidos en el visor.
// precalculada: la pregunta no se corre en el navegador; trae sus filas y su resumen.
// simple: la misma pregunta como consulta simple (liviano.js), que se responde con hyparquet sin bajar DuckDB.
//   { tabla, extra, resumen(filas, extra) }, o { consultas: {nombre: consulta}, armar(res) -> {filas, resumen} } cuando
//   la pregunta lee varias cosas (por ejemplo, una tabla puente del índice de cruces y los nombres de las zonas).
//   Si además tiene resalte, el dibujo sale después con DuckDB (motor.js).
// leyenda: cómo se nombra el resalte en la leyenda; texto o función del resumen (por defecto, "Resultado de la pregunta").

const n = x => Number(x).toLocaleString("es-PE");

const ANP = `SELECT anp_cate, anp_nomb, ST_MakeValid(geometry) AS geom, bbox AS b FROM read_parquet('sernanp-areas-naturales-protegidas.parquet')`;
const AREAS = "sernanp-areas-naturales-protegidas", CLIMAS = "senamhi-clasificacion-climatica";
const r1 = x => Math.round(x * 10) / 10, r2 = x => Math.round(x * 100) / 100;
const binario = (a, b) => (a < b ? -1 : a > b ? 1 : 0); // como ORDER BY de DuckDB, sin reglas del idioma

// Con el índice de cruces (docs/indice-cruces.md): tablas puente leídas con hyparquet. Mismas filas y frase que el SQL.
const LAGOS_INDICE = {
  consultas: {
    p: { capa: AREAS, archivo: "puente-ign-lagos-100k", op: "leer", columnas: ["zona", "fila", "medida"] },
    anp: { capa: AREAS, op: "leer", columnas: ["anp_cate", "anp_nomb"] },
  },
  armar({ p, anp }) {
    const g = new Map();
    for (const x of p) {
      const area = `${anp[x.zona].anp_cate} ${anp[x.zona].anp_nomb}`;
      const v = g.get(area) || { cuerpos: new Set(), km2: 0 };
      v.cuerpos.add(x.fila); v.km2 += x.medida; g.set(area, v);
    }
    const t = [...g].map(([area, v]) => ({ area, cuerpos_de_agua: v.cuerpos.size, km2: v.km2 })).sort((a, b) => b.km2 - a.km2);
    return { filas: t.map(x => ({ ...x, km2: r2(x.km2) })), resumen: { mayor: t[0].area, km2: r2(t[0].km2), areas: t.length } };
  },
};

const ESTACIONES_INDICE = {
  consultas: {
    p: { capa: CLIMAS, archivo: "puente-senamhi-estaciones", op: "leer", columnas: ["zona", "fila"] },
    climas: { capa: CLIMAS, op: "leer", columnas: ["codigo", "descripcion", "area_km2"] },
    est: { capa: "senamhi-estaciones", op: "leer", columnas: ["codigo"] },
  },
  armar({ p, climas, est }) {
    const por = new Map(); // codigo de clima -> estaciones (códigos)
    for (const x of p) {
      const c = climas[x.zona].codigo;
      if (!por.has(c)) por.set(c, []);
      por.get(c).push(est[x.fila].codigo);
    }
    const filas = climas.map(c => ({ codigo: c.codigo, clima: c.descripcion, km2: Math.round(c.area_km2), estaciones: (por.get(c.codigo) || []).length }))
      .sort((a, b) => b.estaciones - a.estaciones || binario(a.codigo, b.codigo));
    const total = new Set(est.map(e => e.codigo)).size;
    const dentro = new Set(p.map(x => est[x.fila].codigo)).size;
    const mayor = [...por].sort((a, b) => b[1].length - a[1].length)[0];
    return { filas, resumen: { total, dentro, fuera: total - dentro, climas_sin: climas.filter(c => !por.has(c.codigo)).length,
                               clima_mayor: climas.find(c => c.codigo === mayor[0]).descripcion, n_mayor: mayor[1].length } };
  },
};

const ALTO_PURUS_INDICE = {
  consultas: {
    tramos: { capa: AREAS, archivo: "puente-ign-rios-100k", op: "leer", columnas: ["fila", "medida"],
              filtro: [{ columna: "zona", de: { capa: AREAS, filtro: [{ columna: "anp_nomb", igual: "Alto Purús" }, { columna: "anp_cate", igual: "Parque Nacional" }] } }] },
    rasgo: { capa: "ign-rios-100k", op: "leer", columnas: ["RASGO_PRIN"] },
  },
  armar({ tramos, rasgo }) {
    const g = new Map();
    for (const x of tramos) {
      const tipo = rasgo[x.fila].RASGO_PRIN;
      const v = g.get(tipo) || { tramos: 0, km: 0 };
      v.tramos += 1; v.km += x.medida; g.set(tipo, v);
    }
    const filas = [...g].map(([tipo, v]) => ({ tipo, tramos: v.tramos, km: r1(v.km) })).sort((a, b) => b.km - a.km);
    const red = [...g.values()].reduce((s, v) => s + v.km, 0);
    return { filas, resumen: { rio: r1(g.get("Rio")?.km || 0), red: r1(red), indice: true } };
  },
};

const LISTA = [
  {
    id: "grifos",
    leyenda: "Grifos dentro de un área protegida",
    nivel: "Media", lee: 3.1,
    titulo: "¿Cuántos grifos hay dentro de áreas protegidas?",
    colecciones: ["osinergmin-grifos", "sernanp-areas-naturales-protegidas", "sernanp-areas-conservacion-privada"],
    previa: `
      CREATE OR REPLACE TEMP TABLE grifos_en_areas AS
      WITH areas AS (
        SELECT 'ANP' AS tipo, anp_cate AS categoria, anp_nomb AS nombre, ST_MakeValid(geometry) AS geom FROM read_parquet('sernanp-areas-naturales-protegidas.parquet')
        UNION ALL
        SELECT 'ACP', 'Área de Conservación Privada', acp_nomb, ST_MakeValid(geometry) FROM read_parquet('sernanp-areas-conservacion-privada.parquet')
      )
      SELECT g.OBJECTID AS gid, g.ACTIVIDAD, g.DEPARTAMENTO, g.DISTRITO, g.geometry, a.tipo, a.categoria, a.nombre
      FROM read_parquet('osinergmin-grifos.parquet') g JOIN areas a ON ST_Intersects(a.geom, g.geometry)`,
    tabla: `
      SELECT CASE WHEN bool_or(tipo='ANP') AND bool_or(tipo='ACP') THEN 'ANP y ACP' WHEN bool_or(tipo='ANP') THEN 'ANP' ELSE 'ACP' END AS tipo,
             string_agg(DISTINCT categoria, ' + ') AS categoria, string_agg(DISTINCT nombre, ' + ') AS area,
             any_value(DEPARTAMENTO) || ' / ' || any_value(DISTRITO) AS ubicacion
      FROM grifos_en_areas GROUP BY gid ORDER BY tipo DESC, area`,
    resumen: `
      SELECT (SELECT count(*) FROM read_parquet('osinergmin-grifos.parquet')) AS total,
             count(DISTINCT gid) AS dentro,
             count(DISTINCT gid) FILTER (WHERE tipo = 'ANP') AS anp,
             count(DISTINCT gid) FILTER (WHERE tipo = 'ACP') AS acp
      FROM grifos_en_areas`,
    resalte: `SELECT DISTINCT gid, nombre, ST_AsGeoJSON(geometry) AS geojson FROM grifos_en_areas`,
    frase: r => `${n(r.dentro)} de ${n(r.total)} grifos caen dentro de un área protegida: ${n(r.anp)} en áreas naturales protegidas y ${n(r.acp)} en áreas de conservación privada.`,
  },
  {
    id: "lineas",
    leyenda: "Tramos de líneas de transmisión dentro de áreas protegidas",
    nivel: "Media", lee: 3.7,
    titulo: "¿Qué área protegida tiene más líneas de transmisión?",
    colecciones: ["osinergmin-lineas-transmision", "sernanp-areas-naturales-protegidas"],
    previa: `
      CREATE OR REPLACE TEMP TABLE cortes_lineas AS
      WITH anp AS (${ANP}),
      lt AS (SELECT OBJECTID, NOMBRE, TENSION_NOM, ST_MakeValid(geometry) AS geom FROM read_parquet('osinergmin-lineas-transmision.parquet'))
      SELECT a.anp_cate, a.anp_nomb, l.OBJECTID, l.TENSION_NOM, ST_Intersection(a.geom, l.geom) AS tramo
      FROM anp a JOIN lt l ON ST_Intersects(a.geom, l.geom)`,
    tabla: `
      SELECT anp_cate || ' ' || anp_nomb AS area, count(DISTINCT OBJECTID) AS lineas,
             round(sum(ST_Length(ST_Transform(tramo, 'OGC:CRS84', 'EPSG:32718'))) / 1000, 1) AS km_circuito,
             round(ST_Length(ST_Transform(ST_Union_Agg(tramo), 'OGC:CRS84', 'EPSG:32718')) / 1000, 1) AS km_trazado,
             string_agg(DISTINCT CAST(TENSION_NOM AS INT)::VARCHAR, ', ') AS tensiones_kv
      FROM cortes_lineas GROUP BY ALL ORDER BY km_circuito DESC`,
    resumen: `
      WITH t AS (SELECT anp_cate || ' ' || anp_nomb AS area, sum(ST_Length(ST_Transform(tramo, 'OGC:CRS84', 'EPSG:32718'))) / 1000 AS km
                 FROM cortes_lineas GROUP BY ALL)
      SELECT count(*) AS areas, arg_max(area, km) AS mayor, round(max(km), 1) AS km FROM t`,
    resalte: `SELECT anp_nomb AS nombre, ST_AsGeoJSON(tramo) AS geojson FROM cortes_lineas`,
    frase: r => `${r.mayor} es el área protegida con más líneas de transmisión: ${n(r.km)} km de circuito. En total, ${n(r.areas)} áreas protegidas tienen alguna línea dentro.`,
  },
  {
    id: "estaciones",
    leyenda: "Estaciones fuera de la capa de climas",
    nivel: "Rápida", lee: 0.1, // con el índice de cruces (con DuckDB y la geometría: 17,3 MB)
    titulo: "¿Cuántas estaciones meteorológicas hay por tipo de clima?",
    colecciones: ["senamhi-estaciones", "senamhi-clasificacion-climatica"],
    previa: `
      CREATE OR REPLACE TEMP TABLE estaciones_clima AS
      WITH clima AS (SELECT codigo, descripcion, area_km2, ST_MakeValid(geometry) AS geom FROM read_parquet('senamhi-clasificacion-climatica.parquet'))
      SELECT e.codigo AS cod_est, e.entidad, e.geometry, c.codigo, c.descripcion, c.area_km2
      FROM read_parquet('senamhi-estaciones.parquet') e LEFT JOIN clima c ON ST_Intersects(c.geom, e.geometry)`,
    tabla: `
      SELECT c.codigo, c.descripcion AS clima, round(c.area_km2) AS km2, count(e.cod_est) AS estaciones
      FROM read_parquet('senamhi-clasificacion-climatica.parquet') c LEFT JOIN estaciones_clima e USING (codigo)
      GROUP BY ALL ORDER BY estaciones DESC, c.codigo`,
    resumen: `
      SELECT count(DISTINCT cod_est) AS total, count(DISTINCT cod_est) FILTER (WHERE codigo IS NOT NULL) AS dentro,
             count(DISTINCT cod_est) - count(DISTINCT cod_est) FILTER (WHERE codigo IS NOT NULL) AS fuera,
             (SELECT count(*) FROM read_parquet('senamhi-clasificacion-climatica.parquet') c
              WHERE NOT EXISTS (SELECT 1 FROM estaciones_clima e WHERE e.codigo = c.codigo)) AS climas_sin,
             (SELECT arg_max(d, k) FROM (SELECT any_value(descripcion) AS d, count(*) AS k FROM estaciones_clima WHERE codigo IS NOT NULL GROUP BY codigo)) AS clima_mayor,
             (SELECT max(k) FROM (SELECT count(*) AS k FROM estaciones_clima WHERE codigo IS NOT NULL GROUP BY codigo)) AS n_mayor
      FROM estaciones_clima`,
    resalte: `SELECT cod_est AS nombre, ST_AsGeoJSON(geometry) AS geojson FROM estaciones_clima WHERE codigo IS NULL`,
    simple: ESTACIONES_INDICE,
    frase: r => `${n(r.dentro)} de ${n(r.total)} estaciones caen en algún tipo de clima. El que más tiene es "${r.clima_mayor}", con ${n(r.n_mayor)}. ${n(r.climas_sin)} climas no tienen ninguna. En el mapa, las ${n(r.fuera)} estaciones que quedan fuera de la capa de climas.`,
  },
  {
    id: "sismos",
    leyenda: "Epicentros dentro de un área protegida",
    nivel: "Media", lee: 2.6,
    titulo: "¿Cuántos sismos hubo dentro de áreas protegidas?",
    colecciones: ["igp-catalogo-sismico", "sernanp-areas-naturales-protegidas"],
    previa: `
      CREATE OR REPLACE TEMP TABLE sismos_anp AS
      WITH anp AS (${ANP})
      SELECT s.objectid, s.magnitud, s.prof, s.fechaevento, s.geometry, a.anp_cate, a.anp_nomb
      FROM read_parquet('igp-catalogo-sismico.parquet') s JOIN anp a ON ST_Intersects(a.geom, s.geometry)`,
    tabla: `
      SELECT anp_cate || ' ' || anp_nomb AS area, count(*) AS sismos, max(magnitud) AS magnitud_max
      FROM sismos_anp GROUP BY ALL ORDER BY sismos DESC, magnitud_max DESC`,
    resumen: `
      SELECT (SELECT count(*) FROM read_parquet('igp-catalogo-sismico.parquet')) AS total,
             count(DISTINCT objectid) AS dentro, count(DISTINCT anp_nomb) AS areas, max(magnitud) AS mag,
             (SELECT string_agg(DISTINCT anp_cate || ' ' || anp_nomb, ' y ') FROM sismos_anp WHERE magnitud = (SELECT max(magnitud) FROM sismos_anp)) AS area_mayor
      FROM sismos_anp`,
    resalte: `SELECT 'M ' || magnitud || ', ' || strftime(fechaevento, '%Y-%m-%d') AS nombre, ST_AsGeoJSON(geometry) AS geojson FROM sismos_anp`,
    frase: r => `${n(r.dentro)} de ${n(r.total)} sismos del catálogo del IGP (2015 a 2023) tienen su epicentro dentro de ${n(r.areas)} áreas naturales protegidas. El mayor, M ${n(r.mag)}, en ${r.area_mayor}.`,
  },
  {
    id: "lagos",
    leyenda: r => `Lagos y lagunas en ${r.mayor}`,
    nivel: "Rápida", lee: 0.1, // con el índice de cruces (con DuckDB y la geometría: 12,9 MB)
    titulo: "¿Qué área protegida tiene más superficie de lagos y lagunas?",
    colecciones: ["ign-lagos-100k", "sernanp-areas-naturales-protegidas"],
    previa: `
      CREATE OR REPLACE TEMP TABLE lagos_anp AS
      WITH anp AS (${ANP}),
      lagos AS (SELECT OBJECTID, NOMBRE, ST_MakeValid(geometry) AS geom, bbox AS b FROM read_parquet('ign-lagos-100k.parquet'))
      SELECT a.anp_cate, a.anp_nomb, l.OBJECTID, l.NOMBRE,
             CASE WHEN ST_Within(l.geom, a.geom) THEN l.geom ELSE ST_Intersection(a.geom, l.geom) END AS parte
      FROM anp a JOIN lagos l
        ON l.b.xmin <= a.b.xmax AND l.b.xmax >= a.b.xmin AND l.b.ymin <= a.b.ymax AND l.b.ymax >= a.b.ymin
       AND ST_Intersects(a.geom, l.geom)`,
    tabla: `
      SELECT anp_cate || ' ' || anp_nomb AS area, count(DISTINCT OBJECTID) AS cuerpos_de_agua,
             round(sum(ST_Area(ST_Transform(parte, 'OGC:CRS84', 'EPSG:32718'))) / 1e6, 2) AS km2
      FROM lagos_anp GROUP BY ALL ORDER BY km2 DESC`,
    resumen: `
      WITH t AS (SELECT anp_cate || ' ' || anp_nomb AS area, sum(ST_Area(ST_Transform(parte, 'OGC:CRS84', 'EPSG:32718'))) / 1e6 AS km2
                 FROM lagos_anp GROUP BY ALL)
      SELECT arg_max(area, km2) AS mayor, round(max(km2), 2) AS km2, count(*) AS areas FROM t`,
    // Solo los lagos del área ganadora: miles de polígonos chicos en todo el Perú no se ven a escala país.
    resalte: `
      WITH t AS (SELECT anp_nomb, sum(ST_Area(ST_Transform(parte, 'OGC:CRS84', 'EPSG:32718'))) AS a FROM lagos_anp GROUP BY anp_nomb)
      SELECT coalesce(NULLIF(trim(NOMBRE), ''), 'sin nombre') AS nombre, ST_AsGeoJSON(parte) AS geojson
      FROM lagos_anp WHERE anp_nomb = (SELECT arg_max(anp_nomb, a) FROM t)`,
    simple: LAGOS_INDICE,
    frase: r => `${r.mayor} es el área protegida con más superficie de lagos y lagunas: ${n(r.km2)} km². ${n(r.areas)} áreas tienen alguno. En el mapa, en cian, sus lagos y lagunas.`,
  },
  {
    id: "rios-total",
    nivel: "Instantánea", lee: 0.03,
    titulo: "¿Cuántos tramos de río tiene el mapa del IGN?",
    colecciones: ["ign-rios-100k"],
    tabla: `SELECT count(*) AS tramos FROM read_parquet('ign-rios-100k.parquet')`,
    resumen: `SELECT count(*) AS tramos FROM read_parquet('ign-rios-100k.parquet')`,
    // Sin geometría: va por hyparquet (motor.js). El SQL de arriba queda para ?motor=duckdb.
    simple: { tabla: { capa: "ign-rios-100k", op: "contar", como: "tramos" }, resumen: f => f[0] },
    frase: r => `El mapa de ríos del IGN (1:100 000) tiene ${n(r.tramos)} tramos. Para contarlos basta el índice del final del archivo: no hace falta bajar los 85 MB.`,
  },
  {
    id: "cuencas",
    nivel: "Rápida", lee: 0.2,
    titulo: "¿Qué cuencas tienen más tramos de río?",
    colecciones: ["ign-rios-100k"],
    tabla: `
      SELECT CUENCA AS cuenca, count(*) AS tramos FROM read_parquet('ign-rios-100k.parquet')
      WHERE nullif(trim(CUENCA), '') IS NOT NULL GROUP BY 1 ORDER BY 2 DESC`,
    resumen: `
      WITH t AS (SELECT CUENCA AS cuenca, count(*) AS tramos FROM read_parquet('ign-rios-100k.parquet')
                 WHERE nullif(trim(CUENCA), '') IS NOT NULL GROUP BY 1)
      SELECT arg_max(cuenca, tramos) AS mayor, max(tramos) AS tramos, count(*) AS cuencas,
             (SELECT count(*) FROM read_parquet('ign-rios-100k.parquet') WHERE nullif(trim(CUENCA), '') IS NULL) AS sin_cuenca
      FROM t`,
    simple: {
      tabla: { capa: "ign-rios-100k", op: "agrupar", por: "CUENCA", como: "cuenca", medida: { op: "contar", como: "tramos" },
               filtro: [{ columna: "CUENCA", vacio: false }], orden: "desc" },
      extra: { sin_cuenca: { capa: "ign-rios-100k", op: "contar", filtro: [{ columna: "CUENCA", vacio: true }] } },
      resumen: (f, e) => ({ mayor: f[0].cuenca, tramos: f[0].tramos, cuencas: f.length, sin_cuenca: e.sin_cuenca[0].n }),
    },
    frase: r => `La cuenca con más tramos de río es la del ${r.mayor} (${n(r.tramos)}). La capa trae ${n(r.cuencas)} nombres de cuenca, pero varios son la misma escrita de otra forma ("Río Ucayali" y "Rio Ucayali"), y ${n(r.sin_cuenca)} tramos no tienen cuenca. Solo se lee la columna de la cuenca, sin la geometría.`,
  },
  {
    id: "alto-purus",
    nivel: "Rápida", lee: 0.6, // con el índice de cruces (con DuckDB y la geometría: 42,6 MB)
    titulo: "¿Cuántos km de río hay en el PN Alto Purús?",
    leyenda: "Ríos del PN Alto Purús (sin quebradas)",
    colecciones: ["ign-rios-100k", "sernanp-areas-naturales-protegidas"],
    // El filtro por la caja del parque usa números fijos: así DuckDB salta los grupos de filas que no la tocan.
    previa: `
      CREATE OR REPLACE TEMP TABLE rios_alto_purus AS
      WITH a AS (SELECT ST_MakeValid(geometry) AS geom FROM read_parquet('sernanp-areas-naturales-protegidas.parquet')
                 WHERE anp_nomb = 'Alto Purús' AND anp_cate = 'Parque Nacional'),
      r AS (SELECT OBJECTID, NOMBRE, RASGO_PRIN, geometry AS geom FROM read_parquet('ign-rios-100k.parquet')
            WHERE bbox.xmin <= -70.5991 AND bbox.xmax >= -72.4977 AND bbox.ymin <= -9.9999 AND bbox.ymax >= -11.6733)
      SELECT r.OBJECTID, r.NOMBRE, r.RASGO_PRIN,
             CASE WHEN ST_Within(r.geom, a.geom) THEN r.geom ELSE ST_Intersection(a.geom, r.geom) END AS tramo
      FROM a JOIN r ON ST_Intersects(a.geom, r.geom)`,
    tabla: `
      SELECT RASGO_PRIN AS tipo, count(*) AS tramos, round(sum(ST_Length(ST_Transform(tramo, 'OGC:CRS84', 'EPSG:32718'))) / 1000, 1) AS km
      FROM rios_alto_purus GROUP BY 1 ORDER BY km DESC`,
    resumen: `
      SELECT round(sum(ST_Length(ST_Transform(tramo, 'OGC:CRS84', 'EPSG:32718'))) FILTER (WHERE RASGO_PRIN = 'Rio') / 1000, 1) AS rio,
             round(sum(ST_Length(ST_Transform(tramo, 'OGC:CRS84', 'EPSG:32718'))) / 1000, 1) AS red
      FROM rios_alto_purus`,
    // Simplificado solo para dibujar: los 6 931 tramos enteros pesan unos 8 MB de GeoJSON.
    resalte: `
      SELECT coalesce(NULLIF(trim(NOMBRE), ''), 'río sin nombre') AS nombre, ST_AsGeoJSON(ST_SimplifyPreserveTopology(tramo, 0.0005)) AS geojson
      FROM rios_alto_purus WHERE RASGO_PRIN = 'Rio'`,
    simple: ALTO_PURUS_INDICE,
    frase: r => `El PN Alto Purús tiene ${n(r.rio)} km de río, ${n(r.red)} km si se suman las quebradas. En el mapa, solo los ríos (sin quebradas). ` +
      (r.indice ? "La respuesta sale del índice de cruces (los km de cada río dentro de cada área, ya calculados), sin leer geometría; el mapa se dibuja después."
                : "Del archivo de ríos se leen solo los grupos de filas que tocan la caja del parque, pero hoy cada grupo cubre medio Perú, así que se lee más de la mitad del archivo."),
  },
  {
    id: "rios-anp",
    nivel: "Muy lenta", lee: 88,
    titulo: "¿Qué áreas protegidas tienen más km de río?",
    colecciones: ["ign-rios-100k", "sernanp-areas-naturales-protegidas"],
    // Leería casi toda la geometría de los ríos (85 MB): el resultado viene de docs/potencial.md, calculado con DuckDB en el servidor.
    precalculada: {
      filas: [
        { area: "PN Alto Purús", km_rio: 13585.0, km_red: 15844.5 },
        { area: "PN del Manu", km_rio: 8257.4, km_red: 11415.0 },
        { area: "PN Bahuaja-Sonene", km_rio: 6297.3, km_red: 7767.8 },
        { area: "PN Sierra del Divisor", km_rio: 2765.9, km_red: 4694.7 },
        { area: "PN Cordillera Azul", km_rio: 2703.0, km_red: 2805.9 },
      ],
      resumen: { mayor: "PN Alto Purús", km: 13585.0 },
    },
    tabla: `-- Consulta completa en docs/potencial.md (pregunta 5a). Cruza los 235 043 tramos de río con las 104 áreas protegidas.`,
    frase: r => `${r.mayor} tiene la red más larga: ${n(r.km)} km de río. Esta pregunta lee casi toda la geometría de los ríos (85 MB), así que el visor muestra el resultado calculado en el servidor. Con un índice de cruces precalculado podrá responderse en el navegador.`,
  },
];

// Orden de los botones: de la más barata a la más cara (por nivel y, dentro del nivel, por MB).
export const NIVELES = ["Instantánea", "Rápida", "Media", "Lenta", "Muy lenta"];
export const PREGUNTAS = LISTA.sort((a, b) => NIVELES.indexOf(a.nivel) - NIVELES.indexOf(b.nivel) || a.lee - b.lee);
