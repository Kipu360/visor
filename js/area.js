// Área de estudio subida por la persona (feature 027): lee un GeoJSON del disco, junta sus polígonos en un MultiPolygon
// y comprueba los topes. No sale del navegador: el chat solo le cuenta al modelo su nombre, su área y su caja.
const MAX_MB = 5, MAX_VERTICES = 20000, LADO_MAX_KM = 500;

function poligonos(gj, out = []) {
  if (!gj || typeof gj !== "object") return out;
  if (gj.type === "FeatureCollection") (gj.features || []).forEach(f => poligonos(f, out));
  else if (gj.type === "Feature") poligonos(gj.geometry, out);
  else if (gj.type === "GeometryCollection") (gj.geometries || []).forEach(g => poligonos(g, out));
  else if (gj.type === "Polygon") out.push(gj.coordinates);
  else if (gj.type === "MultiPolygon") out.push(...gj.coordinates);
  return out;
}

// Devuelve { nombre, geojson (MultiPolygon), km2, caja }, o lanza un error que se muestra tal cual.
export async function leerArea(archivo) {
  if (archivo.size > MAX_MB * 1048576) throw new Error(`pesa más de ${MAX_MB} MB`);
  let gj;
  try { gj = JSON.parse(await archivo.text()); } catch (_) { throw new Error("no es un GeoJSON válido"); }
  const nombre = (gj.name || gj.features?.[0]?.properties?.nombre || gj.features?.[0]?.properties?.name || archivo.name.replace(/\.(geo)?json$/i, "")).toString().slice(0, 60);
  return validarArea(gj, nombre, { origen: "subida" });
}

// Lo mismo para un área subida o dibujada (feature 028): junta los polígonos, comprueba grados, vértices, lado y que no se
// cruce a sí misma, y da área y caja. opciones.origen: "subida" | "dibujada" (el chat lo dice al modelo).
export async function validarArea(gj, nombre, { origen = "subida", exigirValida = false } = {}) {
  const partes = poligonos(gj);
  if (!partes.length) throw new Error("no tiene polígonos (Polygon o MultiPolygon)");
  let vertices = 0;
  for (const p of partes) for (const anillo of p) {
    if (!Array.isArray(anillo) || anillo.length < 4) throw new Error("tiene un anillo con menos de 4 vértices");
    for (const c of anillo) {
      const [x, y] = c;
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < -180 || x > 180 || y < -90 || y > 90)
        throw new Error("las coordenadas no están en grados (EPSG:4326, lon y lat)");
      vertices++;
    }
  }
  if (vertices > MAX_VERTICES) throw new Error(`tiene ${vertices} vértices; el tope es ${MAX_VERTICES} (simplifícala)`);
  const geojson = { type: "MultiPolygon", coordinates: partes };
  const { describirArea } = await import("./zona.js");
  const d = await describirArea(geojson);
  if (exigirValida && !d.valida) throw new Error("el polígono se cruza a sí mismo");
  const lado = Math.max((d.caja[2] - d.caja[0]) * 111.32 * Math.cos(((d.caja[1] + d.caja[3]) / 2) * Math.PI / 180), (d.caja[3] - d.caja[1]) * 110.57);
  if (lado > LADO_MAX_KM) throw new Error(`mide más de ${LADO_MAX_KM} km de lado`);
  return { nombre, geojson, km2: d.km2, caja: d.caja, origen };
}
