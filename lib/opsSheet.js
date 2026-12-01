// Zenjeevani Daily Ops, the SAME tabs and columns as the Google Sheet (owner 2026-12-01: "same to same", sheet history copied in).
//   Delivery Dashboard  one row at 10 AM (MORNING_DELIVERY) and one at 8 PM (EOD_DELIVERY), the sheet's 42 columns.
//   Hourly Orders       one row every hour: orders since the previous row (Total, COD, Prepaid, Revenue).
//   Daily Dashboard     one row at 10 AM (MORNING) and 8 PM (EOD), the sheet's 26 columns.
//   AWB Cache           every tracked AWB (read straight from shipment_tracking, see lib/shipTrackDb.js).
// Owner's choice: same columns and the same meaning as the sheet, but EVERY parcel is checked (the sheet's 6-minute limit left 3,000-4,500 "Untracked")
// and the 1st attempt rate can never pass 100 percent (the sheet divided by the morning count and showed 146% and 257%).
// Differences from the Apps Script, on purpose:
//   - an attempt is a DAY with an "out for delivery" scan (the script counted scans, so two scans on one day were two attempts);
//   - 1st Att Del Rate = of the parcels that went out for the first time that day, the share delivered that day.
const { istDay } = require('./shipTrack');

const DELIVERY_HEADERS = ['Date', 'Report', 'COD OFD', 'Prepaid OFD', 'Total OFD', 'COD OFD 1st', 'COD OFD 2nd', 'COD OFD 3rd+', 'Prepaid OFD 1st', 'Prepaid OFD 2nd', 'Prepaid OFD 3rd+',
  'COD Delivered', 'Prepaid Delivered', 'Total Delivered', 'COD Del 1st', 'COD Del 2nd', 'COD Del 3rd+', 'Prepaid Del 1st', 'Prepaid Del 2nd', 'Prepaid Del 3rd+',
  'Combined Del 1st', 'Combined Del 2nd', 'Combined Del 3rd+', 'COD Active NDR', 'Prepaid Active NDR', 'Total Active NDR', 'COD Active RTO', 'Prepaid Active RTO', 'Total Active RTO',
  '1st Att Del Rate', 'COD OFD 0-2d', 'COD OFD 2-4d', 'COD OFD 4-8d', 'COD OFD 8-15d', 'COD OFD 15d+', 'Prepaid OFD 0-2d', 'Prepaid OFD 2-4d', 'Prepaid OFD 4-8d', 'Prepaid OFD 8-15d', 'Prepaid OFD 15d+',
  'Untracked', 'Skipped (Cached)'];
const DAILY_HEADERS = ['Date', 'Report', 'Orders Total', 'Prepaid', 'COD', 'COD Confirmed', 'COD Cancelled', 'COD Not Connected', 'COD Pending', 'COD Confirm %', 'COD Picked', 'All Picked',
  'COD OFD', 'COD OFD WA Sent', 'All OFD', 'COD Delivered', 'COD 1st Att Del', 'COD Multi Del', 'COD Failed', 'COD 1st Att Rate %', 'All Delivered',
  'COD OFD 0-2d', 'COD OFD 2-4d', 'COD OFD 4-8d', 'COD OFD 8-15d', 'COD OFD 15d+'];
const HOURLY_HEADERS = ['Timestamp', 'Total', 'COD', 'Prepaid', 'Revenue'];
const AWB_HEADERS = ['AWB', 'Order#', 'Payment', 'Status', 'Source', 'Pickup Date', 'Delivered Date', 'Last Checked'];

const blank = (v) => (v ? v : '');                    // the sheet writes '' for a zero in the delivered / NDR / RTO columns
const pct1 = (a, b) => (b ? (a * 100 / b).toFixed(1) + '%' : '');
const attempts = (r) => Math.max(1, (Array.isArray(r.ofd_days) ? r.ofd_days : []).length);
const att = (n) => (n <= 1 ? 0 : n === 2 ? 1 : 2);

// The sheet's pickup-age buckets: whole days from the report date (midnight) back to the pickup time.
function ageBuckets(list, day) {
  const b = { '0-2d': 0, '2-4d': 0, '4-8d': 0, '8-15d': 0, '15d+': 0 }, t = Date.parse(day + 'T00:00:00Z');
  for (const r of list) {
    const p = r.pickup_at ? new Date(r.pickup_at).getTime() + 19800000 : NaN;   // pickup as India wall-clock time, like the script's date string
    if (isNaN(p)) { b['15d+']++; continue; }
    const d = Math.floor((t - p) / 86400000);
    if (d <= 2) b['0-2d']++; else if (d <= 4) b['2-4d']++; else if (d <= 8) b['4-8d']++; else if (d <= 15) b['8-15d']++; else b['15d+']++;
  }
  return b;
}

// Everything both dashboards need, from the tracker rows (shipment_tracking) as they are at report time.
function snapshot(rows, day) {
  const s = { ofd: { cod: [], prepaid: [] }, del: { cod: [], prepaid: [] }, ndr: { cod: [], prepaid: [] }, rto: { cod: [], prepaid: [] }, picked: { cod: 0, prepaid: 0 },
    firstOut: { cod: 0, prepaid: 0 }, firstDel: { cod: 0, prepaid: 0 }, untracked: 0, skipped: 0 };
  for (const r of rows) {
    if (r.terminal && !(r.status === 'delivered' && istDay(r.delivered_at) === day)) { s.skipped++; continue; }
    if (!r.checked_at || r.found === false) { if (!r.terminal) s.untracked++; continue; }
    const k = r.is_cod ? 'cod' : 'prepaid', days = Array.isArray(r.ofd_days) ? r.ofd_days : [];
    if (istDay(r.pickup_at) === day) s.picked[k]++;
    if (r.status === 'out_for_delivery') s.ofd[k].push(r);
    if (r.status === 'delivered' && istDay(r.delivered_at) === day) s.del[k].push(r);
    if (r.status === 'ndr') s.ndr[k].push(r);
    if (r.status === 'rto_initiated' || r.status === 'rto_in_transit') s.rto[k].push(r);
    if (days[0] === day) { s.firstOut[k]++; if (r.status === 'delivered' && istDay(r.delivered_at) === day) s.firstDel[k]++; }
  }
  return s;
}
const split = (list) => { const o = [0, 0, 0]; for (const r of list) o[att(attempts(r))]++; return o; };

function deliveryRow(rows, day, type) {
  const s = snapshot(rows, day), eod = type === 'EOD_DELIVERY';
  const oc = split(s.ofd.cod), op = split(s.ofd.prepaid), dc = split(s.del.cod), dp = split(s.del.prepaid);
  const ac = ageBuckets(s.ofd.cod, day), ap = ageBuckets(s.ofd.prepaid, day);
  const D = (v) => (eod ? blank(v) : '');
  const rate = eod ? pct1(s.firstDel.cod + s.firstDel.prepaid, s.firstOut.cod + s.firstOut.prepaid) : '';
  return [day, type, s.ofd.cod.length, s.ofd.prepaid.length, s.ofd.cod.length + s.ofd.prepaid.length, oc[0], oc[1], oc[2], op[0], op[1], op[2],
    D(s.del.cod.length), D(s.del.prepaid.length), D(s.del.cod.length + s.del.prepaid.length), D(dc[0]), D(dc[1]), D(dc[2]), D(dp[0]), D(dp[1]), D(dp[2]),
    D(dc[0] + dp[0]), D(dc[1] + dp[1]), D(dc[2] + dp[2]),
    D(s.ndr.cod.length), D(s.ndr.prepaid.length), D(s.ndr.cod.length + s.ndr.prepaid.length), D(s.rto.cod.length), D(s.rto.prepaid.length), D(s.rto.cod.length + s.rto.prepaid.length),
    rate, ac['0-2d'], ac['2-4d'], ac['4-8d'], ac['8-15d'], ac['15d+'], ap['0-2d'], ap['2-4d'], ap['4-8d'], ap['8-15d'], ap['15d+'], s.untracked, s.skipped];
}

// orders: { total, prepaid, cod } of the orders day; conf: the CRM ledger for that day { leads, confirmed, cancelled, connected, not_confirmed }.
// MORNING row = yesterday's orders and their confirmation at 10 AM; EOD row = today's orders' confirmation at 8 PM (the sheet left the order counts blank on EOD).
function dailyRow(rows, day, type, orders, conf) {
  const s = snapshot(rows, day), eod = type === 'EOD';
  const dc = split(s.del.cod), ac = ageBuckets(s.ofd.cod, day), c = conf || {};
  const E = (v) => (eod ? v : '');
  return [day, type, eod ? '' : orders.total, eod ? '' : orders.prepaid, eod ? '' : orders.cod,
    c.leads ? c.confirmed : '', c.leads ? c.cancelled : '', c.leads ? Math.max(0, c.leads - c.connected) : '', c.leads ? c.not_confirmed : '', c.leads ? (c.confirmed * 100 / c.leads).toFixed(1) : '',
    E(s.picked.cod), E(s.picked.cod + s.picked.prepaid), s.ofd.cod.length, '', s.ofd.cod.length + s.ofd.prepaid.length,
    E(s.del.cod.length), E(dc[0]), E(dc[1] + dc[2]), E(s.ndr.cod.length), eod ? (s.firstOut.cod ? (s.firstDel.cod * 100 / s.firstOut.cod).toFixed(1) : '') : '', E(s.del.cod.length + s.del.prepaid.length),
    ac['0-2d'], ac['2-4d'], ac['4-8d'], ac['8-15d'], ac['15d+']];
}

async function ensureTables(db) {
  await db(`CREATE TABLE IF NOT EXISTS ops_sheet_rows (id BIGSERIAL PRIMARY KEY, tab TEXT NOT NULL, day DATE, report TEXT, ts TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    cells JSONB NOT NULL, source TEXT NOT NULL DEFAULT 'crm', created_at TIMESTAMPTZ DEFAULT NOW())`);
  await db(`CREATE UNIQUE INDEX IF NOT EXISTS idx_ops_sheet_once ON ops_sheet_rows (tab, day, report) WHERE source = 'crm' AND tab <> 'hourly'`);
  await db(`CREATE INDEX IF NOT EXISTS idx_ops_sheet_tab ON ops_sheet_rows (tab, ts)`);
}

// The rows the Google Sheet already had (lib/opsSheetHistory.json), copied in once.
async function importHistory(db, hist) {
  const have = await db(`SELECT COUNT(*)::int AS n FROM ops_sheet_rows WHERE source = 'sheet'`);
  if (have[0].n > 0) return { imported: 0 };
  const ins = [];
  for (const r of hist.delivery || []) ins.push(['delivery', r[0], r[1], r[0] + 'T' + (/MORNING/.test(r[1]) ? '10' : '20') + ':00:00+05:30', r]);
  for (const r of hist.daily || []) ins.push(['daily', r[0], r[1], r[0] + 'T' + (/MORNING/.test(r[1]) ? '10' : '20') + ':00:00+05:30', r]);
  for (const h of hist.hourly || []) ins.push(['hourly', h.ts.slice(0, 10), null, h.ts, [h.ts, h.total, h.cod, h.prepaid, h.revenue]]);
  for (let i = 0; i < ins.length; i += 200) {
    const part = ins.slice(i, i + 200);
    await db(`INSERT INTO ops_sheet_rows (tab, day, report, ts, cells, source) SELECT t, d::date, r, ts::timestamptz, c::jsonb, 'sheet'
      FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[]) AS x(t, d, r, ts, c)`,
      [part.map(p => p[0]), part.map(p => p[1]), part.map(p => p[2]), part.map(p => p[3]), part.map(p => JSON.stringify(p[4]))]);
  }
  return { imported: ins.length };
}

async function saveRow(db, tab, day, report, cells, ts) {
  const r = await db(`INSERT INTO ops_sheet_rows (tab, day, report, ts, cells, source) VALUES ($1, $2, $3, COALESCE($5::timestamptz, NOW()), $4, 'crm')
    ON CONFLICT DO NOTHING RETURNING id`, [tab, day, report, JSON.stringify(cells), ts || null]);
  return r.length > 0;
}

// Hourly Orders, like the script: orders created since the previous row (Shopify payment = COD or not, every order, revenue = order total).
async function hourlyRow(db, since, until) {
  const r = await db(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE UPPER(COALESCE(payment_method,'')) = 'COD')::int AS cod,
      COALESCE(SUM(total_price), 0)::float AS revenue FROM orders_master
    WHERE COALESCE(shopify_created_at, created_at) > $1 AND COALESCE(shopify_created_at, created_at) <= $2`, [since, until]);
  const x = r[0];
  return { total: x.total, cod: x.cod, prepaid: x.total - x.cod, revenue: Math.round(x.revenue * 100) / 100 };
}

async function rowsOf(db, tab, limit = 3000) {
  return db(`SELECT tab, day, report, ts, cells, source FROM ops_sheet_rows WHERE tab = $1 ORDER BY ts, id LIMIT $2`, [tab, limit]);
}

// AWB Cache tab, straight from the tracker table. q = AWB or order number; page of 200.
async function awbPage(db, q, page) {
  const p = Math.max(0, Number(page) || 0), like = q ? '%' + String(q).replace(/[%_#]/g, '').trim() + '%' : null;
  const where = like ? `WHERE awb ILIKE $1 OR order_name ILIKE $1` : '';
  const args = like ? [like] : [];
  const total = (await db(`SELECT COUNT(*)::int AS n FROM shipment_tracking ${where}`, args))[0].n;
  const rows = await db(`SELECT awb, order_name, is_cod, raw_status, status, found, source, pickup_at, delivered_at, checked_at FROM shipment_tracking ${where}
      ORDER BY placed_at DESC NULLS LAST, awb LIMIT 200 OFFSET ${p * 200}`, args);
  const ist = (d, withTime) => { if (!d) return ''; const s = new Date(new Date(d).getTime() + 19800000).toISOString(); return withTime ? s.slice(0, 10) + ' ' + s.slice(11, 19) : s.slice(0, 10); };
  return { total, page: p, rows: rows.map(r => [r.awb, String(r.order_name || '').replace(/^#/, ''), r.is_cod ? 'COD' : 'Prepaid',
    r.found === false ? 'not found' : String(r.raw_status || (r.checked_at ? r.status : 'new') || '').toLowerCase(), r.source || 'shiprocket',
    ist(r.pickup_at, true), r.status === 'delivered' ? ist(r.delivered_at, true) : '', ist(r.checked_at, false)]) };
}

module.exports = { DELIVERY_HEADERS, DAILY_HEADERS, HOURLY_HEADERS, AWB_HEADERS, deliveryRow, dailyRow, snapshot, ageBuckets, ensureTables, importHistory, saveRow, hourlyRow, rowsOf, awbPage };
