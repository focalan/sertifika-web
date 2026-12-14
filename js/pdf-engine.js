// PDF üretimi (pdf-lib + fontkit). Konumlar PDF noktası cinsindendir; orijin sol-üst köşedir.
import { CAP_RATIO, hexToRgb01 } from "./util.js";

const FONTKIT_SOURCES = [
  "vendor/fontkit.umd.min.js",
  "https://cdn.jsdelivr.net/npm/@pdf-lib/fontkit@1.1.1/dist/fontkit.umd.min.js",
];
let fontkitPromise;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error("yüklenemedi: " + src));
    document.head.append(s);
  });
}

export function ensureFontkit() {
  if (window.fontkit) return Promise.resolve(window.fontkit);
  fontkitPromise ??= (async () => {
    for (const src of FONTKIT_SOURCES) {
      try { await loadScript(src); if (window.fontkit) return window.fontkit; } catch { /* sıradaki kaynağı dene */ }
    }
    fontkitPromise = undefined;
    throw new Error("Yazı tipi motoru (fontkit) yüklenemedi. İnternet bağlantınızı kontrol edin veya vendor/fontkit.umd.min.js dosyasını ekleyin.");
  })();
  return fontkitPromise;
}

const FIELD_KEYS = ["student", "principal", "date", "branch", "certNo"];

function drawCentered(page, font, text, pos, baseSize, colorHex, maxWidth, pageH) {
  if (!text || !pos) return;
  const { rgb } = PDFLib;
  let size = baseSize;
  let width = font.widthOfTextAtSize(text, size);
  if (maxWidth > 0 && width > maxWidth) { size = size * (maxWidth / width); width = font.widthOfTextAtSize(text, size); }
  const [r, g, b] = hexToRgb01(colorHex);
  page.drawText(text, {
    x: pos.x - width / 2,
    y: pageH - (pos.y + (CAP_RATIO * size) / 2),
    size, font, color: rgb(r, g, b),
  });
}

/**
 * Tek bir PDF üretir: her kayıt için şablon sayfasının bir kopyası.
 * Şablon sayfası yalnızca bir kez gömülür (dosya boyutu küçük kalır).
 * items: [{ student, principal, date, branch, certNo }]  (alan başına metin)
 * fonts: { alan: { id, bytes } }, style: { sizes: { alan: punto }, maxWidth }, colors: { alan: "#rrggbb" }
 */
export async function buildPdf({ templateBytes, fonts, items, layout, style, colors, onItem }) {
  const fontkit = await ensureFontkit();
  const { PDFDocument } = PDFLib;
  const out = await PDFDocument.create();
  out.registerFontkit(fontkit);
  // Her alan kendi yazı tipini kullanabilir; aynı yazı tipi PDF'e bir kez gömülür
  const cache = new Map(), fontOf = {};
  for (const f of FIELD_KEYS) {
    if (!layout[f]) continue;
    const { id, bytes } = fonts[f];
    if (!cache.has(id)) cache.set(id, await out.embedFont(bytes, { subset: false }));
    fontOf[f] = cache.get(id);
  }

  const src = await PDFDocument.load(templateBytes, { ignoreEncryption: true });
  const srcPage = src.getPage(0);
  const cb = srcPage.getCropBox();
  const embedded = await out.embedPage(srcPage, { left: cb.x, bottom: cb.y, right: cb.x + cb.width, top: cb.y + cb.height });
  const W = cb.width, H = cb.height;

  for (let i = 0; i < items.length; i++) {
    const page = out.addPage([W, H]);
    page.drawPage(embedded, { x: 0, y: 0, width: W, height: H });
    for (const f of FIELD_KEYS) {
      drawCentered(page, fontOf[f], items[i][f], layout[f], style.sizes[f], colors[f], style.maxWidth, H);
    }
    if (onItem) await onItem(i + 1, items.length);
  }
  return out.save({ useObjectStreams: true });
}
