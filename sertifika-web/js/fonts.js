// Yazı tipi kaydı: hazır paket (fonts/ klasörü) + kullanıcının yüklediği .ttf/.otf dosyaları
import { idbAll, idbPut, idbDelete } from "./storage.js";

export const BUNDLED = [
  { id: "carlito", label: "Carlito (Calibri benzeri)", file: "Carlito-Regular.ttf" },
  { id: "carlito-b", label: "Carlito Kalın", file: "Carlito-Bold.ttf" },
  { id: "libsans", label: "Liberation Sans (Arial benzeri)", file: "LiberationSans-Regular.ttf" },
  { id: "libsans-b", label: "Liberation Sans Kalın", file: "LiberationSans-Bold.ttf" },
  { id: "libserif", label: "Liberation Serif (Times benzeri)", file: "LiberationSerif-Regular.ttf" },
  { id: "libserif-b", label: "Liberation Serif Kalın", file: "LiberationSerif-Bold.ttf" },
  { id: "caladea", label: "Caladea (Cambria benzeri)", file: "Caladea-Regular.ttf" },
  { id: "caladea-b", label: "Caladea Kalın", file: "Caladea-Bold.ttf" },
  { id: "cardo", label: "Cardo (klasik)", file: "Cardo-Regular.ttf" },
  { id: "cardo-b", label: "Cardo Kalın", file: "Cardo-Bold.ttf" },
  { id: "crimson", label: "Crimson Text", file: "CrimsonText-Regular.ttf" },
  { id: "crimson-b", label: "Crimson Text Kalın", file: "CrimsonText-Bold.ttf" },
  { id: "bonum", label: "TeX Gyre Bonum (Bookman benzeri)", file: "texgyrebonum-regular.ttf" },
  { id: "bonum-b", label: "TeX Gyre Bonum Kalın", file: "texgyrebonum-bold.ttf" },
  { id: "chorus", label: "TeX Gyre Chorus (el yazısı / italik)", file: "texgyrechorus-mediumitalic.ttf" },
  { id: "poppins", label: "Poppins", file: "Poppins-Regular.ttf" },
  { id: "poppins-b", label: "Poppins Kalın", file: "Poppins-Bold.ttf" },
  { id: "fira", label: "Fira Sans", file: "FiraSans-Regular.ttf" },
  { id: "fira-b", label: "Fira Sans Kalın", file: "FiraSans-Bold.ttf" },
];

export class FontRegistry {
  constructor() { this.items = []; this.bytesCache = new Map(); }

  get(id) { return this.items.find((f) => f.id === id); }
  family(id) { return this.get(id)?.family ?? "sans-serif"; }

  async init() {
    for (const f of BUNDLED) {
      const item = { ...f, family: "sf-" + f.id, url: "fonts/" + f.file, user: false };
      this.items.push(item);
    }
    try {
      for (const u of await idbAll("fonts")) this.items.push(this._userItem(u));
    } catch { /* IndexedDB kullanılamıyorsa hazır fontlarla devam */ }
    await Promise.allSettled(this.items.map((i) => this._register(i)));
  }

  _userItem(u) {
    this.bytesCache.set(u.id, new Uint8Array(u.bytes));
    return { id: u.id, label: u.label + " (yüklenen)", family: "sf-" + u.id, user: true };
  }

  async _register(item) {
    try {
      const src = item.url ? `url(${item.url})` : this.bytesCache.get(item.id).slice().buffer;
      const face = new FontFace(item.family, src);
      await face.load();
      document.fonts.add(face);
      item.ready = true;
    } catch { item.ready = false; }
  }

  // Yalnızca TrueType (glyf) tabanlı yazı tipleri PDF'e güvenle gömülür
  static check(bytes) {
    const tag = String.fromCharCode(...bytes.subarray(0, 4));
    if (tag === "OTTO") throw new Error("Bu yazı tipi CFF (OpenType-PostScript) tabanlı; PDF'e doğru gömülemez. Aynı yazı tipinin .ttf (TrueType) sürümünü kullanın.");
    if (tag === "ttcf") throw new Error("Yazı tipi koleksiyonları (.ttc) desteklenmiyor; tek dosyalı .ttf sürümünü kullanın.");
    if (!(tag === "\x00\x01\x00\x00" || tag === "true")) throw new Error("Bu dosya yazı tipi olarak okunamadı (.ttf olmalı).");
  }

  async addUserFont(file) {
    return this.addFontBytes(new Uint8Array(await file.arrayBuffer()), file.name.replace(/\.(ttf|otf)$/i, ""));
  }

  async addFontBytes(bytes, label) {
    FontRegistry.check(bytes);
    const id = "u-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const rec = { id, label, bytes };
    await idbPut("fonts", rec);
    const item = this._userItem(rec);
    this.items.push(item);
    await this._register(item);
    if (!item.ready) {
      this.items.pop(); await idbDelete("fonts", id); this.bytesCache.delete(id);
      throw new Error("Bu dosya tarayıcıda yazı tipi olarak yüklenemedi.");
    }
    return item;
  }

  hasUserLabel(label) { return this.items.some((f) => f.user && f.label === label + " (yüklenen)"); }

  async removeUserFont(id) {
    await idbDelete("fonts", id);
    this.bytesCache.delete(id);
    this.items = this.items.filter((f) => f.id !== id);
  }

  async getBytes(id) {
    if (this.bytesCache.has(id)) return this.bytesCache.get(id);
    const item = this.get(id);
    if (!item?.url) throw new Error("Yazı tipi bulunamadı.");
    const res = await fetch(item.url);
    if (!res.ok) throw new Error("Yazı tipi dosyası yüklenemedi: " + item.file);
    const bytes = new Uint8Array(await res.arrayBuffer());
    this.bytesCache.set(id, bytes);
    return bytes;
  }
}
