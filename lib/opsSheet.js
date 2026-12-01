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
function snapshot(rows, day, withList) {
  const s = { ofd: { cod: [], prepaid: [] }, del: { cod: [], prepaid: [] }, ndr: { cod: [], prepaid: [] }, rto: { cod: [], prepaid: [] }, picked: { cod: 0, prepaid: 0 },
    firstOut: { cod: 0, prepaid: 0 }, firstDel: { cod: 0, prepaid: 0 }, untracked: 0, skipped: 0,
    out: { cod: [0, 0, 0], prepaid: [0, 0, 0] }, outDel: { cod: [0, 0, 0], prepaid: [0, 0, 0] }, list: withList ? [] : null };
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
    // Attempt rates (owner 2026-12-01): every parcel that WENT OUT today on its 1st / 2nd / 3rd+ attempt (delivered or not), and how many of them were delivered today.
    const i = days.indexOf(day);
    if (i >= 0) { const a = att(i + 1); s.out[k][a]++; if (r.status === 'delivered' && istDay(r.delivered_at) === day) s.outDel[k][a]++;
      if (s.list) s.list.push({ awb: r.awb, pay: k, attempt: i + 1, delivered: r.status === 'delivered' && istDay(r.delivered_at) === day, status_then: r.status }); }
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
    rate, ac['0-2d'], ac['2-4d'], ac['4-8d'], ac['8-15d'], ac['15d+'], ap['0-2d'], ap['2-4d'], ap['4-8d'], ap['8-15d'], ap['15d+'], s.untracked, s.skipped]
    .concat(eod ? [{ out: s.out, del: s.outDel }] : []);   // cell 42 (not shown as is): the attempt counts behind the % columns, see deliveryView()
}

// The Delivery Dashboard as shown: the sheet's 42 columns, with a % column right after each Delivered column (owner 2026-12-01: "percentages beside their columns").
// % = delivered today ÷ went out today, for that attempt (cell text "81.8% (90/110)" so anyone can check it). Morning rows and old sheet rows have no % (blank).
const PCT_AFTER = { 'COD Delivered': ['cod', null], 'Prepaid Delivered': ['prepaid', null], 'Total Delivered': ['all', null],
  'COD Del 1st': ['cod', 0], 'COD Del 2nd': ['cod', 1], 'COD Del 3rd+': ['cod', 2], 'Prepaid Del 1st': ['prepaid', 0], 'Prepaid Del 2nd': ['prepaid', 1], 'Prepaid Del 3rd+': ['prepaid', 2],
  'Combined Del 1st': ['all', 0], 'Combined Del 2nd': ['all', 1], 'Combined Del 3rd+': ['all', 2] };
// Each Delivered column becomes three side by side (owner 2026-12-01: "where does 397 come from"): Went Out | Delivered | Del %.
// Went Out = every parcel with an "out for delivery" scan that day on that attempt, delivered or not. Del % = Delivered / Went Out.
// The sheet's OFD columns only count parcels STILL out at report time, so they are labelled "(still out)".
const wentOut = (h) => h === 'Total Delivered' ? 'Total Went Out' : h.replace(' Delivered', ' Went Out').replace(' Del ', ' Went Out ');
const DELIVERY_VIEW_HEADERS = [].concat(...DELIVERY_HEADERS.map((h, j) => PCT_AFTER[h] ? [wentOut(h), h, h.replace('Delivered', 'Del') + ' %']
  : j >= 2 && j <= 10 ? [h + ' (still out)'] : [h]));
function deliveryView(cells) {
  const x = cells && cells[42] && typeof cells[42] === 'object' ? cells[42] : null, out = [];
  const get = (o, k, a) => { const v = k === 'all' ? [0, 1, 2].map(i => o.cod[i] + o.prepaid[i]) : o[k]; return a == null ? v[0] + v[1] + v[2] : v[a]; };
  DELIVERY_HEADERS.forEach((h, j) => {
    const v = cells[j] == null ? '' : cells[j];
    if (!PCT_AFTER[h]) { out.push(v); return; }
    const [k, a] = PCT_AFTER[h];
    if (!x) { out.push('', v, ''); return; }
    const d = get(x.del, k, a), o = get(x.out, k, a);
    out.push(o, v, o ? (d * 100 / o).toFixed(1) + '%' : '');
  });
  return out;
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
  await db(`CREATE UNIQUE INDEX IF NOT EXISTS idx_ops_sheet_once_all ON ops_sheet_rows (tab, day, report) WHERE source <> 'sheet' AND tab <> 'hourly'`);
  await db(`CREATE UNIQUE INDEX IF NOT EXISTS idx_ops_sheet_hour ON ops_sheet_rows (ts) WHERE source = 'crm' AND tab = 'hourly'`);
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

async function saveRow(db, tab, day, report, cells, ts, source) {
  const r = await db(`INSERT INTO ops_sheet_rows (tab, day, report, ts, cells, source) VALUES ($1, $2, $3, COALESCE($5::timestamptz, NOW()), $4, COALESCE($6, 'crm'))
    ON CONFLICT DO NOTHING RETURNING id`, [tab, day, report, JSON.stringify(cells), ts || null, source || null]);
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


// ---- Every day from 19 Nov (owner 2026-12-01: "I need to see it for every day"). A past day's 10 AM / 8 PM row is REBUILT from each parcel's
// scan history: the parcel's status at that time = its last scan before it (delivered if it was delivered by then). Stored with source 'rebuilt'.
const START_DAY = '2026-11-19';
const TERMINAL_AT = new Set(['delivered', 'rto_delivered', 'lost', 'damaged', 'courier_cancelled']);
// One tracker row as it was at cutMs. r.tl = [[iso, status], ...] (the scans that have a status), from timelineRows().
function asOf(r, cutMs) {
  const day = istDay(new Date(cutMs));
  if (r.placed_at && new Date(r.placed_at).getTime() > cutMs) return null;                 // the order did not exist yet
  const del = !!(r.delivered_at && new Date(r.delivered_at).getTime() <= cutMs);
  let status = null;
  if (del) status = 'delivered';
  else for (const [at, st] of (r.tl || [])) { if (Date.parse(at) <= cutMs && st && st !== 'delivered') status = st; }
  if (!status) status = 'pending';
  const ofd = (Array.isArray(r.ofd_days) ? r.ofd_days : []).filter(d => d <= day);
  const pick = r.pickup_at && new Date(r.pickup_at).getTime() <= cutMs ? r.pickup_at : null;
  return { awb: r.awb, is_cod: r.is_cod, found: r.found, checked_at: r.checked_at, status, ofd_days: ofd, delivered_at: del ? r.delivered_at : null, pickup_at: pick,
    terminal: TERMINAL_AT.has(status) };
}
async function timelineRows(db, fromDay) {
  return db(`SELECT awb, is_cod, found, checked_at, status, pickup_at, delivered_at, ofd_days, placed_at,
      COALESCE((SELECT jsonb_agg(jsonb_build_array(e->>'at', e->>'status')) FROM jsonb_array_elements(COALESCE(events, '[]'::jsonb)) e WHERE e->>'status' IS NOT NULL), '[]'::jsonb) AS tl
    FROM shipment_tracking WHERE placed_at > ($1::date - interval '40 days')`, [fromDay]);
}
const cutOf = (day, hour) => Date.parse(day + 'T' + String(hour).padStart(2, '0') + ':00:00+05:30');
function rowsAt(all, day, hour) {
  const cut = cutOf(day, hour), lo = Date.parse(day + 'T00:00:00+05:30') - 40 * 86400e3, out = [];
  for (const r of all) { if (r.placed_at && new Date(r.placed_at).getTime() <= lo) continue; const x = asOf(r, cut); if (x) out.push(x); }
  return out;
}
const daysBetween = (a, b) => { const o = []; for (let t = Date.parse(a + 'T00:00:00Z'); t <= Date.parse(b + 'T00:00:00Z'); t += 86400e3) o.push(new Date(t).toISOString().slice(0, 10)); return o; };
const prevDay = (d) => new Date(Date.parse(d + 'T00:00:00Z') - 86400e3).toISOString().slice(0, 10);

// Makes every missing 10 AM / 8 PM row from START_DAY up to now (a slot that passed with no row, for any reason, is rebuilt).
// ordersOf(day) -> { total, cod, prepaid }; ledgerOf(day) -> CRM ledger day or null.
async function backfill(db, now, ordersOf, ledgerOf) {
  const today = istDay(now), nowMs = now.getTime();
  // Rebuilt 8 PM rows made before the % columns existed have no attempt counts: drop them so they are rebuilt with them (they come from the scans, nothing is lost).
  await db(`DELETE FROM ops_sheet_rows WHERE tab = 'delivery' AND source = 'rebuilt' AND report = 'EOD_DELIVERY' AND jsonb_array_length(cells) = 42`);
  const have = new Set((await db(`SELECT tab || '|' || day::text || '|' || report AS k FROM ops_sheet_rows WHERE source <> 'sheet' AND tab IN ('delivery', 'daily') AND day >= $1::date`, [START_DAY])).map(r => r.k));
  const want = [];
  for (const day of daysBetween(START_DAY, today)) {
    for (const [hour, dType, slot] of [[10, 'MORNING_DELIVERY', 'MORNING'], [20, 'EOD_DELIVERY', 'EOD']]) {
      if (cutOf(day, hour) + (day === today ? 2 * 3600e3 : 0) > nowMs) continue;          // today: the live job makes it; rebuilt only if 2 hours late
      if (!have.has('delivery|' + day + '|' + dType)) want.push(['delivery', day, dType, hour]);
      if (!have.has('daily|' + day + '|' + slot)) want.push(['daily', day, slot, hour]);
    }
  }
  if (!want.length) return { made: 0 };
  const all = await timelineRows(db, START_DAY);
  let made = 0;
  for (const [tab, day, report, hour] of want) {
    const rows = rowsAt(all, day, hour);
    const oDay = report === 'MORNING' ? prevDay(day) : day;
    const cells = tab === 'delivery' ? deliveryRow(rows, day, report) : dailyRow(rows, day, report, await ordersOf(oDay), await ledgerOf(oDay));
    if (await saveRow(db, tab, day, report, cells, new Date(cutOf(day, hour)).toISOString(), 'rebuilt')) made++;
  }
  return { made };
}

// Hourly Orders, every clock hour (India time) from START_DAY: Timestamp = the end of the hour, the numbers = orders placed in the hour before it
// (like the sheet's "orders since the last run"). Fills every finished hour that has no row yet.
async function fillHours(db, now) {
  await db(`DELETE FROM ops_sheet_rows WHERE tab = 'hourly' AND source = 'crm' AND to_char(ts AT TIME ZONE 'Asia/Kolkata', 'MI:SS') <> '00:00'`);
  const last = (await db(`SELECT MAX(ts) AS ts FROM ops_sheet_rows WHERE tab = 'hourly' AND source = 'crm'`))[0].ts;
  const from = last ? new Date(last) : new Date(Date.parse(START_DAY + 'T00:00:00+05:30'));
  const endIst = new Date(Math.floor((now.getTime() + 19800000) / 3600e3) * 3600e3 - 19800000);   // the last full India clock hour
  if (endIst <= from) return { made: 0 };
  const rows = await db(`SELECT to_char(date_trunc('hour', (COALESCE(shopify_created_at, created_at) AT TIME ZONE 'Asia/Kolkata')), 'YYYY-MM-DD"T"HH24') AS h, COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE UPPER(COALESCE(payment_method,'')) = 'COD')::int AS cod, COALESCE(SUM(total_price), 0)::float AS revenue
    FROM orders_master WHERE COALESCE(shopify_created_at, created_at) >= $1 AND COALESCE(shopify_created_at, created_at) < $2 GROUP BY 1`, [from, endIst]);
  const by = new Map(rows.map(r => [r.h, r]));
  const ins = [];
  for (let t = from.getTime(); t < endIst.getTime(); t += 3600e3) {
    const key = new Date(t + 19800000).toISOString().slice(0, 13), x = by.get(key) || { total: 0, cod: 0, revenue: 0 };
    const end = new Date(t + 3600e3);
    ins.push([istDay(new Date(t)), end.toISOString(), JSON.stringify([end.toISOString(), x.total, x.cod, x.total - x.cod, Math.round(x.revenue * 100) / 100])]);
  }
  for (let i = 0; i < ins.length; i += 300) {
    const p = ins.slice(i, i + 300);
    await db(`INSERT INTO ops_sheet_rows (tab, day, report, ts, cells, source) SELECT 'hourly', d::date, NULL, ts::timestamptz, c::jsonb, 'crm'
      FROM unnest($1::text[], $2::text[], $3::text[]) AS x(d, ts, c) ON CONFLICT DO NOTHING`, [p.map(r => r[0]), p.map(r => r[1]), p.map(r => r[2])]);
  }
  return { made: ins.length };
}

async function rowsOf(db, tab, opt = {}) {
  const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
  const from = ok(opt.from) ? opt.from : START_DAY, to = ok(opt.to) ? opt.to : '2999-12-31';
  return db(`SELECT tab, day, report, ts, cells, source FROM ops_sheet_rows WHERE tab = $1 AND day BETWEEN $2::date AND $3::date ${opt.old ? '' : "AND source <> 'sheet'"}
    ORDER BY ts, id LIMIT 6000`, [tab, from, to]);
}

module.exports = { DELIVERY_VIEW_HEADERS, deliveryView, START_DAY, asOf, rowsAt, backfill, fillHours, timelineRows, DELIVERY_HEADERS, DAILY_HEADERS, HOURLY_HEADERS, AWB_HEADERS, deliveryRow, dailyRow, snapshot, ageBuckets, ensureTables, importHistory, saveRow, hourlyRow, rowsOf, awbPage };

// The AWBs behind a count (owner 2026-12-01: "where does 397 come from"): every parcel that went out on `day` as it stood at 8 PM (or now, for today).
async function drill(db, day, now = new Date()) {
  const all = await timelineRows(db, day);
  const cut = Math.min(cutOf(day, 20), now.getTime());
  const rows = [];
  const lo = Date.parse(day + 'T00:00:00+05:30') - 40 * 86400e3;
  for (const r of all) { if (r.placed_at && new Date(r.placed_at).getTime() <= lo) continue; const x = asOf(r, cut); if (x) rows.push(x); }
  const s = snapshot(rows, day, true);
  return { day, as_of: new Date(cut).toISOString(), list: s.list };
}
module.exports.drill = drill;
