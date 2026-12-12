// Ortak yardımcılar
export const CAP_RATIO = 0.7; // Yazının dikey ortalanması için büyük harf yüksekliği oranı

// Türkçe karakterleri sadeleştirip küçük harfe çevirir (sütun/seviye eşleştirme için)
export function foldTr(value) {
  return String(value ?? "")
    .trim()
    .toLocaleLowerCase("tr-TR")
    .replace(/\u0307/g, "")
    .replace(/ç/g, "c").replace(/ğ/g, "g").replace(/ı/g, "i")
    .replace(/ö/g, "o").replace(/ş/g, "s").replace(/ü/g, "u");
}

// '10', '10.', '10.0', '10. sınıf', '10. Seviye' -> aynı anahtar (num:10)
// '4 Yaş' gibi başka bir birim içerenler ayrı kalır (num:4:yas); '4. sınıf' ile karışmaz.
const PLAIN_LEVEL_WORDS = ["", "sinif", "sinifi", "seviye", "seviyesi", "kademe", "level"];
export function normalizeLevelKey(value) {
  const s = foldTr(value);
  const m = s.match(/\d+/);
  if (!m) return "txt:" + s.replace(/[^a-z0-9]/g, "");
  const rest = s.replace(/\d+/g, " ").replace(/[^a-z]/g, "");
  return "num:" + parseInt(m[0], 10) + (PLAIN_LEVEL_WORDS.includes(rest) ? "" : ":" + rest);
}

export function cleanFilename(value) {
  return String(value ?? "")
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/, "");
}

export function levelFilename(level) {
  let v = String(level ?? "").trim().replace(/\s+/g, "").replace(/\.+$/, "");
  if (!foldTr(v).endsWith("sinif")) v += ".sınıf";
  return v;
}

export function hexToRgb01(hex) {
  const h = /^#[0-9a-f]{6}$/i.test(hex) ? hex : "#000000";
  return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
}

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === "class") node.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(node.style, v);
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export const nextFrame = () => new Promise((r) => setTimeout(r, 0));

export function bytesToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(bin);
}
export function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function hashBytes(bytes) {
  try {
    const d = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(d)).slice(0, 10).map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 16777619) >>> 0; }
    return "f" + h.toString(16) + bytes.length.toString(16);
  }
}

// İsim biçimi: asis | title (Ad Soyad) | upper (AD SOYAD) | lower (ad soyad) – Türkçe İ/ı kurallarıyla
export function formatNameTr(text, mode) {
  const t = String(text ?? "");
  if (!t) return t;
  if (mode === "upper") return t.toLocaleUpperCase("tr-TR");
  if (mode === "lower") return t.toLocaleLowerCase("tr-TR");
  if (mode === "title") {
    return t.toLocaleLowerCase("tr-TR").replace(/(^|[\s-])(\S)/g, (m, p, c) => p + c.toLocaleUpperCase("tr-TR"));
  }
  return t;
}

// 2026-12-04 -> 04.12.2026
export function formatDateTr(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  if (m) return `${m[3]}.${m[2]}.${m[1]}`;
  const d = new Date();
  return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`;
}

// Excel'deki tarih hücreleri sayı (seri no) olarak gelir: 46000 -> 04.12.2025 gibi
export function cellToDateText(v) {
  const s = String(v ?? "").trim();
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const n = parseFloat(s);
    if (n > 20000 && n < 80000) {
      const d = new Date(Math.round((n - 25569) * 86400000));
      return `${String(d.getUTCDate()).padStart(2, "0")}.${String(d.getUTCMonth() + 1).padStart(2, "0")}.${d.getUTCFullYear()}`;
    }
  }
  return s;
}
