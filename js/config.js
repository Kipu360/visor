// Configuración del visor. Las capas no se escriben aquí: salen del catálogo.
export const BASE = "https://huggingface.co/buckets/Kipu360/pmtiles/resolve";
export const CATALOGO = BASE + "/catalog.json";
export const ENCENDIDA = "sernanp-areas-naturales-protegidas"; // la que se ve al abrir; si no existe, ninguna
export const MAPA_BASE = "https://tiles.openfreemap.org/styles/positron"; // libre, sin clave (OpenFreeMap, datos de OpenStreetMap)
export const PERU = [[-81.4, -18.4], [-68.6, 0.1]];
export const PALETA = ["#e15759", "#4e79a7", "#f28e2b", "#59a14f", "#b07aa1", "#76b7b2", "#9c755f", "#edc948", "#ff9da7", "#1b3a5c", "#6b8e23", "#bab0ac"];
export const MOVIL = "(max-width: 720px)"; // igual que en css/visor.css

const params = new URLSearchParams(location.search);
export const TODAS = params.has("todas"); // ?todas prende todas las capas
export const PANEL_ABIERTO = params.has("panel"); // ?panel deja el panel abierto en el celular
