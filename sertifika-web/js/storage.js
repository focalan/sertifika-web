// Tarayıcıda saklama: ayarlar -> localStorage, PDF şablonları ve yüklenen fontlar -> IndexedDB
const LS_KEY = "sertifika.ayarlar.v1";
const DB_NAME = "sertifika-web";

export const DEFAULTS = () => ({
  principals: {},            // { okul: müdür adı }
  levelMap: {},              // { seviye: [şablonId, ...] }
  layouts: {},               // { şablonId: { student:{x,y}, principal:{x,y} } }
  styles: {},                // { şablonId: { alan: { fontId, color, size } } }  (şablona özel yazı ayarları)
  view: { studentColor: "#000000", principalColor: "#000000", dateColor: "#000000", branchColor: "#000000", certNoColor: "#000000", grid: false, showSample: true },
  style: { studentSize: 24, principalSize: 16, dateSize: 14, branchSize: 14, certNoSize: 12, maxWidth: 520, fontId: "", fonts: {} },
  nameFormat: { student: "asis", principal: "asis" },   // asis | title | upper | lower
  output: { dateIso: "", prefix: "", start: 1, digits: 4 },
  currentTemplateId: "",
});

export function loadSettings() {
  const d = DEFAULTS();
  try {
    const s = JSON.parse(localStorage.getItem(LS_KEY) || "{}");
    return {
      ...d, ...s,
      view: { ...d.view, ...(s.view || {}) },
      style: { ...d.style, ...(s.style || {}) },
      nameFormat: { ...d.nameFormat, ...(s.nameFormat || {}) },
      output: { ...d.output, ...(s.output || {}) },
    };
  } catch { return d; }
}

export function saveSettings(settings) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(settings)); return true; }
  catch { return false; }
}

let dbPromise;
function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("templates", { keyPath: "id" });
      req.result.createObjectStore("fonts", { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}
const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

export async function idbAll(store) { const d = await db(); return wrap(d.transaction(store).objectStore(store).getAll()); }
export async function idbPut(store, value) { const d = await db(); return wrap(d.transaction(store, "readwrite").objectStore(store).put(value)); }
export async function idbDelete(store, id) { const d = await db(); return wrap(d.transaction(store, "readwrite").objectStore(store).delete(id)); }
