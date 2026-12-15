import * as pdfjsLib from "../vendor/pdf.min.mjs";
import {
  CAP_RATIO, foldTr, normalizeLevelKey, cleanFilename, levelFilename, escapeHtml, el,
  downloadBlob, nextFrame, bytesToBase64, base64ToBytes, hashBytes,
  formatNameTr, formatDateTr, cellToDateText,
} from "./util.js";
import { readTableFile } from "./table-reader.js";
import { loadSettings, saveSettings, idbAll, idbPut, idbDelete } from "./storage.js";
import { FontRegistry } from "./fonts.js";
import { buildPdf } from "./pdf-engine.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdf.worker.min.mjs", import.meta.url).href;

const $ = (id) => document.getElementById(id);
const COL_NAMES = {
  name: ["İSİM", "ISIM", "AD", "ADI", "ÖĞRENCİ ADI"],
  surname: ["SOYİSİM", "SOYISIM", "SOYAD", "SOYADI"],
  school: ["OKUL", "OKUL ADI"],
  level: ["SEVİYE", "SEVIYE", "SINIF", "SINIF SEVİYESİ"],
  principal: ["Okul Müdürü", "OKUL MÜDÜRÜ", "Müdür", "MUDUR"],
  branch: ["ŞUBE", "SUBE"],
  date: ["TARİH", "TARIH", "SERTİFİKA TARİHİ", "SERTIFIKA TARIHI"],
  certNo: ["SERTİFİKA NO", "SERTIFIKA NO", "SERTİFİKA NUMARASI", "BELGE NO"],
};
const COL_TITLES = { name: "İSİM", surname: "SOYİSİM", school: "OKUL", level: "SEVİYE" };

const FIELDS = [
  { key: "student", title: "Öğrenci Adı", sizeKey: "studentSize", colorKey: "studentColor", marker: "#1479e8" },
  { key: "principal", title: "Okul Müdürü Adı", sizeKey: "principalSize", colorKey: "principalColor", marker: "#e04444" },
  { key: "date", title: "Tarih", sizeKey: "dateSize", colorKey: "dateColor", marker: "#1e9e5a" },
  { key: "branch", title: "Şube", sizeKey: "branchSize", colorKey: "branchColor", marker: "#8e44ad" },
  { key: "certNo", title: "Sertifika No", sizeKey: "certNoSize", colorKey: "certNoColor", marker: "#d67a00" },
];
const FIELD = (key) => FIELDS.find((f) => f.key === key);

const S = {
  settings: loadSettings(),
  students: null,            // { headers, rows }
  cols: null,
  excelName: "",
  principalFromExcel: {},
  templates: [],             // { id, name, bytes }
  selectedRow: -1,
  selectedPrincipal: null,
  selectedMap: null,         // { level, id }
  exclude: { schools: new Set(), levels: new Set() },   // üretimden hariç tutulanlar
  fonts: new FontRegistry(),
  busy: false,
  testUrl: null,
  zipUrl: null,
};

/* ---------- Genel yardımcılar ---------- */
let toastTimer;
function toast(msg, isErr = false) {
  const t = $("toast");
  t.textContent = msg; t.className = "toast" + (isErr ? " err" : "");
  // popover: açık bir iletişim kutusunun da üstünde görünür
  try { if (t.matches(":popover-open")) t.hidePopover(); t.showPopover(); } catch { t.style.display = "block"; }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { try { t.hidePopover(); } catch { t.style.display = "none"; } }, isErr ? 9000 : 3500);
}
const setStatus = (msg) => { $("status").textContent = msg; };
function persist() {
  if (!saveSettings(S.settings)) toast("Ayarlar bu tarayıcıda saklanamadı (depolama dolu veya kapalı olabilir).", true);
}

function modal({ title, body, buttons }) {
  buttons ??= [{ label: "İptal", value: null }, { label: "Tamam", value: true, primary: true }];
  return new Promise((resolve) => {
    let result = null;
    const dlg = el("dialog", {});
    const foot = el("div", { class: "dlg-foot" });
    for (const b of buttons) {
      foot.append(el("button", {
        class: b.primary ? "primary" : "",
        onclick: () => {
          if (b.validate && b.validate() === false) return;
          result = typeof b.value === "function" ? b.value() : b.value;
          dlg.close();
        },
      }, b.label));
    }
    dlg.append(el("div", { class: "dlg-head" }, title), el("div", { class: "dlg-body" }, body), foot);
    dlg.addEventListener("close", () => { dlg.remove(); resolve(result); });
    document.body.append(dlg);
    dlg.showModal();
  });
}

/* ---------- Sütunlar ve öğrenci verisi ---------- */
function findCol(headers, candidates) {
  const wanted = candidates.map(foldTr);
  return headers.find((h) => wanted.includes(foldTr(h))) ?? null;
}
function resolveCols(headers) {
  const cols = {};
  for (const k of Object.keys(COL_NAMES)) cols[k] = findCol(headers, COL_NAMES[k]);
  return cols;
}
function missingCols() {
  if (!S.cols) return Object.values(COL_TITLES);
  return Object.entries(COL_TITLES).filter(([k]) => !S.cols[k]).map(([, v]) => v);
}
const fullName = (row) => `${row[S.cols.name] ?? ""} ${row[S.cols.surname] ?? ""}`.replace(/\s+/g, " ").trim();
function formatCertNo(n) {
  const o = S.settings.output;
  return (o.prefix || "") + String(n).padStart(Math.max(1, parseInt(o.digits, 10) || 1), "0");
}
// Bir öğrenci satırı için tüm alan metinleri
function textsFor(row, seq) {
  const o = S.settings.output, c = S.cols, nf = S.settings.nameFormat;
  return {
    student: formatNameTr(fullName(row), nf.student),
    principal: formatNameTr(principalFor(row[c.school]), nf.principal),
    date: (c.date && cellToDateText(row[c.date])) || formatDateTr(o.dateIso),
    branch: c.branch ? row[c.branch] || "" : "",
    certNo: (c.certNo && row[c.certNo]) || (seq != null ? formatCertNo(seq) : ""),
  };
}
const normSchool = (v) => foldTr(v).replace(/[^a-z0-9]/g, "");
let principalIdx = null;   // normalize okul adı -> müdür (elle girilen / içe aktarılan)
function principalIndex() {
  if (!principalIdx) {
    principalIdx = new Map();
    for (const [k, v] of Object.entries(S.settings.principals)) if ((v || "").trim()) principalIdx.set(normSchool(k), v.trim());
  }
  return principalIdx;
}
const principalFor = (school) => principalIndex().get(normSchool(school)) || S.principalFromExcel[school] || "";
function clearPrincipalOverride(school) {
  const n = normSchool(school);
  for (const k of Object.keys(S.settings.principals)) if (normSchool(k) === n) delete S.settings.principals[k];
  principalIdx = null;
}

async function loadExcelFile(file) {
  try {
    const table = await readTableFile(file);
    S.students = table;
    S.excelName = file.name;
    S.cols = resolveCols(table.headers);
    S.selectedRow = -1;
    S.exclude = { schools: new Set(), levels: new Set() };
    S.principalFromExcel = {};
    if (S.cols.school && S.cols.principal) {
      for (const r of table.rows) {
        const sc = r[S.cols.school];
        if (sc && !S.principalFromExcel[sc] && r[S.cols.principal]) S.principalFromExcel[sc] = r[S.cols.principal];
      }
    }
    $("excelLabel").textContent = `📊 ${file.name} · ${table.rows.length} kayıt`;
    $("excelLabel").classList.add("ok");
    renderData(); renderPrincipals(); renderFilter(); renderPlan(); drawOverlay();
    const miss = missingCols();
    if (miss.length) toast("Excel'de gerekli sütunlar bulunamadı: " + miss.join(", "), true);
    else toast(`${table.rows.length} kayıt yüklendi.`);
    setStatus(`Excel yüklendi: ${table.rows.length} kayıt, ${table.headers.length} sütun.`);
  } catch (e) {
    toast("Excel okunamadı: " + e.message, true);
  }
}

function renderData() {
  const has = !!S.students;
  $("dataEmpty").hidden = has; $("dataWrap").hidden = !has;
  if (!has) return;
  const { headers, rows } = S.students;
  const table = $("dataTable");
  table.innerHTML = "";
  table.append(el("thead", {}, el("tr", {}, el("th", {}, "#"), headers.map((h) => el("th", {}, h)))));
  const tb = el("tbody");
  rows.slice(0, 1000).forEach((r, i) => {
    const tr = el("tr", { "data-i": i, class: i === S.selectedRow ? "sel" : "" },
      el("td", {}, i + 1), headers.map((h) => el("td", {}, r[h])));
    tr.addEventListener("click", () => {
      S.selectedRow = S.selectedRow === i ? -1 : i;
      tb.querySelectorAll("tr.sel").forEach((x) => x.classList.remove("sel"));
      if (S.selectedRow >= 0) tr.classList.add("sel");
      drawOverlay();
    });
    tb.append(tr);
  });
  table.append(tb);
  $("moreRows")?.remove();
  if (rows.length > 1000) table.after(el("p", { class: "muted", id: "moreRows" }, `İlk 1000 kayıt gösteriliyor (toplam ${rows.length}). Üretimde tüm kayıtlar kullanılır.`));
}

/* ---------- Okul müdürleri ---------- */
function schoolList() {
  if (!S.students || !S.cols?.school) return [];
  return [...new Set(S.students.rows.map((r) => r[S.cols.school]).filter(Boolean))];
}
function renderPrincipals() {
  const t = $("principalTable");
  t.innerHTML = "";
  t.append(el("thead", {}, el("tr", {}, ["Okul", "Excel'den Gelen Müdür", "Kullanılacak Müdür"].map((h) => el("th", {}, h)))));
  const tb = el("tbody");
  for (const school of schoolList()) {
    const excel = S.principalFromExcel[school] || "";
    const used = principalFor(school);
    const tr = el("tr", { class: school === S.selectedPrincipal ? "sel" : "" },
      el("td", {}, school), el("td", {}, excel), el("td", {}, used));
    tr.addEventListener("click", () => {
      S.selectedPrincipal = school;
      tb.querySelectorAll("tr.sel").forEach((x) => x.classList.remove("sel"));
      tr.classList.add("sel");
    });
    tr.addEventListener("dblclick", editPrincipal);
    tb.append(tr);
  }
  t.append(tb);
  $("noSchools")?.remove();
  if (!tb.children.length) t.after(el("p", { class: "muted", id: "noSchools" }, "Okul listesi için önce Excel yükleyin (OKUL sütunu gerekir)."));
}
async function editPrincipal() {
  const school = S.selectedPrincipal;
  if (!school) return toast("Önce listeden bir okul seçin.", true);
  const input = el("input", { type: "text", value: principalFor(school), style: { width: "100%" } });
  const ok = await modal({
    title: "Müdür ismini düzenle",
    body: [el("p", {}, `${school} için kullanılacak müdür:`), input],
    buttons: [{ label: "İptal", value: null }, { label: "Kaydet", value: true, primary: true, validate: () => {
      if (!input.value.trim()) { toast("Müdür ismi boş bırakılamaz.", true); return false; }
    } }],
  });
  if (!ok) return;
  const v = input.value.trim();
  clearPrincipalOverride(school);
  if (v !== (S.principalFromExcel[school] || "")) { S.settings.principals[school] = v; principalIdx = null; }
  persist(); renderPrincipals(); drawOverlay();
}
function resetPrincipal() {
  const school = S.selectedPrincipal;
  if (!school) return toast("Önce listeden bir okul seçin.", true);
  clearPrincipalOverride(school);
  persist(); renderPrincipals(); drawOverlay();
}

// Müdür adlarını ayrı bir Excel/CSV dosyasından içe aktar
const SCHOOL_COLS = ["OKUL", "OKUL ADI", "KURUM", "KURUM ADI"];
const PRINCIPAL_COLS = ["Okul Müdürü", "OKUL MÜDÜRÜ", "Müdür", "MUDUR", "MÜDÜR ADI", "MÜDÜR ADI SOYADI", "OKUL MÜDÜRÜ ADI"];
async function importPrincipals(file) {
  try {
    const table = await readTableFile(file);
    const sc = findCol(table.headers, SCHOOL_COLS), pc = findCol(table.headers, PRINCIPAL_COLS);
    if (!sc || !pc) throw new Error("Dosyada OKUL ve Okul Müdürü sütunları bulunamadı. Başlık satırında 'OKUL' ve 'Okul Müdürü' (veya 'MÜDÜR') yazmalıdır.");
    const incoming = new Map();
    for (const r of table.rows) {
      const school = (r[sc] || "").trim(), name = (r[pc] || "").trim();
      if (school && name) incoming.set(normSchool(school), { school, name });
    }
    if (!incoming.size) throw new Error("Dosyada okul-müdür eşleşmesi bulunamadı.");
    const mine = schoolList();
    const byNorm = new Map(mine.map((x) => [normSchool(x), x]));
    const matched = [], extra = [];
    for (const [n, { school, name }] of incoming) (byNorm.has(n) ? matched : extra).push({ school: byNorm.get(n) || school, name });
    const missing = mine.filter((x) => !incoming.has(normSchool(x)));
    const listBox = (items) => el("div", { class: "small-list" }, items.map((t) => el("div", {}, t)));
    const body = [];
    if (matched.length) body.push(el("p", {}, `${matched.length} okul öğrenci listenizle eşleşti ve güncellenecek:`), listBox(matched.map((m) => `${m.school} → ${m.name}`)));
    if (extra.length) body.push(el("p", {}, mine.length
      ? `${extra.length} okul öğrenci listenizde bulunmuyor; yine de kaydedilecek (listede o okul olursa kullanılır):`
      : "Öğrenci listesi henüz yüklenmedi. Müdür adları kaydedilecek ve liste yüklendiğinde okul adına göre otomatik eşleşecek:"),
      listBox(extra.map((m) => `${m.school} → ${m.name}`)));
    if (missing.length) body.push(el("p", { class: "muted" }, `Dosyada müdürü olmayan okullar (mevcut değer korunur): ${missing.join(", ")}`));
    const ok = await modal({ title: "Müdür listesini yükle", body, buttons: [{ label: "İptal", value: null }, { label: "Uygula", value: true, primary: true }] });
    if (!ok) return;
    for (const m of [...matched, ...extra]) { clearPrincipalOverride(m.school); S.settings.principals[m.school] = m.name; }
    principalIdx = null;
    persist(); renderPrincipals(); drawOverlay();
    toast(`${matched.length + extra.length} müdür adı yüklendi.`);
  } catch (e) { toast("Müdür listesi okunamadı: " + e.message, true); }
}

/* ---------- Şablon kitaplığı ---------- */
const currentTemplate = () => S.templates.find((t) => t.id === S.settings.currentTemplateId) || S.templates[0] || null;
const tplById = (id) => S.templates.find((t) => t.id === id);
const tplStem = (t) => t.name.replace(/\.pdf$/i, "");

async function addTemplateFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  // Geçerli bir PDF mi?
  const task = pdfjsLib.getDocument({ data: bytes.slice() });
  let doc;
  try { doc = await task.promise; }
  catch { throw new Error(`'${file.name}' geçerli bir PDF değil veya parola korumalı.`); }
  const pages = doc.numPages;
  await task.destroy();
  if (!pages) throw new Error("PDF dosyasında sayfa bulunamadı.");
  const id = await hashBytes(bytes);
  let tpl = tplById(id);
  if (!tpl) {
    tpl = { id, name: file.name, bytes };
    await idbPut("templates", tpl);
    S.templates.push(tpl);
  }
  return tpl;
}

function refreshTemplateUi() {
  const sel = $("tplSelect");
  sel.innerHTML = "";
  for (const t of S.templates) sel.append(el("option", { value: t.id }, t.name));
  const cur = currentTemplate();
  if (cur) sel.value = cur.id;
  $("pdfLabel").textContent = cur ? `📄 ${cur.name} · ${S.templates.length} şablon` : "📄 PDF şablonu: henüz eklenmedi";
  $("pdfLabel").classList.toggle("ok", !!cur);
  updateSteps();
  $("btnRemoveTpl").disabled = !cur;
}

async function removeCurrentTemplate() {
  const t = currentTemplate();
  if (!t) return;
  const ok = await modal({
    title: "Şablonu sil",
    body: el("p", {}, `'${t.name}' şablonu, konumları ve seviye eşleştirmeleri silinecek. Devam edilsin mi?`),
    buttons: [{ label: "İptal", value: null }, { label: "Sil", value: true, primary: true }],
  });
  if (!ok) return;
  await idbDelete("templates", t.id);
  S.templates = S.templates.filter((x) => x.id !== t.id);
  delete S.settings.layouts[t.id];
  delete S.settings.styles?.[t.id];
  for (const lv of Object.keys(S.settings.levelMap)) {
    S.settings.levelMap[lv] = (S.settings.levelMap[lv] || []).filter((id) => id !== t.id);
    if (!S.settings.levelMap[lv].length) delete S.settings.levelMap[lv];
  }
  S.settings.currentTemplateId = S.templates[0]?.id || "";
  persist(); refreshTemplateUi(); renderMap(); renderPlan(); renderDesign();
}

async function onPdfPicked(files) {
  try {
    let last;
    for (const f of files) last = await addTemplateFile(f);
    if (last) {
      S.settings.currentTemplateId = last.id;
      persist(); refreshTemplateUi(); renderMap(); renderPlan();
      switchTab("design");
      setStatus(`Şablon eklendi: ${last.name}`);
    }
  } catch (e) { toast(e.message, true); }
}

/* ---------- Yazı alanları (önizleme) ---------- */
const design = { id: null, loader: null, doc: null, page: null, base: null, task: null, k: 1, seq: 0 };

function layoutFor(tplId, create = false) {
  if (!tplId) return {};
  if (create) return (S.settings.layouts[tplId] ??= {});
  return S.settings.layouts[tplId] || {};
}
const currentField = () => $("fieldSelect").value;

function sampleTexts() {
  const o = S.settings.output;
  const t = { student: "Örnek Öğrenci Adı", principal: "Örnek Müdür Adı", date: formatDateTr(o.dateIso), branch: "A", certNo: formatCertNo(o.start) };
  const r = S.students && S.selectedRow >= 0 ? S.students.rows[S.selectedRow] : S.students?.rows[0];
  if (r && S.cols?.name && S.cols?.surname && S.cols?.school) {
    const x = textsFor(r, parseInt(o.start, 10) || 0);
    for (const k of Object.keys(t)) if (x[k]) t[k] = x[k];
  }
  return t;
}

async function renderDesign() {
  const tpl = currentTemplate();
  $("stageEmpty").hidden = !!tpl; $("stageInner").hidden = !tpl;
  updateCoordInfo();
  if (!tpl) return;
  const seq = ++design.seq;
  if (design.id !== tpl.id) {
    design.task?.cancel();
    await design.loader?.destroy();
    design.loader = pdfjsLib.getDocument({ data: tpl.bytes.slice() });
    design.doc = await design.loader.promise;
    design.page = await design.doc.getPage(1);
    design.base = design.page.getViewport({ scale: 1 });
    design.id = tpl.id;
  }
  if (seq !== design.seq) return;
  const avail = Math.max(320, $("stage").clientWidth - 24);
  // Dikey (portre) şablonlar ekran yüksekliğini aşmasın
  const maxByHeight = window.innerHeight * 0.8 * (design.base.width / design.base.height);
  const cssW = Math.max(320, Math.min(avail, 1200, maxByHeight));
  design.k = cssW / design.base.width;
  const dpr = window.devicePixelRatio || 1;
  const vp = design.page.getViewport({ scale: design.k * dpr });
  const cv = $("pdfCanvas");
  design.task?.cancel();
  cv.width = Math.floor(vp.width); cv.height = Math.floor(vp.height);
  const cssH = design.base.height * design.k;
  for (const c of [cv, $("overlay")]) { c.style.width = cssW + "px"; c.style.height = cssH + "px"; }
  const task = design.page.render({ canvasContext: cv.getContext("2d"), viewport: vp });
  design.task = task;
  try { await task.promise; }
  catch (e) { if (e?.name === "RenderingCancelledException") return; throw e; }
  drawOverlay();
}

function drawOverlay() {
  const tpl = currentTemplate();
  const ov = $("overlay");
  if (!tpl || !design.base || design.id !== tpl.id) return;
  const dpr = window.devicePixelRatio || 1;
  const cssW = design.base.width * design.k, cssH = design.base.height * design.k;
  ov.width = Math.floor(cssW * dpr); ov.height = Math.floor(cssH * dpr);
  const ctx = ov.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  if (S.settings.view.grid) {
    for (let i = 1; i < 10; i++) {
      const x = (cssW * i) / 10, y = (cssH * i) / 10, center = i === 5;
      ctx.strokeStyle = center ? "#f0a000" : "rgba(115,128,150,.85)";
      ctx.lineWidth = center ? 2 : 1;
      ctx.setLineDash(center ? [] : [3, 5]);
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, cssH); ctx.moveTo(0, y); ctx.lineTo(cssW, y); ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  const layout = layoutFor(tpl.id);
  const samples = sampleTexts();
  const st = S.settings.style, vw = S.settings.view;
  const k = design.k;
  for (const F of FIELDS) {
    const field = F.key;
    const family = S.fonts.family(fontIdFor(field, tpl.id));
    const pos = layout[field];
    if (!pos) continue;
    const sx = pos.x * k, sy = pos.y * k;
    if (vw.showSample) {
      let size = sizeFor(tpl.id, field) * k;
      ctx.font = `${size}px "${family}", sans-serif`;
      let w = ctx.measureText(samples[field]).width;
      const maxW = st.maxWidth * k;
      if (maxW > 0 && w > maxW) { size *= maxW / w; ctx.font = `${size}px "${family}", sans-serif`; }
      ctx.fillStyle = colorFor(tpl.id, field);
      ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
      ctx.fillText(samples[field], sx, sy + (CAP_RATIO * size) / 2);
    }
    const color = F.marker, r = 7;
    ctx.lineWidth = 3; ctx.strokeStyle = "#fff"; ctx.beginPath(); ctx.arc(sx, sy, r, 0, 7); ctx.stroke();
    ctx.lineWidth = 2; ctx.strokeStyle = color; ctx.beginPath(); ctx.arc(sx, sy, r, 0, 7); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(sx - 13, sy); ctx.lineTo(sx + 13, sy); ctx.moveTo(sx, sy - 13); ctx.lineTo(sx, sy + 13); ctx.stroke();
    ctx.font = "bold 12px 'Segoe UI', sans-serif"; ctx.textAlign = "left"; ctx.fillStyle = color;
    ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,255,255,.9)";
    ctx.strokeText(F.title, sx + 12, sy - 12); ctx.fillText(F.title, sx + 12, sy - 12);
  }
}

function updateCoordInfo() {
  const tpl = currentTemplate();
  const field = currentField();
  const F = FIELD(field);
  const pos = tpl ? layoutFor(tpl.id)[field] : null;
  $("coordInfo").textContent = pos
    ? `${F.title}: X=${pos.x} · Y=${pos.y} punto`
    : `${F.title}: Konum belirlenmedi; PDF üzerinde tıklayın.`;
  $("fieldSize").value = tpl ? sizeFor(tpl.id, field) : S.settings.style[F.sizeKey];
  $("fieldColor").value = tpl ? colorFor(tpl.id, field) : S.settings.view[F.colorKey];
  updateFontPreview();
  $("posX").value = pos ? pos.x : "";
  $("posY").value = pos ? pos.y : "";
}

function setPosition(x, y, save = true) {
  const tpl = currentTemplate();
  if (!tpl || !design.base) return;
  x = Math.min(Math.max(x, 0), design.base.width);
  y = Math.min(Math.max(y, 0), design.base.height);
  layoutFor(tpl.id, true)[currentField()] = { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
  updateCoordInfo(); drawOverlay();
  if (save) { persist(); renderPlan(); }
}

function bindOverlay() {
  const ov = $("overlay");
  let dragging = false;
  const toPt = (e) => {
    const r = ov.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * design.base.width, ((e.clientY - r.top) / r.height) * design.base.height];
  };
  ov.addEventListener("pointerdown", (e) => {
    if (!design.base) return;
    dragging = true; ov.setPointerCapture(e.pointerId);
    setPosition(...toPt(e), false);
  });
  ov.addEventListener("pointermove", (e) => { if (dragging) setPosition(...toPt(e), false); });
  const end = () => { if (dragging) { dragging = false; persist(); renderPlan(); } };
  ov.addEventListener("pointerup", end);
  ov.addEventListener("pointercancel", end);
}

function bindDesignControls() {
  const st = S.settings.style, vw = S.settings.view;
  $("maxWidth").value = st.maxWidth;
  $("gridToggle").checked = !!vw.grid;
  $("sampleToggle").checked = !!vw.showSample;
  $("fmtStudent").value = S.settings.nameFormat.student;
  $("fmtPrincipal").value = S.settings.nameFormat.principal;

  $("fieldSize").addEventListener("input", () => {
    const v = parseFloat($("fieldSize").value);
    const tpl = currentTemplate();
    if (Number.isFinite(v) && v > 0 && tpl) { setStyle(tpl.id, currentField(), { size: v }); persist(); drawOverlay(); }
  });
  $("fieldColor").addEventListener("input", (e) => {
    const tpl = currentTemplate();
    if (tpl) { setStyle(tpl.id, currentField(), { color: e.target.value }); persist(); drawOverlay(); }
  });
  $("btnCopyStyle").addEventListener("click", copyStyleToAll);
  $("maxWidth").addEventListener("input", () => {
    const v = parseFloat($("maxWidth").value);
    if (Number.isFinite(v) && v >= 0) { st.maxWidth = v; persist(); drawOverlay(); }
  });
  $("fmtStudent").addEventListener("change", (e) => { S.settings.nameFormat.student = e.target.value; persist(); drawOverlay(); });
  $("fmtPrincipal").addEventListener("change", (e) => { S.settings.nameFormat.principal = e.target.value; persist(); drawOverlay(); });
  $("gridToggle").addEventListener("change", (e) => { vw.grid = e.target.checked; persist(); drawOverlay(); });
  $("sampleToggle").addEventListener("change", (e) => { vw.showSample = e.target.checked; persist(); drawOverlay(); });
  $("fieldSelect").addEventListener("change", updateCoordInfo);
  const manual = () => {
    const x = parseFloat($("posX").value), y = parseFloat($("posY").value);
    if (Number.isFinite(x) && Number.isFinite(y)) setPosition(x, y);
  };
  $("posX").addEventListener("change", manual);
  $("posY").addEventListener("change", manual);
  $("btnClearField").addEventListener("click", () => {
    const tpl = currentTemplate();
    if (!tpl) return;
    delete layoutFor(tpl.id, true)[currentField()];
    persist(); updateCoordInfo(); drawOverlay(); renderPlan();
  });
  $("tplSelect").addEventListener("change", (e) => {
    S.settings.currentTemplateId = e.target.value; persist();
    refreshTemplateUi(); renderDesign(); renderPlan();
  });
  $("btnRemoveTpl").addEventListener("click", removeCurrentTemplate);
  $("btnFont").addEventListener("click", openFontPicker);
}

/* ---------- Yazı tipi seçici ---------- */
// Şablona özel yazı ayarları: şablondaki alan ayarı -> ortak varsayılan
const tplStyle = (tplId, key) => S.settings.styles?.[tplId]?.[key] || {};
function setStyle(tplId, key, patch) {
  const all = (S.settings.styles ||= {});
  const perTpl = (all[tplId] ||= {});
  perTpl[key] = { ...perTpl[key], ...patch };
}
function sizeFor(tplId, key) {
  const v = tplStyle(tplId, key).size;
  return v > 0 ? v : S.settings.style[FIELD(key).sizeKey];
}
const colorFor = (tplId, key) => tplStyle(tplId, key).color || S.settings.view[FIELD(key).colorKey];
function fontIdFor(key, tplId = currentTemplate()?.id) {
  for (const id of [tplStyle(tplId, key).fontId, S.settings.style.fonts?.[key], S.settings.style.fontId]) {
    if (S.fonts.get(id)?.ready) return id;
  }
  return S.settings.style.fontId;
}

// Bu şablonun yazı ayarlarını (yazı tipi, punto, renk) diğer şablonlara kopyala
async function copyStyleToAll() {
  const cur = currentTemplate();
  if (!cur || S.templates.length < 2) return toast("Kopyalamak için en az iki şablon gerekir.", true);
  const ok = await modal({
    title: "Yazı ayarlarını diğer şablonlara kopyala",
    body: el("p", {}, `'${cur.name}' şablonunun yazı tipi, punto ve renk ayarları diğer ${S.templates.length - 1} şablona kopyalanacak. Alan konumları değişmez. Devam edilsin mi?`),
    buttons: [{ label: "İptal", value: null }, { label: "Kopyala", value: true, primary: true }],
  });
  if (!ok) return;
  const src = S.settings.styles?.[cur.id] || {};
  for (const t of S.templates) if (t.id !== cur.id) (S.settings.styles ||= {})[t.id] = JSON.parse(JSON.stringify(src));
  persist(); toast("Yazı ayarları diğer şablonlara kopyalandı.");
}
function updateFontPreview() {
  const id = fontIdFor(currentField());
  const item = S.fonts.get(id);
  $("fontPreview").style.fontFamily = `"${S.fonts.family(id)}", sans-serif`;
  $("btnFont").textContent = (item ? item.label : "Yazı Tipi Seç") + " ▾";
}

async function openFontPicker() {
  const F = FIELD(currentField());
  const tpl = currentTemplate();
  if (!tpl) return toast("Önce bir PDF şablonu ekleyin.", true);
  let selected = fontIdFor(F.key, tpl.id);
  const applyAll = el("input", { type: "checkbox" });
  const list = el("div", { class: "fontlist" });
  const sample = el("div", { class: "sample-box" }, "AaBb ÇçĞğİıÖöŞşÜü 123 — İstanbul'da güzel bir gün.");
  const refresh = () => {
    list.innerHTML = "";
    for (const f of S.fonts.items) {
      if (!f.ready) continue;
      const row = el("div", { class: f.id === selected ? "sel" : "", style: { fontFamily: `"${f.family}", sans-serif` } },
        el("span", {}, f.label), f.user ? el("small", {}, "kendi yazı tipim") : null);
      row.addEventListener("click", () => { selected = f.id; refresh(); });
      row.addEventListener("dblclick", () => { selected = f.id; dlgCloseOk(); });
      list.append(row);
    }
    sample.style.fontFamily = `"${S.fonts.family(selected)}", sans-serif`;
  };
  let dlgCloseOk = () => {};
  const upload = el("input", { type: "file", accept: ".ttf,.otf", hidden: true });
  const upBtn = el("button", { onclick: () => upload.click() }, "＋ Kendi yazı tipimi yükle (.ttf)");
  upload.addEventListener("change", async () => {
    try {
      for (const f of upload.files) { const it = await S.fonts.addUserFont(f); selected = it.id; }
      refresh();
    } catch (e) { toast(e.message, true); }
    upload.value = "";
  });
  refresh();
  const hasLocal = "queryLocalFonts" in window;
  const localBtn = el("button", {
    disabled: !hasLocal, title: hasLocal ? "" : "Bu özellik Chrome ve Edge tarayıcılarında çalışır",
    onclick: async () => { const added = await pickLocalFonts(); if (added) { selected = added; refresh(); } },
  }, "＋ Bilgisayarımdaki yazı tiplerinden ekle");
  const body = [
    el("p", { class: "muted" }, "Yazı tipleri kendi karakter biçimleriyle gösterilir. Tüm hazır yazı tipleri Türkçe karakterleri destekler."),
    list, sample,
    el("label", { class: "check" }, applyAll, " Bu yazı tipini bu şablonun tüm alanlarına uygula"),
    el("div", { class: "row" }, localBtn, upBtn, upload),
    hasLocal ? null : el("p", { class: "muted" }, "Bilgisayardaki yazı tiplerini listelemek için Chrome veya Edge kullanın; diğer tarayıcılarda .ttf dosyasını elle yükleyebilirsiniz."),
  ];
  const p = modal({ title: `Yazı tipi seçin – ${F.title}`, body, buttons: [{ label: "İptal", value: null }, { label: "Seç", value: true, primary: true }] });
  dlgCloseOk = () => list.closest("dialog")?.querySelector(".dlg-foot .primary")?.click();
  if (!(await p)) return;
  if (applyAll.checked) for (const f of FIELDS) setStyle(tpl.id, f.key, { fontId: selected });
  else setStyle(tpl.id, F.key, { fontId: selected });
  persist(); updateFontPreview(); drawOverlay();
}

// Chrome/Edge "yerel yazı tipi erişimi": kullanıcının kendi bilgisayarındaki yazı tiplerinden seçim
async function pickLocalFonts() {
  let all;
  try { all = await window.queryLocalFonts(); }
  catch (e) { toast("Yazı tiplerine erişim izni verilmedi: " + (e.message || e), true); return null; }
  all = all.filter((f) => f.fullName).sort((a, b) => a.fullName.localeCompare(b.fullName, "tr"));
  const search = el("input", { type: "search", placeholder: "Ara… (ör. Arial, Times, Calibri)", style: { width: "100%" } });
  const list = el("div", { class: "checklist" });
  const checked = new Set();
  const draw = () => {
    const q = foldTr(search.value);
    list.innerHTML = "";
    const shown = all.filter((f) => !q || foldTr(f.fullName).includes(q)).slice(0, 200);
    for (const f of shown) {
      const cb = el("input", { type: "checkbox" });
      cb.checked = checked.has(f);
      cb.addEventListener("change", () => (cb.checked ? checked.add(f) : checked.delete(f)));
      list.append(el("label", { style: { fontFamily: `"${f.family}"` } }, cb, f.fullName));
    }
    if (!shown.length) list.append(el("p", { class: "muted" }, "Eşleşen yazı tipi yok."));
  };
  search.addEventListener("input", draw); draw();
  const ok = await modal({
    title: "Bilgisayarınızdaki yazı tipleri",
    body: [el("p", { class: "muted" }, `${all.length} yazı tipi bulundu. Eklemek istediklerinizi işaretleyin (yalnızca .ttf/TrueType olanlar eklenebilir). Eklenen yazı tipleri yalnızca bu tarayıcıda saklanır.`), search, list],
    buttons: [{ label: "İptal", value: null }, { label: "Ekle", value: true, primary: true, validate: () => {
      if (!checked.size) { toast("En az bir yazı tipi işaretleyin.", true); return false; }
    } }],
  });
  if (!ok) return null;
  let last = null; const errs = [];
  for (const f of checked) {
    try {
      if (S.fonts.hasUserLabel(f.fullName)) { last = S.fonts.items.find((x) => x.label === f.fullName + " (yüklenen)").id; continue; }
      const bytes = new Uint8Array(await (await f.blob()).arrayBuffer());
      last = (await S.fonts.addFontBytes(bytes, f.fullName)).id;
    } catch (e) { errs.push(`${f.fullName}: ${e.message}`); }
  }
  if (errs.length) toast(errs.slice(0, 3).join("\n"), true);
  return last;
}

/* ---------- Seviye – şablon eşleştirme ---------- */
// Seviye grupları: ANASINIFI (3-5 yaş), İLKOKUL (1-4), ORTAOKUL (5-8), LİSE (9-12), DİĞER
const LEVEL_GROUPS = ["ANASINIFI", "İLKOKUL", "ORTAOKUL", "LİSE", "DİĞER"];
function levelInfo(label) {
  const m = /^num:(\d+)(?::(.*))?$/.exec(normalizeLevelKey(label));
  if (m) {
    const n = parseInt(m[1], 10), unit = m[2];
    if (unit && unit.includes("yas") && n <= 6) return { g: 0, n };
    if (!unit) {
      if (n >= 1 && n <= 4) return { g: 1, n };
      if (n >= 5 && n <= 8) return { g: 2, n };
      if (n >= 9 && n <= 12) return { g: 3, n };
    }
    return { g: 4, n };
  }
  return { g: 4, n: 999 };
}
function cmpLevel(a, b) {
  const x = levelInfo(a), y = levelInfo(b);
  return x.g - y.g || x.n - y.n || String(a).localeCompare(String(b), "tr", { numeric: true });
}
// Excel'deki seviyeler (aynı seviyenin yazım farkları tek kayıtta birleşir), gruplu sırada
function levelEntries() {
  const m = new Map();
  if (S.students && S.cols?.level) {
    for (const r of S.students.rows) {
      const lv = r[S.cols.level]; if (!lv) continue;
      const k = normalizeLevelKey(lv);
      const e = m.get(k) || { key: k, label: lv, n: 0 };
      e.n++; m.set(k, e);
    }
  }
  return [...m.values()].sort((a, b) => cmpLevel(a.label, b.label));
}
// Grup başlıklı onay kutusu listesi (başlık kutusu grubun tamamını seçer)
function groupedLevelList(entries, isOn, setOn, onChange) {
  const root = el("div", { class: "grouped" });
  const groups = [];
  LEVEL_GROUPS.forEach((title, g) => {
    const items = entries.filter((e) => levelInfo(e.label).g === g);
    if (!items.length) return;
    const total = items.reduce((n, e) => n + e.n, 0);
    const hcb = el("input", { type: "checkbox" });
    root.append(el("label", { class: "grp" }, hcb, `${title}  (${total})`));
    const cbs = items.map((e) => {
      const cb = el("input", { type: "checkbox" });
      cb.checked = isOn(e);
      cb.addEventListener("change", () => { setOn(e, cb.checked); sync(); onChange?.(); });
      root.append(el("label", { class: "sub" }, cb, `${e.label}  (${e.n})`));
      return [e, cb];
    });
    hcb.addEventListener("change", () => { for (const [e, cb] of cbs) { cb.checked = hcb.checked; setOn(e, hcb.checked); } sync(); onChange?.(); });
    groups.push({ hcb, cbs });
  });
  function sync() {
    for (const { hcb, cbs } of groups) {
      const on = cbs.filter(([, cb]) => cb.checked).length;
      hcb.checked = on === cbs.length; hcb.indeterminate = on > 0 && on < cbs.length;
    }
  }
  sync();
  return root;
}

function mapRows() {
  const rows = [];
  for (const [level, ids] of Object.entries(S.settings.levelMap).sort((a, b) => cmpLevel(a[0], b[0]))) {
    for (const id of ids || []) rows.push({ level, id });
  }
  return rows;
}
function renderMap() {
  const t = $("mapTable");
  t.innerHTML = "";
  t.append(el("thead", {}, el("tr", {}, el("th", {}, "Seviye"), el("th", {}, "PDF Şablonu"))));
  const tb = el("tbody");
  for (const r of mapRows()) {
    const tpl = tplById(r.id);
    const sel = S.selectedMap && S.selectedMap.level === r.level && S.selectedMap.id === r.id;
    const tr = el("tr", { class: sel ? "sel" : "" },
      el("td", {}, r.level), el("td", {}, tpl ? tpl.name : "⚠ Şablon bulunamadı (yeniden eşleştirin)"));
    tr.addEventListener("click", () => {
      S.selectedMap = r;
      tb.querySelectorAll("tr.sel").forEach((x) => x.classList.remove("sel"));
      tr.classList.add("sel");
    });
    tb.append(tr);
  }
  t.append(tb);
  $("noMap")?.remove();
  if (!tb.children.length) t.after(el("p", { class: "muted", id: "noMap" }, "Henüz eşleştirme yok."));
}

async function addMapping() {
  if (!S.students || !S.cols?.level) return toast("Seviyeleri listeden seçebilmek için önce Excel dosyasını yükleyin.", true);
  const entries = levelEntries();
  if (!entries.length) return toast("Excel'de seviye bilgisi bulunamadı.", true);
  const chosen = new Set();
  const list = el("div", { class: "checklist tall" },
    groupedLevelList(entries, (e) => chosen.has(e.key), (e, on) => { if (on) chosen.add(e.key); else chosen.delete(e.key); }));
  const select = el("select", { style: { width: "100%" } });
  const fill = (selId) => {
    select.innerHTML = "";
    for (const t of S.templates) select.append(el("option", { value: t.id }, t.name));
    if (selId) select.value = selId; else if (S.settings.currentTemplateId) select.value = S.settings.currentTemplateId;
  };
  fill();
  const file = el("input", { type: "file", accept: "application/pdf,.pdf", hidden: true });
  file.addEventListener("change", async () => {
    try { const t = await addTemplateFile(file.files[0]); fill(t.id); refreshTemplateUi(); }
    catch (e) { toast(e.message, true); }
    file.value = "";
  });
  const body = [
    el("p", {}, "Seçtiğiniz PDF şablonu hangi seviyelerde kullanılsın? Birden fazla seviye seçebilirsiniz."),
    list,
    el("p", {}, "PDF şablonu:"), select,
    el("div", { class: "row" }, el("button", { onclick: () => file.click() }, "＋ Yeni PDF şablonu yükle"), file),
  ];
  const ok = await modal({
    title: "PDF şablonunu seviyelere ata", body,
    buttons: [{ label: "İptal", value: null }, { label: "Ekle", value: true, primary: true, validate: () => {
      if (!chosen.size) { toast("En az bir seviye seçmelisiniz.", true); return false; }
      if (!select.value) { toast("Önce bir PDF şablonu seçin veya yükleyin.", true); return false; }
    } }],
  });
  if (!ok) return;
  let added = 0;
  for (const e of entries) {
    if (!chosen.has(e.key)) continue;
    // Aynı seviye daha önce başka yazımla kaydedildiyse o kaydı kullan
    const label = Object.keys(S.settings.levelMap).find((k) => normalizeLevelKey(k) === e.key) ?? e.label;
    const arr = (S.settings.levelMap[label] ||= []);
    if (!arr.includes(select.value)) { arr.push(select.value); added++; }
  }
  persist(); renderMap(); renderPlan();
  setStatus(`Şablon ${chosen.size} seviyeye atandı; ${added} yeni eşleştirme eklendi.`);
}

function deleteMapping() {
  const m = S.selectedMap;
  if (!m) return toast("Önce silmek istediğiniz seviye-şablon satırını seçin.", true);
  S.settings.levelMap[m.level] = (S.settings.levelMap[m.level] || []).filter((id) => id !== m.id);
  if (!S.settings.levelMap[m.level].length) delete S.settings.levelMap[m.level];
  S.selectedMap = null;
  persist(); renderMap(); renderPlan();
}
async function clearMappings() {
  if (!mapRows().length) return toast("Silinecek bir eşleştirme bulunmuyor.");
  const ok = await modal({
    title: "Tüm eşleştirmeleri sil",
    body: el("p", {}, "Bütün seviye-şablon eşleştirmeleri silinecek. Devam edilsin mi?"),
    buttons: [{ label: "İptal", value: null }, { label: "Sil", value: true, primary: true }],
  });
  if (!ok) return;
  S.settings.levelMap = {}; S.selectedMap = null;
  persist(); renderMap(); renderPlan();
}
function openMappedTemplate() {
  const m = S.selectedMap;
  if (!m) return toast("Önce açmak istediğiniz eşleştirme satırını seçin.", true);
  if (!tplById(m.id)) return toast("Şablon bulunamadı. Eşleştirmeyi yeniden yapın.", true);
  S.settings.currentTemplateId = m.id; persist();
  refreshTemplateUi(); switchTab("design");
  setStatus(`${m.level} seviyesi için seçilen şablon yazı alanlarında açıldı.`);
}

/* ---------- Üretim planı ---------- */
function templateIdsForLevel(level) {
  const key = normalizeLevelKey(level);
  const ids = [];
  let usable = false;
  for (const [ml, arr] of Object.entries(S.settings.levelMap)) {
    const a = (arr || []).filter(Boolean);
    if (a.length) usable = true;
    if (normalizeLevelKey(ml) === key) ids.push(...a);
  }
  const uniq = [...new Set(ids)];
  if (uniq.length) {
    for (const id of uniq) if (!tplById(id)) throw new Error(`'${level}' seviyesi için eşleştirilen şablon kitaplıkta yok. Eşleştirmeyi yeniden yapın.`);
    return uniq;
  }
  if (!usable) { const cur = currentTemplate(); return cur ? [cur.id] : []; }
  return [];
}

function computeGroups() {
  const groups = new Map();
  const skipped = new Set();
  const certSeq = new Map();   // satır -> sertifika sıra numarası (seçimden bağımsız)
  let emptyRows = 0, filteredOut = 0;
  const errors = [];
  if (!S.students || missingCols().length) return { groups, skipped, emptyRows, errors, certSeq, filteredOut };
  let seq = Math.max(0, parseInt(S.settings.output.start, 10) || 0);
  for (const row of S.students.rows) {
    const school = row[S.cols.school], level = row[S.cols.level];
    if (!school || !level || !fullName(row)) { emptyRows++; continue; }
    let ids;
    try { ids = templateIdsForLevel(level); } catch (e) { errors.push(e.message); continue; }
    if (!ids.length) { skipped.add(level); continue; }
    certSeq.set(row, seq++);
    if (S.exclude.schools.has(school) || S.exclude.levels.has(normalizeLevelKey(level))) { filteredOut++; continue; }
    for (const id of ids) {
      // '4. sınıf' ile '4.' aynı seviyedir: tek PDF'te birleşir
      const key = [school, normalizeLevelKey(level), id].join("\u0000");
      if (!groups.has(key)) groups.set(key, { school, level, id, rows: [] });
      groups.get(key).rows.push(row);
    }
  }
  return { groups, skipped, emptyRows, errors: [...new Set(errors)], certSeq, filteredOut };
}

const filterActive = () => S.exclude.schools.size > 0 || S.exclude.levels.size > 0;

function filterOptions() {
  const schools = new Map(), levels = new Map();
  if (S.students && !missingCols().length) {
    for (const r of S.students.rows) {
      const sc = r[S.cols.school], lv = r[S.cols.level];
      if (sc) schools.set(sc, (schools.get(sc) || 0) + 1);
      if (lv) { const k = normalizeLevelKey(lv); const e = levels.get(k) || { label: lv, n: 0 }; e.n++; levels.set(k, e); }
    }
  }
  return {
    schools: [...schools.entries()].sort((a, b) => a[0].localeCompare(b[0], "tr")),
    levels: levelEntries(),
  };
}

function renderFilter() {
  const sl = $("schoolList"), ll = $("levelList");
  sl.innerHTML = ""; ll.innerHTML = "";
  const { schools, levels } = filterOptions();
  if (!schools.length) {
    sl.append(el("p", { class: "muted" }, "Önce Excel yükleyin."));
    ll.append(el("p", { class: "muted" }, "Önce Excel yükleyin."));
    return;
  }
  const add = (box, set, key, label) => {
    const cb = el("input", { type: "checkbox" });
    cb.checked = !set.has(key);
    cb.addEventListener("change", () => { if (cb.checked) set.delete(key); else set.add(key); renderPlan(); });
    box.append(el("label", {}, cb, label));
  };
  for (const [name, n] of schools) add(sl, S.exclude.schools, name, `${name}  (${n})`);
  ll.append(groupedLevelList(levels,
    (e) => !S.exclude.levels.has(e.key),
    (e, on) => { if (on) S.exclude.levels.delete(e.key); else S.exclude.levels.add(e.key); },
    renderPlan));
}

function setAllFilter(kind, on) {
  const { schools, levels } = filterOptions();
  const set = kind === "schools" ? S.exclude.schools : S.exclude.levels;
  set.clear();
  if (!on) for (const k of (kind === "schools" ? schools.map((x) => x[0]) : levels.map((x) => x.key))) set.add(k);
  renderFilter(); renderPlan();
}

// Sekmelerdeki tamamlandı (✓) işaretleri
function updateSteps() {
  const ok = !!S.students && !missingCols().length;
  const done = {
    data: ok,
    principals: ok,
    design: S.templates.length > 0 && S.templates.some((t) => layoutFor(t.id).student),
    mapping: mapRows().length > 0,
    output: !!S.generated,
  };
  for (const [k, v] of Object.entries(done)) document.querySelector(`.tab[data-tab="${k}"]`)?.classList.toggle("done", v);
}

function renderPlan() {
  updateSteps();
  const box = $("plan");
  box.innerHTML = "";
  const add = (txt, cls = "") => box.append(el("p", { class: cls }, txt));
  if (!S.students) return add("Önce Excel listesini yükleyin.", "muted");
  const miss = missingCols();
  if (miss.length) return add("Excel'de gerekli sütunlar bulunamadı: " + miss.join(", "), "warn");
  if (!S.templates.length) return add("Önce en az bir PDF şablonu ekleyin.", "muted");
  const { groups, skipped, emptyRows, errors, filteredOut } = computeGroups();
  const certs = [...groups.values()].reduce((n, g) => n + g.rows.length, 0);
  add(`${S.students.rows.length} öğrenci kaydından ${certs} sertifika üretilecek (${groups.size} PDF dosyası).`);
  if (filteredOut) add(`Okul/seviye seçimi nedeniyle üretim dışında bırakılan kayıt: ${filteredOut}`, "muted");
  const noPos = new Set(), noBranch = new Set();
  for (const g of groups.values()) {
    const lay = layoutFor(g.id), nm = tplById(g.id)?.name || g.id;
    if (!lay.student) noPos.add(nm);
    if (lay.branch && !S.cols.branch) noBranch.add(nm);
  }
  if (noPos.size) add("Öğrenci Adı konumu belirlenmemiş şablonlar (bunlar atlanır): " + [...noPos].join(", "), "warn");
  if (noBranch.size) add("Şube konumu ayarlı ama Excel'de ŞUBE sütunu yok (şube yazdırılmaz): " + [...noBranch].join(", "), "warn");
  if (skipped.size) add("Şablon eşleştirilmediği için atlanacak seviyeler: " + [...skipped].join(", "), "warn");
  if (emptyRows) add(`${emptyRows} kayıtta ad, okul veya seviye boş olduğu için atlanacak.`, "warn");
  for (const e of errors) add(e, "warn");
}

/* ---------- Üretim ---------- */
async function getRunConfig() {
  if (!S.students) throw new Error("Önce Excel listesi yükleyin.");
  const miss = missingCols();
  if (miss.length) throw new Error("Excel'de gerekli sütunlar bulunamadı: " + miss.join(", "));
  if (!S.templates.length) throw new Error("Önce bir PDF şablonu ekleyin.");
}

// Bir şablonun yazı ayarları (alan başına yazı tipi, punto, renk)
async function styleFor(tplId) {
  const st = S.settings.style;
  const sizes = {}, colors = {}, fonts = {};
  for (const F of FIELDS) {
    const size = sizeFor(tplId, F.key);
    if (!(size > 0)) throw new Error(`${F.title} puntosu geçerli bir sayı olmalıdır.`);
    sizes[F.key] = size;
    colors[F.key] = colorFor(tplId, F.key);
    const id = fontIdFor(F.key, tplId);
    if (!S.fonts.get(id)?.ready) throw new Error("Lütfen PDF için bir yazı tipi seçin.");
    fonts[F.key] = { id, bytes: await S.fonts.getBytes(id) };
  }
  return { fonts, style: { sizes, maxWidth: st.maxWidth }, colors };
}

function setBusy(b) {
  S.busy = b;
  $("btnTest").disabled = b; $("btnAll").disabled = b;
}
function setProgress(done, total, label) {
  $("progress").max = Math.max(total, 1); $("progress").value = done;
  $("progressLabel").textContent = label ?? `${done} / ${total} sertifika`;
}

async function createTest() {
  if (S.busy) return;
  setBusy(true);
  try {
    const cfg = await getRunConfig();
    const row = S.selectedRow >= 0 ? S.students.rows[S.selectedRow] : S.students.rows[0];
    if (!row) throw new Error("Excel listesinde test edilecek öğrenci bulunamadı.");
    const level = row[S.cols.level];
    if (!level) throw new Error("Seçili öğrencinin seviye bilgisi boş.");
    const ids = templateIdsForLevel(level);
    if (!ids.length) {
      const mapped = Object.keys(S.settings.levelMap).join(", ") || "Hiç eşleştirme yok";
      throw new Error(`Öğrencinin Excel'deki seviyesi: '${level}'. Bu seviye için kullanılabilir bir PDF şablonu bulunamadı. Kayıtlı eşleştirme seviyeleri: ${mapped}. Seviye-Şablon Eşleştirme sekmesinde bu seviyeye PDF atayın.`);
    }
    let tplId = ids[0];
    if (ids.length > 1) {
      const sel = el("select", { style: { width: "100%" } }, ids.map((id) => el("option", { value: id }, tplById(id).name)));
      const ok = await modal({ title: "Test şablonunu seçin", body: [el("p", {}, `${level} seviyesi için test sertifikasında kullanılacak şablon:`), sel],
        buttons: [{ label: "İptal", value: null }, { label: "Devam", value: true, primary: true }] });
      if (!ok) return;
      tplId = sel.value;
    }
    const tpl = tplById(tplId);
    const layout = layoutFor(tpl.id);
    if (!layout.student) throw new Error(`'${tpl.name}' şablonunda Öğrenci Adı konumu ayarlanmamış. Şablonu Yazı Alanları sekmesinde açıp konumu belirleyin.`);
    setProgress(0, 1, "Test sertifikası hazırlanıyor…");
    const bytes = await buildPdf({
      templateBytes: tpl.bytes, ...(await styleFor(tpl.id)), layout,
      items: [textsFor(row, computeGroups().certSeq.get(row))],
    });
    const blob = new Blob([bytes], { type: "application/pdf" });
    const fname = `TEST - ${cleanFilename(fullName(row))} - ${cleanFilename(tplStem(tpl))}.pdf`;
    if (S.testUrl) URL.revokeObjectURL(S.testUrl);
    S.testUrl = URL.createObjectURL(blob);
    const info = $("outputInfo");
    info.innerHTML = "";
    info.append(`Test sertifikası oluşturuldu: ${fname}  `, el("a", { href: S.testUrl, download: fname }, "İndir"));
    const frame = $("testFrame"); frame.src = S.testUrl; frame.hidden = false;
    setProgress(1, 1, "Test sertifikası hazır");
    setStatus("Test sertifikası oluşturuldu.");
  } catch (e) {
    $("progressLabel").textContent = "Test oluşturulamadı";
    toast(e.message, true);
  } finally { setBusy(false); }
}

async function generateAll() {
  if (S.busy) return;
  setBusy(true);
  $("testFrame").hidden = true;
  try {
    const cfg = await getRunConfig();
    const { groups, skipped, emptyRows, errors: planErrors, certSeq, filteredOut } = computeGroups();
    if (!groups.size) {
      throw new Error(filteredOut
        ? "Seçili okul ve seviyeler için üretilecek sertifika yok. Üretim listesindeki seçimleri kontrol edin."
        : "Sertifika üretilecek eşleştirilmiş seviye bulunamadı. Atlanan seviyeler: " + ([...skipped].join(", ") || "uygun kayıt bulunamadı"));
    }
    const total = [...groups.values()].reduce((n, g) => n + g.rows.length, 0);
    let done = 0, made = 0;
    const errors = [...planErrors];
    const zip = new JSZip();
    const used = new Set();
    setProgress(0, total);
    for (const g of groups.values()) {
      const tpl = tplById(g.id);
      const layout = layoutFor(g.id);
      const label = `${g.school} / ${g.level} / ${tplStem(tpl)}`;
      if (!layout.student) {
        errors.push(`${label}: Şablonda Öğrenci Adı konumu ayarlanmamış.`);
        done += g.rows.length; setProgress(done, total); continue;
      }
      try {
        const base = done;
        const bytes = await buildPdf({
          templateBytes: tpl.bytes, ...(await styleFor(tpl.id)), layout,
          items: g.rows.map((r) => textsFor(r, certSeq.get(r))),
          onItem: async (i) => { if (i % 10 === 0) { setProgress(base + i, total); await nextFrame(); } },
        });
        let path = `${cleanFilename(g.school) || "Okul"}/${cleanFilename(tplStem(tpl))} (${cleanFilename(levelFilename(g.level))}).pdf`;
        for (let n = 2; used.has(path.toLowerCase()); n++) path = path.replace(/( \(\d+\))?\.pdf$/, ` (${n}).pdf`);
        used.add(path.toLowerCase());
        zip.file(path, bytes);
        made += g.rows.length;
      } catch (e) { errors.push(`${label}: ${e.message}`); }
      done += g.rows.length; setProgress(done, total); await nextFrame();
    }
    if (!made) throw new Error("Hiç sertifika üretilemedi.\n" + errors.slice(0, 10).join("\n"));
    $("progressLabel").textContent = "ZIP dosyası hazırlanıyor…";
    const blob = await zip.generateAsync({ type: "blob", compression: "STORE" });
    const day = new Date().toISOString().slice(0, 10);
    const fname = `Sertifikalar_${day}${filterActive() ? "_secim" : ""}.zip`;
    if (S.zipUrl) URL.revokeObjectURL(S.zipUrl);
    S.zipUrl = URL.createObjectURL(blob);
    downloadBlob(blob, fname);
    let summary = `${made} sertifika oluşturuldu. ${groups.size} okul-seviye-şablon PDF grubu.`;
    if (skipped.size) summary += `\nAtlanan seviyeler (şablon eşleştirilmedi): ${[...skipped].join(", ")}`;
    if (filteredOut) summary += `\nSeçim dışında bırakılan kayıt: ${filteredOut}`;
    if (emptyRows) summary += `\nAd, okul veya seviyesi boş olduğu için atlanan kayıt: ${emptyRows}`;
    if (errors.length) summary += "\n\nUyarılar / hatalar:\n" + errors.slice(0, 10).join("\n");
    const info = $("outputInfo");
    info.innerHTML = "";
    info.append(summary + "\n", el("a", { href: S.zipUrl, download: fname }, `${fname} dosyasını tekrar indir`));
    $("progressLabel").textContent = `Tamamlandı: ${done} / ${total}`;
    S.generated = true; updateSteps();
    setStatus(`${made} sertifika oluşturuldu.`);
  } catch (e) {
    $("progressLabel").textContent = "İşlem tamamlanamadı";
    toast(e.message, true);
  } finally { setBusy(false); }
}

/* ---------- Yedekleme ---------- */
async function exportBackup() {
  try {
    const fontsOut = [];
    for (const f of S.fonts.items) if (f.user) fontsOut.push({ id: f.id, label: f.label.replace(/ \(yüklenen\)$/, ""), b64: bytesToBase64(await S.fonts.getBytes(f.id)) });
    const data = {
      app: "sertifika-web", version: 1, settings: S.settings,
      templates: S.templates.map((t) => ({ id: t.id, name: t.name, b64: bytesToBase64(t.bytes) })),
      fonts: fontsOut,
    };
    downloadBlob(new Blob([JSON.stringify(data)], { type: "application/json" }), `sertifika-yedek_${new Date().toISOString().slice(0, 10)}.json`);
  } catch (e) { toast("Yedek alınamadı: " + e.message, true); }
}
async function importBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== "sertifika-web") throw new Error("Bu dosya bir sertifika yedeği değil.");
    const ok = await modal({ title: "Yedekten yükle", body: el("p", {}, "Mevcut ayarlar, eşleştirmeler ve şablonlar yedekteki verilerle değiştirilecek. Devam edilsin mi?"),
      buttons: [{ label: "İptal", value: null }, { label: "Yükle", value: true, primary: true }] });
    if (!ok) return;
    for (const t of await idbAll("templates")) await idbDelete("templates", t.id);
    for (const f of await idbAll("fonts")) await idbDelete("fonts", f.id);
    for (const t of data.templates || []) await idbPut("templates", { id: t.id, name: t.name, bytes: base64ToBytes(t.b64) });
    for (const f of data.fonts || []) await idbPut("fonts", { id: f.id, label: f.label, bytes: base64ToBytes(f.b64) });
    saveSettings({ ...loadSettings(), ...data.settings });
    location.reload();
  } catch (e) { toast("Yedek yüklenemedi: " + e.message, true); }
}

/* ---------- Ek alan değerleri (tarih, sertifika no) ---------- */
function bindExtras() {
  const o = S.settings.output;
  $("dateInput").value = o.dateIso || "";
  $("noPrefix").value = o.prefix || "";
  $("noStart").value = o.start;
  $("noDigits").value = o.digits;
  const example = () => { $("noExample").textContent = formatCertNo(parseInt(o.start, 10) || 0); };
  const changed = () => { persist(); example(); renderPlan(); drawOverlay(); };
  $("dateInput").addEventListener("input", (e) => { o.dateIso = e.target.value; changed(); });
  $("noPrefix").addEventListener("input", (e) => { o.prefix = e.target.value.trim(); changed(); });
  $("noStart").addEventListener("input", (e) => { const v = parseInt(e.target.value, 10); if (Number.isFinite(v) && v >= 0) { o.start = v; changed(); } });
  $("noDigits").addEventListener("input", (e) => { const v = parseInt(e.target.value, 10); if (Number.isFinite(v) && v >= 1 && v <= 10) { o.digits = v; changed(); } });
  example();
}

async function showEngineInfo() {
  let local = false;
  try { local = (await fetch("vendor/fontkit.umd.min.js", { method: "HEAD", cache: "no-store" })).ok; } catch { /* çevrimdışı */ }
  $("engineInfo").textContent = local
    ? "Yazı tipi motoru: siteye gömülü (internet gerekmez)."
    : "Yazı tipi motoru: ilk kullanımda internetten yüklenecek (vendor/fontkit.umd.min.js dosyası eklenmemiş).";
}

/* ---------- Sürükle-bırak ---------- */
function bindDragDrop() {
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  window.addEventListener("dragenter", (e) => { if (hasFiles(e)) { depth++; $("dropOverlay").hidden = false; } });
  window.addEventListener("dragleave", (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; $("dropOverlay").hidden = true; } });
  window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener("drop", async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth = 0; $("dropOverlay").hidden = true;
    const files = [...e.dataTransfer.files];
    const pdfs = files.filter((f) => /\.pdf$/i.test(f.name));
    const sheet = files.find((f) => /\.(xlsx|csv|tsv|txt)$/i.test(f.name));
    if (sheet) await loadExcelFile(sheet);
    if (pdfs.length) await onPdfPicked(pdfs);
    if (!sheet && !pdfs.length) toast("Bu dosya türü desteklenmiyor. Excel (.xlsx), CSV veya PDF bırakın.", true);
  });
}

/* ---------- Sekmeler ve başlangıç ---------- */
function switchTab(name) {
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === "tab-" + name));
  if (name === "design") renderDesign();
  if (name === "output") { renderFilter(); renderPlan(); }
}

function bindUi() {
  document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));
  $("btnExcel").addEventListener("click", () => $("fileExcel").click());
  $("fileExcel").addEventListener("change", async (e) => { if (e.target.files[0]) await loadExcelFile(e.target.files[0]); e.target.value = ""; });
  $("btnPdf").addEventListener("click", () => $("filePdf").click());
  $("filePdf").addEventListener("change", async (e) => { if (e.target.files.length) await onPdfPicked([...e.target.files]); e.target.value = ""; });
  $("filePdf").multiple = true;
  $("btnExcel2").addEventListener("click", () => $("fileExcel").click());
  $("btnPdf2").addEventListener("click", () => $("filePdf").click());
  document.querySelectorAll("[data-goto]").forEach((b) => b.addEventListener("click", () => {
    switchTab(b.dataset.goto);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }));
  bindDragDrop();
  $("btnImportPrincipals").addEventListener("click", () => $("filePrincipals").click());
  $("filePrincipals").addEventListener("change", (e) => { if (e.target.files[0]) importPrincipals(e.target.files[0]); e.target.value = ""; });
  $("btnEditPrincipal").addEventListener("click", editPrincipal);
  $("btnResetPrincipal").addEventListener("click", resetPrincipal);
  $("btnAddMap").addEventListener("click", addMapping);
  $("btnDelMap").addEventListener("click", deleteMapping);
  $("btnOpenMap").addEventListener("click", openMappedTemplate);
  $("btnClearMap").addEventListener("click", clearMappings);
  $("schoolsAll").addEventListener("click", () => setAllFilter("schools", true));
  $("schoolsNone").addEventListener("click", () => setAllFilter("schools", false));
  $("levelsAll").addEventListener("click", () => setAllFilter("levels", true));
  $("levelsNone").addEventListener("click", () => setAllFilter("levels", false));
  $("btnTest").addEventListener("click", createTest);
  $("btnAll").addEventListener("click", generateAll);
  $("btnExport").addEventListener("click", exportBackup);
  $("btnImport").addEventListener("click", () => $("fileBackup").click());
  $("fileBackup").addEventListener("change", (e) => { if (e.target.files[0]) importBackup(e.target.files[0]); e.target.value = ""; });
  let rt;
  window.addEventListener("resize", () => {
    clearTimeout(rt);
    rt = setTimeout(() => { if ($("tab-design").classList.contains("active")) renderDesign(); }, 150);
  });
  bindOverlay(); bindDesignControls(); bindExtras();
}

async function init() {
  bindUi();
  await S.fonts.init();
  if (!S.fonts.items.some((f) => f.ready)) {
    toast("Yazı tipleri yüklenemedi. Uygulamayı dosyadan değil, bir web adresinden (ör. GitHub Pages) açın.", true);
  }
  if (!S.fonts.get(S.settings.style.fontId)?.ready) {
    S.settings.style.fontId = S.fonts.get("carlito")?.ready ? "carlito" : (S.fonts.items.find((f) => f.ready)?.id || "");
  }
  try { S.templates = await idbAll("templates"); }
  catch { toast("Tarayıcı depolaması kullanılamıyor; şablonlar kalıcı olarak saklanamayacak.", true); }
  if (!tplById(S.settings.currentTemplateId)) S.settings.currentTemplateId = S.templates[0]?.id || "";
  updateFontPreview(); refreshTemplateUi(); renderData(); renderPrincipals(); renderMap(); renderFilter(); renderPlan(); updateCoordInfo(); updateSteps();
  showEngineInfo();
  window.__app = S; // hata ayıklama için
}
init();
