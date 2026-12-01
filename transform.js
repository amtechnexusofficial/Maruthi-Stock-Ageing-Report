// Data pipeline for the Maruti parts-ageing workbook.
// The input xlsx has several sheets; each sheet carries the same part list
// with Qty/Value pairs for a set of ageing bands. Later sheets disaggregate
// the previous sheet's "More than N days" remainder. This file merges every
// sheet into one row per (outlet, part) with per-band qty + value arrays.
//
// Pure functions, no DOM — also runnable under Node for verification.

(function (root, factory) {
  const lib = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = lib;
  else Object.assign(root, lib);
})(typeof self !== "undefined" ? self : this, function () {

const norm = (v) => String(v ?? "").trim().replace(/\s+/g, " ");
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

// "(Less than 31 Days ) Qty"      -> {lo:0,  hi:30,  label:"0 TO 30"}
// "(31 to 60 Days )Qty"           -> {lo:31, hi:60,  label:"31 TO 60"}
// "(More than 365 Days ) Qty"     -> {lo:366,hi:Inf, label:"365 ABOVE"}
function parseBand(headerText) {
  const t = norm(headerText);
  let m = /less than\s*(\d+)/i.exec(t);
  if (m) { const hi = +m[1] - 1; return { lo: 0, hi, label: `0 TO ${hi}` }; }
  m = /(\d+)\s*to\s*(\d+)/i.exec(t);
  if (m) return { lo: +m[1], hi: +m[2], label: `${+m[1]} TO ${+m[2]}` };
  m = /more than\s*(\d+)/i.exec(t);
  if (m) return { lo: +m[1] + 1, hi: Infinity, label: `${+m[1]} ABOVE` };
  return null;
}

function findCol(hdr, re, fallback) {
  const i = hdr.findIndex((h) => re.test(h));
  return i >= 0 ? i : fallback;
}

// Locate the header row and map columns for one sheet (array-of-arrays rows).
function analyzeSheet(sheetRows) {
  const hi = sheetRows.findIndex((r) =>
    r.some((c) => String(c).includes("Part No")));
  if (hi < 0) return null;
  const hdr = sheetRows[hi].map((h) => norm(h));
  const qtyCols = [];
  hdr.forEach((h, i) => { if (/qty/i.test(h)) qtyCols.push(i); });
  const pairs = qtyCols.map((q) => ({
    q, v: q + 1, band: parseBand(hdr[q]),
  })).filter((p) => p.band); // keep only columns we could band-parse
  return {
    headerRow: hi,
    cols: {
      dealer: findCol(hdr, /^dealer/i, 0),
      outlet: findCol(hdr, /^outlet/i, 2),
      stores: findCol(hdr, /^stores/i, 3),
      part: findCol(hdr, /part\s*no/i, 4),
      desc: findCol(hdr, /description/i, 5),
      model: findCol(hdr, /model/i, 6),
      cat: findCol(hdr, /category/i, 7),
      stock: findCol(hdr, /current\s*stock/i, 8),
    },
    pairs,
    data: sheetRows.slice(hi + 1),
  };
}

// Which of a sheet's qty/value pairs become real report bands:
//  - a leading "Less than N" column in a non-first sheet is a running
//    subtotal of the earlier sheets — skip it.
//  - a trailing "More than N" column in a non-last sheet is disaggregated
//    by later sheets — skip it.
function keptPairs(pairs, sheetIdx, sheetCount) {
  return pairs.filter((p, j) => {
    if (j === 0 && sheetIdx > 0 && p.band.lo === 0) return false;
    if (j === pairs.length - 1 && sheetIdx < sheetCount - 1 &&
        p.band.hi === Infinity) return false;
    return true;
  });
}

// sheets: [{name, rows: [[...], ...]}, ...] in workbook order.
// -> {bands: [{lo,hi,label}], rows: [{o,st,p,d,m,c,s,q:[],v:[]}], meta}
function parseSheets(sheets) {
  const analyzed = sheets
    .map((s, i) => ({ name: s.name, i, a: analyzeSheet(s.rows) }))
    .filter((s) => s.a && s.a.pairs.length);
  if (!analyzed.length) throw new Error("No ageing sheets found in this file.");

  const bands = [];
  const sheetPlan = analyzed.map((s) => {
    const kept = keptPairs(s.a.pairs, s.i, analyzed.length);
    const slots = kept.map((p) => {
      let slot = bands.findIndex((b) => b.lo === p.band.lo && b.hi === p.band.hi);
      if (slot < 0) { slot = bands.length; bands.push(p.band); }
      return { ...p, slot };
    });
    return { ...s, slots };
  });

  const byKey = new Map();
  let fileRows = 0;
  for (const s of sheetPlan) {
    const C = s.a.cols;
    for (const r of s.a.data) {
      if (!r || !r.length) continue;
      const outlet = norm(r[C.outlet]);
      const part = norm(r[C.part]);
      if (!part && !outlet) continue;
      fileRows++;
      const key = outlet + "" + part;
      let rec = byKey.get(key);
      if (!rec) {
        rec = {
          o: outlet,
          st: norm(r[C.stores]),
          p: part,
          d: norm(r[C.desc]),
          m: norm(r[C.model]),
          c: norm(r[C.cat]).toUpperCase(),
          s: num(r[C.stock]),
          q: new Array(bands.length).fill(0),
          v: new Array(bands.length).fill(0),
        };
        byKey.set(key, rec);
      }
      // Bands array may have grown since this record was created.
      while (rec.q.length < bands.length) { rec.q.push(0); rec.v.push(0); }
      for (const p of s.slots) {
        rec.q[p.slot] += num(r[p.q]);
        rec.v[p.slot] += num(r[p.v]);
      }
    }
  }
  return {
    bands,
    rows: [...byKey.values()],
    meta: { sheets: analyzed.map((s) => s.name), fileRows, parts: byKey.size },
  };
}

// A band belongs to the <=90-day block when its upper edge is at most 90.
const isUnder90 = (band) => band.hi <= 90;

// rows -> group x band matrix.
// measure: "value" (rupees) | "qty" (units)
// keyFn: row -> group name (default: outlet/branch)
// -> {branches: [{name, cells[], sub, over, grand}], totals}
function buildReport(rows, bands, measure, keyFn) {
  keyFn = keyFn || ((r) => r.o);
  const pick = (r) => (measure === "qty" ? r.q : r.v);
  const byBranch = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    if (!byBranch.has(k)) byBranch.set(k, new Array(bands.length).fill(0));
    const cells = byBranch.get(k);
    const vals = pick(r);
    for (let i = 0; i < bands.length; i++) cells[i] += vals[i] || 0;
  }
  const branches = [...byBranch.entries()].map(([name, cells]) => {
    let sub = 0, over = 0;
    cells.forEach((v, i) => (isUnder90(bands[i]) ? (sub += v) : (over += v)));
    return { name, cells, sub, over, grand: sub + over };
  });
  branches.sort((a, b) => b.grand - a.grand);
  const cells = new Array(bands.length).fill(0);
  let sub = 0, over = 0;
  for (const b of branches) {
    b.cells.forEach((v, i) => (cells[i] += v));
    sub += b.sub; over += b.over;
  }
  return { branches, totals: { cells, sub, over, grand: sub + over } };
}

return { norm, parseBand, analyzeSheet, keptPairs, parseSheets, buildReport, isUnder90 };
});
