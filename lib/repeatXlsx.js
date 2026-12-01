// Excel file of the repeat-calling report (owner 2026-11-30). Three sheets: Summary (numbers), Customers (one row per customer: outcome, why, notes), Calls (every call).
// Pure: takes what lib/repeatDb.js returns, gives back an ExcelJS workbook. No database here.
const rq = require('./repeatQueue');

function build(ExcelJS, { from, to, rep, cust, calls }) {
  const label = (k) => (rq.BY_KEY[k] || {}).label || k, why = (k) => (rq.REASON_BY_KEY[k] || {}).label || '';
  const at = (t) => new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const wb = new ExcelJS.Workbook(); wb.creator = 'Jaadu Diet CRM';
  const head = (ws) => { const h = ws.getRow(1); h.font = { bold: true, color: { argb: 'FFFFFFFF' } }; h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F6B3A' } }; ws.views = [{ state: 'frozen', ySplit: 1 }]; };
  const s = rep.story, ws1 = wb.addWorksheet('Summary');
  ws1.addRow(['Repeat calling report', from === to ? from : `${from} to ${to}`]); ws1.getRow(1).font = { bold: true, size: 13 };
  ws1.addRow([]); ws1.addRow(['Customers contacted', s.contacted]); ws1.addRow(['Customers connected (spoke to Aman)', s.connected]); ws1.addRow(['Customers not connected', s.not_connected]);
  for (const k of ['interested', 'p2p', 'wfc', 'call_back', 'not_interested', 'sale_done']) ws1.addRow([label(k) + ' (customers, last outcome)', s.outcomes[k] || 0]);
  ws1.addRow([]); ws1.addRow(['Why customers are not interested']); ws1.getRow(ws1.rowCount).font = { bold: true };
  s.reasons.forEach(x => ws1.addRow([x.label, x.n]));
  ws1.addRow([]); ws1.addRow(['Day', 'Calls', 'Connected', 'Connectivity %', 'Interested', 'P2P', 'WFC', 'Call back', 'Not interested', 'Sales claimed', 'Sales verified', 'DNP', 'Switched off', 'Not reachable']).font = { bold: true };
  const dline = (d, n) => ws1.addRow([n, d.calls, d.connected, d.connectivity_pct == null ? '' : d.connectivity_pct, d.interested, d.p2p, d.wfc, d.call_back, d.not_interested, d.sales_claimed, d.sales_verified == null ? '' : d.sales_verified, d.dnp, d.sw_off, d.not_reachable]);
  rep.days.forEach(d => dline(d, d.day)); if (rep.days.length > 1) dline(rep.totals, 'All these days').font = { bold: true };
  ws1.getColumn(1).width = 46; for (let i = 2; i <= 14; i++) ws1.getColumn(i).width = 14;
  const ws2 = wb.addWorksheet('Customers'); ws2.addRow(['Customer', 'Phone', 'Month of first purchase', 'Last outcome', 'Why (not interested)', 'Last note', 'Agent', 'Last call', 'Calls in these dates', 'Sale order no', 'All notes (newest first)']); head(ws2);
  cust.forEach(c => ws2.addRow([c.name, c.phone10, c.acq_month, label(c.disposition), why(c.reason), c.notes || '', c.agent || '', at(c.called_at), c.calls_in_dates, c.order_no || '', c.all_notes || '']));
  [24, 14, 14, 24, 30, 50, 14, 20, 12, 14, 70].forEach((w, i) => { ws2.getColumn(i + 1).width = w; });
  const ws3 = wb.addWorksheet('Calls'); ws3.addRow(['Time', 'Agent', 'Customer', 'Phone', 'Month of first purchase', 'Outcome', 'Why (not interested)', 'Note', 'Order no']); head(ws3);
  calls.forEach(c => ws3.addRow([at(c.called_at), c.agent || '', c.name, c.phone10, c.acq_month, label(c.disposition), why(c.reason), c.notes || '', c.order_no || '']));
  [20, 14, 24, 14, 14, 24, 30, 60, 14].forEach((w, i) => { ws3.getColumn(i + 1).width = w; });
  return wb;
}
module.exports = { build };
