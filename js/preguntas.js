// Preguntas de ejemplo: las 5 de docs/potencial.md, con su SQL.
// Cada colección se lee como read_parquet('<coleccion>.parquet') (lo registra consulta.js).
// tabla: lo que se muestra. resumen: una fila para la frase. resalte: filas con `geojson` (y `nombre`) para el mapa.

const n = x => Number(x).toLocaleString("es-PE");

const ANP = `SELECT anp_cate, anp_nomb, ST_MakeValid(geometry) AS geom, bbox AS b FROM read_parquet('sernanp-areas-naturales-protegidas.parquet')`;

export const PREGUNTAS = [
  {
    id: "grifos",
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
    frase: r => `${n(r.dentro)} de ${n(r.total)} estaciones caen en algún tipo de clima. El que más tiene es "${r.clima_mayor}", con ${n(r.n_mayor)}. ${n(r.climas_sin)} climas no tienen ninguna. En el mapa, las ${n(r.fuera)} estaciones que quedan fuera de la capa de climas.`,
  },
  {
    id: "sismos",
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
    titulo: "¿Qué área protegida tiene más lagos y lagunas?",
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
    frase: r => `${r.mayor} es el área protegida con más superficie de lagos y lagunas: ${n(r.km2)} km². ${n(r.areas)} áreas tienen alguno. En el mapa, los lagos de ${r.mayor}.`,
    // Los ríos (81 MB) no se bajan en el navegador: el resultado viene de docs/potencial.md.
    nota: "Ríos: el PN Alto Purús tiene la red más larga, 13 585 km de río (15 845 km con quebradas). Calculado con DuckDB fuera del navegador, porque la capa de ríos pesa 81 MB.",
  },
];
