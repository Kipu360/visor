// Configuración del visor. Las capas no se escriben aquí: salen del catálogo.
export const BASE = "https://huggingface.co/buckets/Kipu360/pmtiles/resolve";
const params = new URLSearchParams(location.search);
// ?catalogo=<url> abre otro catálogo del mismo bucket (pruebas: feature 019). Una URL de otro lugar se ignora.
const otro = params.get("catalogo");
export const CATALOGO = otro && otro.startsWith(BASE + "/") && otro.endsWith("/catalog.json") && !otro.includes("..") ? otro : BASE + "/catalog.json";
export const DE_PRUEBA = CATALOGO !== BASE + "/catalog.json";
export const ENCENDIDA = null; // capa que se ve al abrir: ninguna (feature 017); ?todas las prende todas
export const MAPA_BASE = "https://tiles.openfreemap.org/styles/positron"; // libre, sin clave (OpenFreeMap, datos de OpenStreetMap)
export const PERU = [[-81.4, -18.4], [-68.6, 0.1]];
export const PALETA = ["#e15759", "#4e79a7", "#f28e2b", "#59a14f", "#b07aa1", "#76b7b2", "#9c755f", "#edc948", "#ff9da7", "#1b3a5c", "#6b8e23", "#bab0ac"];
export const MOVIL = "(max-width: 720px)"; // igual que en css/visor.css
export const DUCKDB = "1.32.0"; // versión fija de @duckdb/duckdb-wasm (trae DuckDB 1.4.3)

export const RESALTE = { relleno: "#00e5ff", borde: "#1d2329" }; // cian: la paleta de capas ya usa amarillo (#edc948)

export const TODAS = params.has("todas"); // ?todas prende todas las capas
export const PANEL_ABIERTO = params.has("panel"); // ?panel deja el panel abierto en el celular
export const PREGUNTA = params.get("pregunta"); // ?pregunta=<id> corre esa pregunta al abrir (pruebas y enlaces)
// Hasta este peso (MiB, como el `mb` de catalogo.js) la capa se baja entera; más pesada, se lee por rangos (docs/capas-pesadas.md).
// ?rangos lee todo por rangos (pruebas).
export const LIMITE_ENTERO_MB = params.has("rangos") ? 0 : Number(params.get("limite") || 2); // ?limite=<MiB> para pruebas
export const CDN_DIRECTO = !params.has("conredirect"); // ?conredirect lee por rangos pasando cada pedido por el redirect (pruebas)
export const MOTOR = params.get("motor"); // ?motor=duckdb fuerza DuckDB también en las preguntas simples (pruebas)
// ?chat=<url del Worker> muestra el chat (Fase 19: solo un Worker local, http://127.0.0.1:<puerto> o localhost).
const chat = params.get("chat");
// El Worker público del chat (Fase 21; lo publica scripts/publicar_worker.sh). Mientras sea null, el chat solo aparece
// con ?chat=http://127.0.0.1:<puerto> (un Worker local).
const CHAT_PUBLICO = "https://kipu360-chat.kipu360.workers.dev";
const chatLocal = chat && /^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(chat) ? chat.replace(/\/$/, "") : null;
export const CHAT = chatLocal || CHAT_PUBLICO;
