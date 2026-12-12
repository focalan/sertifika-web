// Excel (.xlsx) ve CSV okuyucu – harici kütüphane gerektirmez (JSZip kullanır)
const NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function parseXml(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("Excel dosyasının içeriği okunamadı.");
  return doc;
}
const byLocal = (root, name) => Array.from(root.getElementsByTagNameNS("*", name));

function textOfSi(si) {
  // Fonetik (rPh) metinleri hariç, doğrudan <t> ve <r><t> içeriği
  let out = "";
  for (const child of Array.from(si.children)) {
    if (child.localName === "t") out += child.textContent;
    else if (child.localName === "r") for (const t of Array.from(child.children)) if (t.localName === "t") out += t.textContent;
  }
  return out;
}

function colIndex(ref) {
  const m = /^([A-Za-z]+)/.exec(ref || "");
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

async function parseXlsx(buffer) {
  let zip;
  try { zip = await JSZip.loadAsync(buffer); }
  catch { throw new Error("Dosya geçerli bir .xlsx değil. Eski .xls ise Excel'de 'Farklı Kaydet → Excel Çalışma Kitabı (.xlsx)' yapın."); }
  const wbFile = zip.file("xl/workbook.xml");
  if (!wbFile) throw new Error("Dosya geçerli bir .xlsx değil.");
  const wb = parseXml(await wbFile.async("string"));
  const sheet = byLocal(wb, "sheet")[0];
  if (!sheet) throw new Error("Çalışma kitabında sayfa bulunamadı.");
  const rid = sheet.getAttributeNS(NS_REL, "id") || sheet.getAttribute("r:id");
  let target = "worksheets/sheet1.xml";
  const relsFile = zip.file("xl/_rels/workbook.xml.rels");
  if (relsFile && rid) {
    const rels = parseXml(await relsFile.async("string"));
    const rel = byLocal(rels, "Relationship").find((r) => r.getAttribute("Id") === rid);
    if (rel) target = rel.getAttribute("Target");
  }
  const sheetPath = target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.\//, "");
  const sheetFile = zip.file(sheetPath);
  if (!sheetFile) throw new Error("Çalışma sayfası okunamadı.");

  let shared = [];
  const ssFile = zip.file("xl/sharedStrings.xml");
  if (ssFile) shared = byLocal(parseXml(await ssFile.async("string")), "si").map(textOfSi);

  const sdoc = parseXml(await sheetFile.async("string"));
  const rows = [];
  for (const row of byLocal(sdoc, "row")) {
    const cells = [];
    let seq = 0;
    for (const c of Array.from(row.children)) {
      if (c.localName !== "c") continue;
      let idx = colIndex(c.getAttribute("r"));
      if (idx < 0) idx = seq;
      seq = idx + 1;
      const t = c.getAttribute("t");
      let v = "";
      if (t === "inlineStr") {
        const is = Array.from(c.children).find((x) => x.localName === "is");
        v = is ? textOfSi(is) : "";
      } else {
        const ve = Array.from(c.children).find((x) => x.localName === "v");
        const raw = ve ? ve.textContent : "";
        if (t === "s") v = shared[parseInt(raw, 10)] ?? "";
        else if (t === "b") v = raw === "1" ? "TRUE" : "FALSE";
        else v = raw;
      }
      cells[idx] = v;
    }
    rows.push(Array.from(cells, (x) => x ?? ""));
  }
  return rows;
}

function parseCsv(text) {
  text = text.replace(/^\uFEFF/, "");
  const first = text.split(/\r?\n/, 1)[0] || "";
  const delim = [";", "\t", ","].map((d) => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cur); cur = ""; rows.push(row); row = [];
    } else cur += ch;
  }
  if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

function toTable(matrix) {
  const nonEmpty = (r) => r.some((c) => String(c ?? "").trim() !== "");
  const filtered = matrix.filter(nonEmpty);
  if (!filtered.length) throw new Error("Dosyada veri bulunamadı.");
  const width = Math.max(...filtered.map((r) => r.length));
  const seen = new Map();
  const headers = Array.from({ length: width }, (_, i) => {
    let h = String(filtered[0][i] ?? "").trim() || `Sütun ${i + 1}`;
    const n = (seen.get(h) || 0) + 1; seen.set(h, n);
    return n > 1 ? `${h} (${n})` : h;
  });
  const rows = filtered.slice(1).map((r) => {
    const o = {};
    headers.forEach((h, i) => { o[h] = String(r[i] ?? "").trim(); });
    return o;
  });
  return { headers, rows };
}

export async function readTableFile(file) {
  const name = file.name.toLowerCase();
  const buffer = await file.arrayBuffer();
  if (/\.(csv|tsv|txt)$/.test(name)) {
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(buffer); }
    catch { text = new TextDecoder("windows-1254").decode(buffer); }
    return toTable(parseCsv(text));
  }
  const head = new Uint8Array(buffer, 0, 4);
  if (head[0] === 0xd0 && head[1] === 0xcf) {
    throw new Error("Eski .xls biçimi desteklenmiyor. Excel'de 'Farklı Kaydet → Excel Çalışma Kitabı (.xlsx)' ile kaydedip yükleyin.");
  }
  return toTable(await parseXlsx(buffer));
}
