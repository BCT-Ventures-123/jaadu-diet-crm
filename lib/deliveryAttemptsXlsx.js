// Excel file of the Delivery Attempts report (same layout as the "Delivery Attempts" tab of the RTO analysis sheet).
// Formula cells carry their result too, so the numbers show even in Excel's Protected View.
// build(ExcelJS, report)  report = lib/deliveryAttempts.build(...)  ->  workbook
const { rowCells, ROW_HEAD } = require('./deliveryAttempts');

const HEAD = { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E78' } }, alignment: { wrapText: true, vertical: 'middle' } };
const SUB = { font: { bold: true }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDDEBF7' } }, alignment: { wrapText: true, vertical: 'middle' } };
const PCT = '0.0%';
const FMT = { n: '0', p: PCT, d: '0.00' };
const sum3 = (a) => a[0] + a[1] + a[2];

function block(ws, r0, title, o) {
  ws.mergeCells(r0, 1, r0, 6); ws.getCell(r0, 1).value = title; Object.assign(ws.getCell(r0, 1), HEAD);
  ['', 'Orders', '% of Total', '1st Attempt', '2nd Attempt', '3+ Attempts'].forEach((h, i) => { const c = ws.getCell(r0 + 1, i + 1); c.value = h || null; Object.assign(c, SUB); });
  const T = r0 + 2, Dr = r0 + 3, Rr = r0 + 4, Or = r0 + 5, sD = sum3(o.D), sR = sum3(o.R);
  ws.getCell(T, 1).value = 'Total Orders'; ws.getCell(T, 2).value = o.tot; ws.getCell(T, 3).value = { formula: `B${T}/B${T}`, result: o.tot ? 1 : 0 };
  ws.getCell(Dr, 1).value = 'Delivered'; ws.getCell(Dr, 2).value = { formula: `SUM(D${Dr}:F${Dr})`, result: sD }; ws.getCell(Dr, 3).value = { formula: `IF(B${T}=0,0,B${Dr}/B${T})`, result: o.tot ? sD / o.tot : 0 }; o.D.forEach((v, i) => { ws.getCell(Dr, 4 + i).value = v; });
  ws.getCell(Rr, 1).value = 'RTO'; ws.getCell(Rr, 2).value = { formula: `SUM(D${Rr}:F${Rr})`, result: sR }; ws.getCell(Rr, 3).value = { formula: `IF(B${T}=0,0,B${Rr}/B${T})`, result: o.tot ? sR / o.tot : 0 }; o.R.forEach((v, i) => { ws.getCell(Rr, 4 + i).value = v; });
  ws.getCell(Or, 1).value = 'In Transit / Other'; ws.getCell(Or, 2).value = o.O; ws.getCell(Or, 3).value = { formula: `IF(B${T}=0,0,B${Or}/B${T})`, result: o.tot ? o.O / o.tot : 0 };
  const A = Or + 2; ws.mergeCells(A, 1, A, 6); ws.getCell(A, 1).value = 'Delivered — Attempt Distribution'; Object.assign(ws.getCell(A, 1), HEAD);
  ws.getCell(A + 1, 2).value = 'Orders'; ws.getCell(A + 1, 3).value = '% of Delivered'; [2, 3].forEach((c) => Object.assign(ws.getCell(A + 1, c), SUB));
  ['1st Attempt', '2nd Attempt', '3+ Attempts'].forEach((l, i) => { const r = A + 2 + i; ws.getCell(r, 1).value = l; ws.getCell(r, 2).value = { formula: `${'DEF'[i]}${Dr}`, result: o.D[i] }; ws.getCell(r, 3).value = { formula: `IF($B$${Dr}=0,0,B${r}/$B$${Dr})`, result: sD ? o.D[i] / sD : 0 }; ws.getCell(r, 3).numFmt = PCT; });
  const B = A + 6; ws.mergeCells(B, 1, B, 6); ws.getCell(B, 1).value = 'RTO — Attempt at which RTO triggered'; Object.assign(ws.getCell(B, 1), HEAD);
  ws.getCell(B + 1, 2).value = 'Orders'; ws.getCell(B + 1, 3).value = '% of RTO'; [2, 3].forEach((c) => Object.assign(ws.getCell(B + 1, c), SUB));
  ['After 1st Attempt', 'After 2nd Attempt', 'After 3+ Attempts'].forEach((l, i) => { const r = B + 2 + i; ws.getCell(r, 1).value = l; ws.getCell(r, 2).value = { formula: `${'DEF'[i]}${Rr}`, result: o.R[i] }; ws.getCell(r, 3).value = { formula: `IF($B$${Rr}=0,0,B${r}/$B$${Rr})`, result: sR ? o.R[i] / sR : 0 }; ws.getCell(r, 3).numFmt = PCT; });
  [T, Dr, Rr, Or].forEach((r) => { ws.getCell(r, 3).numFmt = PCT; ws.getCell(r, 1).font = { bold: true }; });
  return B + 7;
}

// A generic table { title, note, head, rows, fmt | rowFmt }.
function table(ws, r, t) {
  const w = Math.max(6, t.head.length);
  ws.mergeCells(r, 1, r, w); ws.getCell(r, 1).value = t.title; Object.assign(ws.getCell(r, 1), HEAD); r++;
  if (t.note) { ws.mergeCells(r, 1, r, w); const c = ws.getCell(r, 1); c.value = t.note; c.alignment = { wrapText: true, vertical: 'top' }; c.font = { italic: true, color: { argb: 'FF595959' } }; ws.getRow(r).height = Math.min(64, 15 * Math.ceil(t.note.length / 110)); r++; }
  t.head.forEach((h, i) => { const c = ws.getCell(r, i + 1); c.value = h; Object.assign(c, SUB); }); r++;
  t.rows.forEach((row, ri) => { row.forEach((v, i) => { const c = ws.getCell(r, i + 1); c.value = v == null ? null : v; const f = t.rowFmt ? t.rowFmt[ri][i] : t.fmt && t.fmt[i]; if (f && typeof v === 'number') c.numFmt = FMT[f]; }); r++; });
  return r + 1;
}

// Day or group rows: label + 14 cells (ROW_HEAD). Delivered, RTO and the % cells are formulas with their result.
function rowsTable(ws, r0, title, labelHead, items) {
  ws.mergeCells(r0, 1, r0, 15); ws.getCell(r0, 1).value = title; Object.assign(ws.getCell(r0, 1), HEAD);
  [labelHead].concat(ROW_HEAD).forEach((h, i) => { const c = ws.getCell(r0 + 1, i + 1); c.value = h; Object.assign(c, SUB); });
  let r = r0 + 2;
  items.forEach((it) => {
    const o = it.o, v = rowCells(o);
    ws.getCell(r, 1).value = it.label;
    ws.getCell(r, 2).value = o.tot;
    ws.getCell(r, 3).value = { formula: `SUM(F${r}:H${r})`, result: sum3(o.D) };
    ws.getCell(r, 4).value = { formula: `IF(B${r}=0,0,C${r}/B${r})`, result: v[2] };
    ws.getCell(r, 5).value = { formula: `IF(B${r}=0,0,F${r}/B${r})`, result: v[3] };
    [4, 5, 6].forEach((k, i) => { ws.getCell(r, 6 + i).value = v[k]; });
    ws.getCell(r, 9).value = { formula: `SUM(K${r}:M${r})`, result: sum3(o.R) };
    ws.getCell(r, 10).value = { formula: `IF(B${r}=0,0,I${r}/B${r})`, result: v[8] };
    [9, 10, 11].forEach((k, i) => { ws.getCell(r, 11 + i).value = v[k]; });
    ws.getCell(r, 14).value = v[12];
    ws.getCell(r, 15).value = { formula: `IF(B${r}=0,0,N${r}/B${r})`, result: v[13] };
    [4, 5, 10, 15].forEach((c) => { ws.getCell(r, c).numFmt = PCT; });
    if (it.bold) for (let c = 1; c <= 15; c++) ws.getCell(r, c).font = { bold: true };
    r++;
  });
  return r + 1;
}

function sheetName(wb, base) {
  const clean = String(base).replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Sheet';
  let n = clean, i = 2; while (wb.getWorksheet(n)) { n = clean.slice(0, 28) + ' ' + i; i++; }
  return n;
}
const widths = (ws, w) => { ws.columns = w.map((x) => ({ width: x })); };

function build(ExcelJS, rep) {
  const wb = new ExcelJS.Workbook();
  if (rep.summary.length) {
    const ws0 = wb.addWorksheet('Summary');
    widths(ws0, [52].concat(rep.groups.map(() => 16)));
    ws0.mergeCells(1, 1, 1, Math.max(5, rep.groups.length + 1)); ws0.getCell(1, 1).value = 'COD trend across the date groups (orders placed in each range)'; ws0.getCell(1, 1).font = { bold: true, size: 13 };
    let s = 3; rep.summary.forEach((t) => { s = table(ws0, s, t); });
  }
  if (rep.days.length) {
    const wd = wb.addWorksheet(sheetName(wb, 'Day-wise')); widths(wd, [14].concat(Array(14).fill(13)));
    wd.mergeCells(1, 1, 1, 15); wd.getCell(1, 1).value = `Orders placed each day, ${rep.days[0].day} to ${rep.days[rep.days.length - 1].day} (shipment tracker)`; wd.getCell(1, 1).font = { bold: true, size: 13 };
    let r = 3;
    [['cod', 'COD — Delivery Attempts by day'], ['prepaid', 'Prepaid — Delivery Attempts by day'], ['all', 'Combined — Delivery Attempts by day']].forEach(([k, title]) => {
      r = rowsTable(wd, r, title, 'Order date', rep.days.map((d) => ({ label: d.day, o: d[k] })).concat([{ label: 'Total', o: rep.days_total[k], bold: true }]));
    });
  }
  if (rep.groups.length) {
    const wg = wb.addWorksheet(sheetName(wb, 'Groups')); widths(wg, [34].concat(Array(14).fill(13)));
    wg.mergeCells(1, 1, 1, 15); wg.getCell(1, 1).value = 'Date groups (orders placed in each range)'; wg.getCell(1, 1).font = { bold: true, size: 13 };
    let r = 3;
    [['cod', 'COD'], ['prepaid', 'Prepaid'], ['all', 'Combined']].forEach(([k, title]) => { r = rowsTable(wg, r, title + ' — Delivery Attempts by group', 'Group', rep.groups.map((g) => ({ label: g.label + ' (' + g.from + ' to ' + g.to + ')', o: g[k] }))); });
  }
  rep.groups.forEach((g, gi) => {
    const tag = 'G' + (gi + 1) + ' ';
    const wa = wb.addWorksheet(sheetName(wb, tag + 'Attempts ' + g.label)); widths(wa, [30, 12, 14, 14, 14, 14]);
    wa.mergeCells(1, 1, 1, 6); wa.getCell(1, 1).value = `Orders placed ${g.from} to ${g.to} (${g.label})`; wa.getCell(1, 1).font = { bold: true, size: 13 };
    let r = 3; r = block(wa, r, 'COD — Delivery Attempt Analysis', g.cod); r = block(wa, r, 'Prepaid — Delivery Attempt Analysis', g.prepaid); block(wa, r, 'Combined — Delivery Attempt Analysis', g.all);
    const wn = wb.addWorksheet(sheetName(wb, tag + 'Analysis ' + g.label)); widths(wn, [44, 12, 14, 18, 14, 12, 14]);
    wn.mergeCells(1, 1, 1, 7); wn.getCell(1, 1).value = `COD analysis — orders placed ${g.from} to ${g.to} (${g.label})`; wn.getCell(1, 1).font = { bold: true, size: 13 };
    let a = 3; g.tables.forEach((t) => { a = table(wn, a, t); });
  });
  const ns = wb.addWorksheet('Notes'); widths(ns, [30, 120]);
  const cov = rep.coverage;
  const notes = [['Data used', `Shipment tracker (every courier scan of every AWB, read from the Shiprocket tracking API) joined to the CRM orders. Report made ${rep.generated_at.replace('T', ' ').slice(0, 16)} UTC. ${cov.shipments} shipments in the loaded range, ${cov.unchecked} not checked yet.`],
    ['Order date', 'Orders are grouped by the day they were placed (India time).'],
    ['Total Orders', 'Orders that have a courier AWB.'],
    ['Delivered / RTO / Other', 'Delivered = delivered, split by attempt (1st, 2nd, 3+). RTO = RTO initiated / in transit / delivered, split by the attempt it was triggered after (0-attempt RTOs count under 1st). Other = everything else with an AWB (in transit, out for delivery, open NDR, lost, not checked yet).'],
    ['Attempt', 'An attempt = a day with an out-for-delivery scan. Several scans on one day are one attempt; RTO scans are never attempts.'],
    ['Zone', 'The tracker has no zone. Zone comes from the pincode, using the zone Shiprocket gave that pincode in past exports (the most common one where it changed).'],
    ['Shipped', 'Shipped = the courier\'s first in-transit scan after pickup. Median days are measured from scan times.'],
    ['Open orders', 'Newer groups are less complete: more parcels are still in transit. Use the same-age rows on the Summary tab to compare fairly.'],
    ['Courier names', 'Delhivery Air / Surface are one courier; Blue Dart variants are one; Xpressbees Air / Surface are shown as Xpressbees Surface (as in the Shiprocket report).']]
    .concat(rep.skipped.map((s) => ['Skipped', s]));
  notes.forEach((x, i) => { ns.getCell(i + 1, 1).value = x[0]; ns.getCell(i + 1, 1).font = { bold: true }; ns.getCell(i + 1, 2).value = x[1]; ns.getCell(i + 1, 2).alignment = { wrapText: true, vertical: 'top' }; });
  return wb;
}

module.exports = { build };
