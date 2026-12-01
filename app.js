// UI orchestration: upload -> IndexedDB snapshots -> filters -> reports.

const state = {
  snapshots: [],   // {date, updatedAt, bands, rows, meta:{file, fileRows, parts}}
  measure: "value", // "value" (lakh) | "qty" (units)
};

const $ = (id) => document.getElementById(id);

function today() { return new Date().toISOString().slice(0, 10); }

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function fmtDate(iso) {
  return new Date(iso + "T00:00:00").toLocaleDateString("en-GB", {
    day: "numeric", month: "short", year: "numeric",
  });
}

function fmtShortTime(d) {
  return d.toLocaleDateString(undefined, { day: "2-digit", month: "short" }) +
    " " + d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
}

// ---------- file ingest ----------

// "ageing 30-11.xlsx" -> "YYYY-11-30"; returns "" if no dd-mm in the name.
function dateFromFilename(name) {
  const m = /(\d{1,2})[-_.](\d{1,2})/.exec(name);
  if (!m) return "";
  const y = new Date().getFullYear();
  return `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}

async function parseWorkbookFile(file) {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: "array" });
  const sheets = wb.SheetNames.map((n) => ({
    name: n,
    rows: XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: "" }),
  }));
  return parseSheets(sheets); // from transform.js
}

async function ingestFile(file, date) {
  const { bands, rows, meta } = await parseWorkbookFile(file);
  const snap = {
    date, updatedAt: new Date().toISOString(),
    bands, rows,
    meta: { ...meta, file: file.name },
  };
  const i = state.snapshots.findIndex((s) => s.date === date);
  if (i >= 0) state.snapshots[i] = snap; else state.snapshots.push(snap);
  state.snapshots.sort((a, b) => (a.date < b.date ? -1 : 1));
  return snap;
}

// ---------- storage: server API first, IndexedDB fallback ----------

function uploadToken() {
  return $("uploadKey")?.value || "";
}

async function saveSnap(snap) {
  try { await saveSnapshotApi(snap, uploadToken()); return "server"; }
  catch (e) {
    if (e.status === 401 || e.status === 403) return "denied";
    await DB.put(snap); return "local";
  }
}

async function loadSnaps() {
  try { return await loadSnapshotsApi(); }
  catch { return await DB.all(); }
}

async function deleteSnap(date) {
  try { await deleteSnapshotApi(date, uploadToken()); return "server"; }
  catch (e) {
    if (e.status === 401 || e.status === 403) return "denied";
    await DB.del(date); return "local";
  }
}

// ---------- filters ----------

function branchShort(o) {
  if (CONFIG.BRANCH_NAMES?.[o]) return CONFIG.BRANCH_NAMES[o];
  return o.replace(/-(SPR|AW)$/i, "");
}

const FILTERS = [
  { id: "fDate", get: (r) => r._date },
  { id: "fBranch", get: (r) => branchShort(r.o) },
  { id: "fCat", get: (r) => r.c },
];

function allRows() {
  return state.snapshots.flatMap((s) =>
    s.rows.map((r) => ({ ...r, _date: s.date, _bands: s.bands })));
}

function selectedValues(id) {
  return new Set([...$(id).querySelectorAll("input:checked")].map((cb) => cb.value));
}

function updateDd(id) {
  const sel = selectedValues(id);
  const btn = $(id).querySelector(".dd-btn");
  if (!sel.size) btn.textContent = "All";
  else if (sel.size === 1) {
    const v = [...sel][0];
    btn.textContent = v.length > 22 ? v.slice(0, 22) + "…" : v;
  } else btn.textContent = `${sel.size} selected`;
  btn.classList.toggle("active", sel.size > 0);
}

function populateFilters() {
  const rows = allRows();
  for (const f of FILTERS) {
    const dd = $(f.id);
    const menu = dd.querySelector(".dd-menu");
    const prev = selectedValues(f.id);
    const vals = [...new Set(rows.map(f.get))].sort((a, b) =>
      String(a).localeCompare(String(b)));
    const checked = (f.id === "fDate" && !prev.size && vals.length)
      ? new Set([vals[vals.length - 1]])
      : prev;
    menu.innerHTML =
      `<div class="dd-actions"><button type="button" data-act="all">All</button>` +
      `<button type="button" data-act="none">None</button></div>` +
      vals.map((v) =>
        `<label class="dd-item"><input type="checkbox" value="${esc(v)}" ${checked.has(v) ? "checked" : ""}> ${esc(v)}</label>`
      ).join("");
    menu.querySelectorAll(".dd-actions button").forEach((b) => {
      b.onclick = () => {
        menu.querySelectorAll("input").forEach((cb) => { cb.checked = b.dataset.act === "all"; });
        updateDd(f.id); render();
      };
    });
    updateDd(f.id);
  }
}

function filteredRows() {
  const rows = allRows();
  const active = FILTERS.map((f) => ({ get: f.get, sel: selectedValues(f.id) }))
    .filter((f) => f.sel.size > 0);
  const q = norm($("fSearch").value).toLowerCase();
  return rows.filter((r) => {
    if (!active.every((f) => f.sel.has(f.get(r)))) return false;
    if (q && !(r.p.toLowerCase().includes(q) || r.d.toLowerCase().includes(q) ||
               r.m.toLowerCase().includes(q))) return false;
    return true;
  });
}

// ---------- report rendering ----------

function fmtCell(v) {
  if (!v) return "";
  return state.measure === "qty" ? String(Math.round(v)) : (v / CONFIG.VALUE_DIVISOR).toFixed(2);
}

function fmtTot(v) {
  return state.measure === "qty" ? String(Math.round(v)) : (v / CONFIG.VALUE_DIVISOR).toFixed(2);
}

// Group branches by CONFIG.REGIONS; unmapped outlets keep report order.
function regionGroups(branches) {
  const byOutlet = new Map();
  (CONFIG.REGIONS || []).forEach((g, gi) =>
    g.outlets.forEach((o) => byOutlet.set(o, { gi, name: g.name })));
  const outletOf = new Map(); // display name -> outlet, for region lookup
  // branches carry display names; keep the raw outlet too (set by caller)
  const groups = new Map();
  branches.forEach((b) => {
    const g = byOutlet.get(b.outlet) || { gi: 999, name: "" };
    if (!groups.has(g.name)) groups.set(g.name, { gi: g.gi, name: g.name, list: [] });
    groups.get(g.name).list.push(b);
  });
  return [...groups.values()].sort((a, b) => a.gi - b.gi);
}

function renderReportTable(report, bands) {
  // Keep the raw outlet for region lookup; show the display name.
  report.branches.forEach((b) => { b.outlet = b.name; b.name = branchShort(b.name); });
  const u90 = bands.map((b, i) => isUnder90(b) ? i : -1).filter((i) => i >= 0);
  const o90 = bands.map((b, i) => isUnder90(b) ? -1 : i).filter((i) => i >= 0);
  const nCols = 2 + bands.length + 3;

  const head = `<tr><th>S.No</th><th>Branch</th>` +
    u90.map((i) => `<th>${esc(bands[i].label)}</th>`).join("") +
    `<th class="sub">SUB TOTAL</th>` +
    o90.map((i) => `<th>${esc(bands[i].label)}</th>`).join("") +
    `<th class="sub">90&amp;ABOVE TOTAL</th><th class="grand">GRAND TOTAL</th></tr>`;

  // Per-table heat scale on band cells
  let heatMax = 0;
  for (const b of report.branches) for (const v of b.cells) heatMax = Math.max(heatMax, v);
  const cell = (v) => {
    if (!v) return `<td class="num"></td>`;
    const t = v / (heatMax || 1);
    const a = 0.15 + 0.6 * t;
    return `<td class="num" style="background:rgba(22,163,74,${a.toFixed(2)});${t > 0.55 ? "color:#fff" : ""}">${fmtCell(v)}</td>`;
  };
  const rowHtml = (sno, b) =>
    `<tr><td class="num">${sno}</td><td class="rowhead">${esc(b.name)}</td>` +
    u90.map((i) => cell(b.cells[i])).join("") +
    `<td class="num total">${fmtTot(b.sub)}</td>` +
    o90.map((i) => cell(b.cells[i])).join("") +
    `<td class="num over30">${fmtTot(b.over)}</td>` +
    `<td class="num grand">${fmtTot(b.grand)}</td></tr>`;
  const totalRow = (label, t, cls) =>
    `<tr class="${cls}"><td colspan="2">${esc(label)}</td>` +
    u90.map((i) => `<td class="num">${fmtTot(t.cells[i])}</td>`).join("") +
    `<td class="num">${fmtTot(t.sub)}</td>` +
    o90.map((i) => `<td class="num">${fmtTot(t.cells[i])}</td>`).join("") +
    `<td class="num">${fmtTot(t.over)}</td><td class="num">${fmtTot(t.grand)}</td></tr>`;

  let body = "";
  const groups = regionGroups(report.branches);
  for (const g of groups) {
    if (g.name) body += `<tr class="region-row"><td colspan="${nCols}">${esc(g.name)}</td></tr>`;
    g.list.forEach((b, i) => { body += rowHtml(i + 1, b); });
    if (groups.length > 1) {
      const t = { cells: new Array(bands.length).fill(0), sub: 0, over: 0, grand: 0 };
      for (const b of g.list) {
        b.cells.forEach((v, i) => (t.cells[i] += v));
        t.sub += b.sub; t.over += b.over; t.grand += b.grand;
      }
      body += totalRow("Grand Total", t, "region-total");
    }
  }
  body += totalRow("OVER ALL", report.totals, "total");

  return `<table class="pivot"><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

function render() {
  const rows = filteredRows();
  const area = $("tablesArea");
  area.innerHTML = "";
  const loaded = allRows();

  if (!loaded.length) {
    area.innerHTML = `<div class="card empty-state">
      <h3>No data loaded</h3>
      <p class="muted">Upload the ageing workbook above to see the reports.</p></div>`;
    $("rowStats").textContent = "";
    return;
  }

  const dates = [...new Set(rows.map((r) => r._date))].sort();
  const sub = dates.length === 1
    ? `As on ${fmtDate(dates[0])}`
    : `${fmtDate(dates[0])} – ${fmtDate(dates[dates.length - 1])} (${dates.length} snapshots)`;
  const partCount = rows.length;
  const bands = rows[0]?._bands || state.snapshots.at(-1)?.bands || [];

  const sections = [{ name: "OVERALL STOCK", cats: null }]
    .concat((CONFIG.CATEGORY_GROUPS || []).map((g) => ({ name: g.name, cats: new Set(g.cats) })));

  for (const sec of sections) {
    const secRows = sec.cats ? rows.filter((r) => sec.cats.has(r.c)) : rows;
    const card = document.createElement("div");
    card.className = "card";
    const title = `STOCK AGEING REPORT-${sec.name}`;
    if (!secRows.length) {
      card.innerHTML = `<div class="card-head"><h3>${esc(title)}</h3></div><p class="muted">No data</p>`;
    } else {
      const report = buildReport(secRows, bands, state.measure);
      card.innerHTML =
        `<div class="card-head"><h3>${esc(title)}</h3>` +
        `<button class="btn small copyBtn">Copy image</button></div>` +
        `<div class="table-wrap"><div class="scale-inner"><div class="img-title">${esc(title)}</div>` +
        `<div class="img-sub">${esc(sub)} · ${partCount.toLocaleString()} parts` +
        (state.measure === "value" ? " · values in ₹ lakh" : " · units") + `</div>` +
        renderReportTable(report, bands) + `</div></div>`;
      card.querySelector(".copyBtn").addEventListener("click", () => copyTableImage(card, title));
    }
    area.appendChild(card);
  }

  renderModelWise(rows, bands, area, sub);

  renderAnalysis(rows, bands, area);

  const branches = new Set(rows.map((r) => r.o)).size;
  $("rowStats").textContent =
    `Showing ${partCount.toLocaleString()} parts across ${branches} branches` +
    (state.measure === "value" ? " (₹ lakh)" : " (units)");
  fitTables();
}

// ---------- model-wise report + xlsx download ----------

const MODEL_ROWS_SHOWN = 30;

// Flat group x band table (no region grouping) — used for model-wise.
function renderFlatTable(report, bands, { limit = Infinity, rowLabel = "Model" } = {}) {
  const u90 = bands.map((b, i) => isUnder90(b) ? i : -1).filter((i) => i >= 0);
  const o90 = bands.map((b, i) => isUnder90(b) ? -1 : i).filter((i) => i >= 0);
  const head = `<tr><th>S.No</th><th>${esc(rowLabel)}</th>` +
    u90.map((i) => `<th>${esc(bands[i].label)}</th>`).join("") +
    `<th class="sub">SUB TOTAL</th>` +
    o90.map((i) => `<th>${esc(bands[i].label)}</th>`).join("") +
    `<th class="sub">90&amp;ABOVE TOTAL</th><th class="grand">GRAND TOTAL</th></tr>`;
  let heatMax = 0;
  for (const b of report.branches) for (const v of b.cells) heatMax = Math.max(heatMax, v);
  const cell = (v) => {
    if (!v) return `<td class="num"></td>`;
    const t = v / (heatMax || 1);
    const a = 0.15 + 0.6 * t;
    return `<td class="num" style="background:rgba(22,163,74,${a.toFixed(2)});${t > 0.55 ? "color:#fff" : ""}">${fmtCell(v)}</td>`;
  };
  const shown = report.branches.slice(0, limit);
  let body = shown.map((b, i) =>
    `<tr><td class="num">${i + 1}</td><td class="rowhead">${esc(b.name)}</td>` +
    u90.map((j) => cell(b.cells[j])).join("") +
    `<td class="num total">${fmtTot(b.sub)}</td>` +
    o90.map((j) => cell(b.cells[j])).join("") +
    `<td class="num over30">${fmtTot(b.over)}</td>` +
    `<td class="num grand">${fmtTot(b.grand)}</td></tr>`).join("");
  const t = report.totals;
  body += `<tr class="total"><td colspan="2">OVER ALL</td>` +
    u90.map((i) => `<td class="num">${fmtTot(t.cells[i])}</td>`).join("") +
    `<td class="num">${fmtTot(t.sub)}</td>` +
    o90.map((i) => `<td class="num">${fmtTot(t.cells[i])}</td>`).join("") +
    `<td class="num">${fmtTot(t.over)}</td><td class="num">${fmtTot(t.grand)}</td></tr>`;
  return `<table class="pivot"><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

function modelReport(rows, bands) {
  return buildReport(rows, bands, state.measure, (r) => r.m || "NO MODEL");
}

// Export the FULL model x band matrix to xlsx (same layout as the table).
function downloadModelXlsx(report, bands, dateLabel) {
  const u90 = bands.map((b, i) => isUnder90(b) ? i : -1).filter((i) => i >= 0);
  const o90 = bands.map((b, i) => isUnder90(b) ? -1 : i).filter((i) => i >= 0);
  const unit = state.measure === "qty" ? 1 : CONFIG.VALUE_DIVISOR;
  const round = (v) => Math.round((v / unit) * 100) / 100;
  const head = ["S.No", "Model",
    ...u90.map((i) => bands[i].label), "SUB TOTAL",
    ...o90.map((i) => bands[i].label), "90&ABOVE TOTAL", "GRAND TOTAL"];
  const aoa = [head];
  report.branches.forEach((b, i) => aoa.push([i + 1, b.name,
    ...u90.map((j) => round(b.cells[j])), round(b.sub),
    ...o90.map((j) => round(b.cells[j])), round(b.over), round(b.grand)]));
  const t = report.totals;
  aoa.push(["", "OVER ALL",
    ...u90.map((i) => round(t.cells[i])), round(t.sub),
    ...o90.map((i) => round(t.cells[i])), round(t.over), round(t.grand)]);
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws["!cols"] = [{ wch: 6 }, { wch: 22 }, ...head.slice(2).map(() => ({ wch: 12 }))];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Model wise");
  const suffix = state.measure === "qty" ? "qty" : "lakh";
  XLSX.writeFile(wb, `model-wise-ageing-${dateLabel}-${suffix}.xlsx`);
}

function renderModelWise(rows, bands, area, sub) {
  const card = document.createElement("div");
  card.className = "card";
  const title = "MODEL WISE STOCK AGEING REPORT";
  const report = modelReport(rows, bands);
  if (!report.branches.length) {
    card.innerHTML = `<div class="card-head"><h3>${title}</h3></div><p class="muted">No data</p>`;
    area.appendChild(card); return;
  }
  const more = report.branches.length - MODEL_ROWS_SHOWN;
  card.innerHTML =
    `<div class="card-head"><h3>${title}</h3><div>` +
    `<button class="btn small xlsxBtn">Download Excel</button> ` +
    `<button class="btn small copyBtn">Copy image</button></div></div>` +
    `<div class="table-wrap"><div class="scale-inner"><div class="img-title">${title}</div>` +
    `<div class="img-sub">${esc(sub)} · top ${Math.min(MODEL_ROWS_SHOWN, report.branches.length)} of ${report.branches.length} models` +
    (state.measure === "value" ? " · values in ₹ lakh" : " · units") + `</div>` +
    renderFlatTable(report, bands, { limit: MODEL_ROWS_SHOWN, rowLabel: "Model" }) +
    (more > 0 ? `<p class="muted" style="margin:10px 0 0">+ ${more} more models — use Download Excel for the full list.</p>` : "") +
    `</div></div>`;
  card.querySelector(".copyBtn").addEventListener("click", () => copyTableImage(card, title));
  card.querySelector(".xlsxBtn").addEventListener("click", () => {
    const dates = [...new Set(rows.map((r) => r._date))].sort();
    downloadModelXlsx(modelReport(rows, bands), bands, dates.length === 1 ? dates[0] : "all");
  });
  area.appendChild(card);
}

// ---------- dead-stock / non-moving analysis ----------

// Stock counts as dead once it hasn't moved for over 90 days (min band lo).
const DEAD_LO = 91;     // >90 days
const VERY_DEAD_LO = 366; // >365 days

function deadOf(r, bands, minLo) {
  let q = 0, v = 0;
  for (let i = 0; i < bands.length; i++)
    if (bands[i].lo >= minLo) { q += r.q[i] || 0; v += r.v[i] || 0; }
  return { q, v };
}

function oldestBand(r, bands) {
  for (let i = bands.length - 1; i >= 0; i--)
    if ((r.q[i] || 0) > 0) return bands[i].label;
  return "—";
}

const lakh = (v) => "₹" + (v / CONFIG.VALUE_DIVISOR).toFixed(2) + "L";

function kpi(label, value, sub, warn) {
  return `<div class="kpi${warn ? " warn" : ""}">
    <div class="kpi-label">${esc(label)}</div>
    <div class="kpi-value">${esc(value)}</div>
    <div class="kpi-sub">${esc(sub || "")}</div></div>`;
}

function renderAnalysis(rows, bands, area) {
  if (!rows.length || !bands.length) return;

  let totalV = 0, deadV = 0, veryV = 0, deadParts = 0;
  const byBranch = new Map();
  const deadList = [];
  for (const r of rows) {
    const tv = r.v.reduce((a, b) => a + b, 0);
    const d = deadOf(r, bands, DEAD_LO);
    const vd = deadOf(r, bands, VERY_DEAD_LO);
    totalV += tv; deadV += d.v; veryV += vd.v;
    if (d.q > 0 && Math.abs(d.q - r.q.reduce((a, b) => a + b, 0)) < 1e-9) deadParts++;
    if (d.v > 0) deadList.push({ r, dq: d.q, dv: d.v });
    if (!byBranch.has(r.o)) byBranch.set(r.o, { tv: 0, dv: 0, vv: 0 });
    const b = byBranch.get(r.o);
    b.tv += tv; b.dv += d.v; b.vv += vd.v;
  }
  const pct = (a, b) => (b ? (100 * a / b) : 0);
  const deadPct = pct(deadV, totalV);

  // ---- card 1: KPI strip ----
  const kpiCard = document.createElement("div");
  kpiCard.className = "card";
  kpiCard.innerHTML =
    `<div class="card-head"><h3>DEAD STOCK / NON-MOVING ANALYSIS</h3></div>` +
    `<div class="kpi-row">` +
    kpi("Total stock", lakh(totalV), `${rows.length.toLocaleString()} parts`) +
    kpi("Dead stock >90 days", lakh(deadV), `${deadPct.toFixed(1)}% of stock`, deadPct > 25) +
    kpi("Dead stock >365 days", lakh(veryV), `${pct(veryV, totalV).toFixed(1)}% of stock`, pct(veryV, totalV) > 10) +
    kpi("Fully dead parts", deadParts.toLocaleString(), "all stock unmoved >90d") +
    `</div>`;
  area.appendChild(kpiCard);

  // ---- card 2: branch risk ranking ----
  const branchRows = [...byBranch.entries()]
    .map(([o, b]) => ({ name: branchShort(o), ...b, pd: pct(b.dv, b.tv), pv: pct(b.vv, b.tv) }))
    .sort((a, b) => b.pd - a.pd);
  const maxPd = Math.max(...branchRows.map((b) => b.pd), 1);
  const riskCard = document.createElement("div");
  riskCard.className = "card";
  riskCard.innerHTML =
    `<div class="card-head"><h3>BRANCH RISK RANKING — % of stock value unmoved >90 days</h3>` +
    `<button class="btn small copyBtn">Copy image</button></div>` +
    `<div class="table-wrap"><div class="scale-inner"><div class="img-title">BRANCH RISK RANKING</div>` +
    `<div class="img-sub">% of stock value unmoved for over 90 days · values in ₹ lakh</div>` +
    `<table class="pivot"><thead><tr><th>S.No</th><th>Branch</th><th>Total</th><th>>90 days</th><th>% dead</th><th>>365 days</th><th>% >365</th></tr></thead><tbody>` +
    branchRows.map((b, i) => {
      const t = b.pd / maxPd, a = 0.15 + 0.7 * t;
      return `<tr><td class="num">${i + 1}</td><td class="rowhead">${esc(b.name)}</td>` +
        `<td class="num">${(b.tv / CONFIG.VALUE_DIVISOR).toFixed(2)}</td>` +
        `<td class="num">${(b.dv / CONFIG.VALUE_DIVISOR).toFixed(2)}</td>` +
        `<td class="num" style="background:rgba(185,28,28,${a.toFixed(2)});${t > 0.5 ? "color:#fff" : ""}">${b.pd.toFixed(1)}%</td>` +
        `<td class="num">${(b.vv / CONFIG.VALUE_DIVISOR).toFixed(2)}</td>` +
        `<td class="num">${b.pv.toFixed(1)}%</td></tr>`;
    }).join("") + `</tbody></table></div></div>`;
  riskCard.querySelector(".copyBtn").addEventListener("click", () =>
    copyTableImage(riskCard, "BRANCH RISK RANKING"));
  area.appendChild(riskCard);

  // ---- card 3: top dead-stock parts ----
  deadList.sort((a, b) => b.dv - a.dv);
  const top = deadList.slice(0, 25);
  const partsCard = document.createElement("div");
  partsCard.className = "card";
  partsCard.innerHTML =
    `<div class="card-head"><h3>TOP DEAD-STOCK PARTS — highest value unmoved >90 days</h3>` +
    `<button class="btn small copyBtn">Copy image</button></div>` +
    `<div class="table-wrap"><div class="scale-inner"><div class="img-title">TOP DEAD-STOCK PARTS</div>` +
    `<div class="img-sub">Top ${top.length} parts by value unmoved over 90 days · ₹ lakh</div>` +
    `<table class="pivot"><thead><tr><th>S.No</th><th>Part No</th><th>Description</th><th>Model</th><th>Cat</th><th>Branch</th><th>Dead Qty</th><th>Dead Value</th><th>Oldest Band</th></tr></thead><tbody>` +
    top.map((x, i) =>
      `<tr><td class="num">${i + 1}</td><td class="rowhead">${esc(x.r.p)}</td>` +
      `<td class="desc">${esc(x.r.d)}</td><td>${esc(x.r.m)}</td><td>${esc(x.r.c)}</td>` +
      `<td>${esc(branchShort(x.r.o))}</td>` +
      `<td class="num">${x.dq}</td>` +
      `<td class="num over30">${(x.dv / CONFIG.VALUE_DIVISOR).toFixed(2)}</td>` +
      `<td>${esc(oldestBand(x.r, bands))}</td></tr>`).join("") +
    `</tbody></table></div></div>`;
  partsCard.querySelector(".copyBtn").addEventListener("click", () =>
    copyTableImage(partsCard, "TOP DEAD-STOCK PARTS"));
  area.appendChild(partsCard);
}

// ---------- upload history ----------

async function renderUploads() {
  const el = $("uploadsBody");
  const snaps = state.snapshots;
  if (!snaps.length) { el.innerHTML = `<p class="muted">No uploads yet.</p>`; return; }
  el.innerHTML = `<div class="scrollbox"><table class="mini"><thead><tr><th>Date</th><th>Rows</th><th>Last updated</th><th></th></tr></thead><tbody>` +
    snaps.slice().reverse().map((s) => `<tr>
      <td>${esc(s.date)}</td>
      <td>${(s.rows?.length ?? 0).toLocaleString()}</td>
      <td class="muted">${s.updatedAt ? fmtShortTime(new Date(s.updatedAt)) : "—"}</td>
      <td class="actions">
        <button class="btn small repBtn" data-date="${esc(s.date)}">Replace file</button>
        <button class="btn small danger delBtn" data-date="${esc(s.date)}">Delete</button>
      </td></tr>`).join("") + `</tbody></table></div>`;

  el.querySelectorAll(".delBtn").forEach((b) => {
    b.onclick = async () => {
      const d = b.dataset.date;
      if (!confirm(`Delete the snapshot for ${d}? This cannot be undone.`)) return;
      b.disabled = true;
      try {
        const where = await deleteSnap(d);
        if (where === "denied") {
          toast("Upload password needed to delete on the server");
          b.disabled = false; return;
        }
        state.snapshots = state.snapshots.filter((s) => s.date !== d);
        toast(`Deleted ${d}`);
        renderUploads(); refresh();
      } catch (e) { toast(`Delete failed: ${e.message}`); b.disabled = false; }
    };
  });
  el.querySelectorAll(".repBtn").forEach((b) => {
    b.onclick = () => {
      $("replaceInput").dataset.date = b.dataset.date;
      $("replaceInput").value = "";
      $("replaceInput").click();
    };
  });
}

// ---------- image copy ----------

async function copyTableImage(card, title) {
  const el = card.querySelector(".table-wrap");
  try {
    const blob = await htmlToImage.toBlob(el, { backgroundColor: "#ffffff", pixelRatio: 2 });
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    toast(`Copied "${title}" — paste anywhere`);
  } catch (e) {
    const url = await htmlToImage.toPng(el, { backgroundColor: "#ffffff", pixelRatio: 2 });
    const a = document.createElement("a");
    a.href = url; a.download = `${title.replace(/\s+/g, "_")}.png`; a.click();
    toast("Clipboard blocked — downloaded PNG instead");
  }
}

function toast(msg) {
  let t = $("toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; document.body.appendChild(t); }
  t.textContent = msg;
  t.classList.add("show");
  setTimeout(() => t.classList.remove("show"), 3000);
}

// On phones, shrink tables so the full width fits without scrolling.
function fitTables() {
  const isMobile = window.innerWidth <= 640;
  document.querySelectorAll(".scale-inner").forEach((inner) => {
    inner.style.transform = ""; inner.style.marginBottom = "";
    if (!isMobile) return;
    const w = inner.parentElement;
    const pad = parseFloat(getComputedStyle(w).paddingLeft) * 2 || 0;
    const avail = w.clientWidth - pad, natural = inner.scrollWidth;
    if (natural > avail && avail > 0) {
      const s = avail / natural;
      inner.style.transform = `scale(${s})`;
      inner.style.transformOrigin = "top left";
      inner.style.marginBottom = `${-(inner.offsetHeight * (1 - s))}px`;
    }
  });
}
window.addEventListener("resize", fitTables);

function refresh() {
  $("filterPanel").hidden = false;
  populateFilters();
  render();
}

function wireFilters() {
  for (const f of FILTERS) {
    const dd = $(f.id);
    dd.querySelector(".dd-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      const wasOpen = dd.classList.contains("open");
      document.querySelectorAll(".dd.open").forEach((d) => d.classList.remove("open"));
      if (!wasOpen) dd.classList.add("open");
    });
    dd.addEventListener("change", () => { updateDd(f.id); render(); });
  }
  document.addEventListener("click", (e) => {
    document.querySelectorAll(".dd.open").forEach((d) => {
      if (!d.contains(e.target)) d.classList.remove("open");
    });
  });
  $("fSearch").addEventListener("input", render);
  document.querySelectorAll(".vt-btn").forEach((b) => {
    b.onclick = () => {
      if (state.measure === b.dataset.measure) return;
      state.measure = b.dataset.measure;
      document.querySelectorAll(".vt-btn").forEach((x) =>
        x.classList.toggle("active", x === b));
      render();
    };
  });
  $("clearFilters").addEventListener("click", () => {
    for (const f of FILTERS) {
      $(f.id).querySelectorAll("input").forEach((cb) => { cb.checked = false; });
      updateDd(f.id);
    }
    $("fSearch").value = "";
    const lastDate = document.querySelector("#fDate .dd-menu .dd-item:last-of-type input");
    if (lastDate) { lastDate.checked = true; updateDd("fDate"); }
    render();
  });
}

// ---------- boot ----------

async function boot() {
  wireFilters();

  // Keep the upload password for this tab session only (never on disk).
  $("uploadKey").value = sessionStorage.getItem("upkey") || "";
  $("uploadKey").addEventListener("input", () =>
    sessionStorage.setItem("upkey", $("uploadKey").value));

  // Change-password form: verifies current password server-side, then
  // stores the new one in Neon.
  $("pwToggle").addEventListener("click", () => {
    $("pwForm").hidden = !$("pwForm").hidden;
  });
  $("pwSave").addEventListener("click", async () => {
    const next = $("pwNew").value;
    if (next !== $("pwConfirm").value) { toast("Passwords don't match"); return; }
    if (next.length < 6) { toast("New password needs at least 6 characters"); return; }
    try {
      await changePasswordApi(uploadToken(), next);
      $("uploadKey").value = next;
      sessionStorage.setItem("upkey", next);
      $("pwNew").value = $("pwConfirm").value = "";
      $("pwForm").hidden = true;
      toast("Upload password updated");
    } catch (e) {
      toast(e.status === 401 ? "Current password is wrong" : `Change failed: ${e.message}`);
    }
  });

  $("localFiles").addEventListener("change", () => {
    const f = $("localFiles").files[0];
    if (f) { const d = dateFromFilename(f.name); if (d) $("snapDate").value = d; }
  });

  $("loadLocalBtn").addEventListener("click", async () => {
    const file = $("localFiles").files[0];
    if (!file) { toast("Choose the ageing xlsx first"); return; }
    const date = $("snapDate").value || today();
    const btn = $("loadLocalBtn");
    btn.disabled = true; btn.textContent = "Parsing…";
    try {
      const snap = await ingestFile(file, date);
      const where = await saveSnap(snap);
      toast(where === "server"
        ? `Saved to server ${date}: ${snap.rows.length.toLocaleString()} parts`
        : where === "denied"
        ? "Wrong upload password — not saved"
        : `Saved locally ${date}: ${snap.rows.length.toLocaleString()} parts (server unreachable)`);
      renderUploads(); refresh();
    } catch (e) {
      toast(`Parse failed: ${e.message}`);
    } finally {
      btn.disabled = false; btn.textContent = "Load file";
    }
  });

  $("replaceInput").addEventListener("change", async () => {
    const file = $("replaceInput").files[0];
    const date = $("replaceInput").dataset.date;
    if (!file || !date) return;
    try {
      const snap = await ingestFile(file, date);
      if (!confirm(`Replace ${date} with ${snap.rows.length.toLocaleString()} parts from ${file.name}?`)) return;
      const where = await saveSnap(snap);
      toast(where === "server" ? `Replaced ${date} on server`
        : where === "denied" ? "Wrong upload password — not saved"
        : `Replaced ${date} locally (server unreachable)`);
      renderUploads(); refresh();
    } catch (e) { toast(`Replace failed: ${e.message}`); }
  });

  try {
    state.snapshots = await loadSnaps();
  } catch (e) {
    $("uploadsBody").innerHTML = `<p class="muted">No store available.</p>`;
  }
  renderUploads();
  if (state.snapshots.length) refresh();
}

document.addEventListener("DOMContentLoaded", boot);
