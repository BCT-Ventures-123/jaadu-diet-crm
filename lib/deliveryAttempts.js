// Delivery Attempts report (owner 2026-12-02): the "Delivery Attempts" tab of the RTO analysis sheet, built from the shipment tracker (shipment_tracking joined to orders_master).
// Orders are grouped by the day they were PLACED (India time): one row per day, plus any number of free date groups (any from-to, they may overlap or leave gaps).
// Pure functions (no database, no network): lib/deliveryAttemptsDb.js loads the rows, lib/deliveryAttemptsXlsx.js writes the Excel.
//   Delivered = status delivered, split by attempt (1st / 2nd / 3+).   RTO = rto initiated / in transit / delivered, split by the attempt it was triggered after.
//   Other = every other shipment that has an AWB (in transit, out for delivery, NDR open, lost, not checked yet ...).
//   An attempt = a day with an "out for delivery" scan (lib/shipTrack.js).
const IST = 19800000, D = 86400000;
const pinZone = require('./pinZone.json');                // pincode -> Shiprocket zone, learned from past Shiprocket exports (the tracker itself has no zone)
const istDay = (t) => (t == null || isNaN(new Date(t).getTime()) ? '' : new Date(new Date(t).getTime() + IST).toISOString().slice(0, 10));
const RTO = new Set(['rto_initiated', 'rto_in_transit', 'rto_delivered']);
const MAX_GROUPS = 40;

function normCourier(c) {
  c = String(c || '').trim();
  if (!c) return 'Unknown';
  if (/delhivery/i.test(c)) return 'Delhivery';
  if (/blue ?dart/i.test(c)) return 'Blue Dart';
  if (/xpress/i.test(c)) return 'Xpressbees Surface';     // the same name the Shiprocket report uses for Xpressbees Air / Surface
  return c;
}
const ms = (v) => { const t = v ? new Date(v).getTime() : NaN; return isNaN(t) ? null : t; };

function prep(r) {
  const ofd = Array.isArray(r.ofd_days) ? r.ofd_days : [];
  const pin = String(r.shipping_zip || '').replace(/\D/g, '').slice(0, 6);
  return { awb: r.awb, cod: !!r.is_cod, placed: ms(r.placed_at), day: istDay(r.placed_at), status: r.found === false || !r.status ? 'unknown' : r.status, checked: !!r.checked_at && r.found !== false,
    att: ofd.length, courier: normCourier(r.courier || r.courier_name), pin, state: String(r.shipping_province || '').trim() || '?', zone: pinZone[pin] || '',
    pickup: ms(r.pickup_at), shipped: ms(r.shipped_at), ofd: ms(r.first_ofd_at), delivered: ms(r.delivered_at), reason: r.ndr_reason ? String(r.ndr_reason).trim() : null };
}
const cls = (x) => (x.status === 'delivered' ? 'D' : RTO.has(x.status) ? 'R' : 'O');
const bucket = (a) => (a <= 1 ? 0 : a === 2 ? 1 : 2);
const isF = (x) => x.status === 'delivered' && x.att <= 1;
const rate = (a) => (a.length ? a.filter(isF).length / a.length : null);

// One block of the sheet: Total, Delivered / RTO split by attempt, Other.
function calc(list) {
  const o = { tot: list.length, D: [0, 0, 0], R: [0, 0, 0], O: 0 };
  for (const x of list) { const c = cls(x); if (c === 'D') o.D[bucket(x.att)]++; else if (c === 'R') o.R[bucket(x.att)]++; else o.O++; }
  return o;
}
const sum3 = (a) => a[0] + a[1] + a[2];
// The 15 cells of one day / group row (same order in the page and in the Excel).
const ROW_HEAD = ['Total Orders', 'Delivered', 'Delivered %', '1st-attempt delivered %', 'Del 1st', 'Del 2nd', 'Del 3+', 'RTO', 'RTO %', 'RTO after 1st', 'RTO after 2nd', 'RTO after 3+', 'Other', 'Other %'];
function rowCells(c) {
  const t = c.tot, d = sum3(c.D), r = sum3(c.R), p = (v) => (t ? v / t : 0);
  return [t, d, p(d), p(c.D[0]), c.D[0], c.D[1], c.D[2], r, p(r), c.R[0], c.R[1], c.R[2], c.O, p(c.O)];
}
function merge(a, b) { return { tot: a.tot + b.tot, D: a.D.map((v, i) => v + b.D[i]), R: a.R.map((v, i) => v + b.R[i]), O: a.O + b.O }; }

// ---------- COD analysis tables: generic { id, title, note, head, rows, fmt } so the page and the Excel draw the same thing. fmt: n = whole number, p = percent, d = 2 decimals, '' = text.
const outc = (a) => { const f = a.filter(isF).length, l = a.filter((x) => x.status === 'delivered' && x.att > 1).length, r = a.filter((x) => RTO.has(x.status)).length; return { n: a.length, f, l, r, o: a.length - f - l - r }; };
const SEGH = ['Segment', 'Orders', 'Share of orders', '1st-attempt delivered %', 'Delivered later %', 'RTO %', 'Open / other %'], SEGF = ['', 'n', 'p', 'p', 'p', 'p', 'p'];
function segRows(list, keyf, minN, topN) {
  const m = {}; list.forEach((x) => { const g = keyf(x) || '?'; (m[g] = m[g] || []).push(x); });
  return Object.entries(m).filter(([, v]) => v.length >= minN).map(([g, v]) => { const o = outc(v); return [g, o.n, o.n / list.length, o.f / o.n, o.l / o.n, o.r / o.n, o.o / o.n]; }).sort((a, b) => b[1] - a[1]).slice(0, topN);
}
const med = (a) => { a = a.filter((v) => v != null && isFinite(v)).sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };
const avg = (a) => { a = a.filter((v) => v != null && isFinite(v)); return a.length ? a.reduce((s, v) => s + v, 0) / a.length : null; };
const dd = (a, b) => (a != null && b != null && b >= a ? (b - a) / D : null);
const STAGE = { pickup: (x) => dd(x.placed, x.pickup), pship: (x) => dd(x.pickup, x.shipped), sofd: (x) => dd(x.shipped, x.ofd), sdel: (x) => dd(x.shipped, x.delivered), odel: (x) => dd(x.placed, x.delivered) };
function buckets(list, f, edges) {
  const lab = (v) => { for (let i = 0; i < edges.length; i++) if (v < edges[i]) return i; return edges.length; };
  const names = []; for (let i = 0; i <= edges.length; i++) names.push(i === 0 ? '< ' + edges[0] + ' d' : i === edges.length ? edges[i - 1] + '+ d' : edges[i - 1] + ' to ' + edges[i] + ' d');
  const m = names.map(() => []); for (const x of list) { const v = f(x); if (v == null || !isFinite(v)) continue; m[lab(v)].push(x); }
  return names.map((n, i) => [n, m[i].length, list.length ? m[i].length / list.length : 0, m[i].length ? rate(m[i]) : null]);
}
const BH = ['Bucket', 'Orders', 'Share of orders', '1st-attempt delivered %'], BF = ['', 'n', 'p', 'p'];
const WD = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function analysis(C) {
  if (!C.length) return [];
  const o = outc(C), T = [];
  const add = (id, title, note, head, rows, fmt) => T.push({ id, title, note: note || '', head, rows, fmt });
  add('outcome', 'Outcome of COD orders', '1st-attempt delivered % = delivered on the 1st attempt / all COD orders with an AWB (same as the Delivery Attempts report).', ['Outcome', 'Orders', 'Share'],
    [['COD orders with an AWB', o.n, 1], ['Delivered on 1st attempt', o.f, o.f / o.n], ['Delivered on 2nd+ attempt', o.l, o.l / o.n], ['RTO (back or returning)', o.r, o.r / o.n], ['Still in transit / other', o.o, o.o / o.n]], ['', 'n', 'p']);
  add('zone', '1a. Zone-wise', 'Zone comes from the pincode (learned from past Shiprocket exports). a = same city ... d = rest of India, e = special.', ['Zone'].concat(SEGH.slice(1)), segRows(C, (x) => (x.zone ? x.zone.replace('z_', '').toUpperCase() : 'Unknown'), 15, 10), SEGF);
  add('state', '1b. State-wise (top 15 by orders)', '', SEGH, segRows(C, (x) => x.state, 15, 15), SEGF);
  const pm = {}; C.forEach((x) => { if (x.pin) (pm[x.pin] = pm[x.pin] || []).push(x); });
  add('pin', '1c. Pincodes with the most failed 1st attempts (8+ orders)', 'Failed = not delivered on the 1st attempt (delivered later, RTO or still open).', ['Pincode', 'State', 'Orders', '1st-att delivered', 'Not 1st-att', '1st-attempt delivered %'],
    Object.entries(pm).filter(([, v]) => v.length >= 8).map(([pin, v]) => { const f = v.filter(isF).length; return [pin, v[0].state, v.length, f, v.length - f, f / v.length]; }).sort((x, y) => y[4] - x[4]).slice(0, 15), ['', '', 'n', 'n', 'n', 'p']);
  add('courier', '2a. Delivery partner', 'Delhivery Air / Surface are one courier here; Xpressbees Air / Surface are one courier.', ['Courier'].concat(SEGH.slice(1)), segRows(C, (x) => x.courier, 1, 8), SEGF);
  const cm = {}; C.forEach((x) => (cm[x.courier] = cm[x.courier] || []).push(x));
  add('speed', '2b. Delivery partner speed (median days)', 'Pickup to shipped = courier first-scan delay. Shipped to 1st OFD = transit. Shipped to delivered = delivered parcels only.', ['Courier', 'Orders', 'Pickup->shipped', 'Shipped->1st OFD', 'Shipped->delivered'],
    Object.entries(cm).filter(([, v]) => v.length >= 30).sort((x, y) => y[1].length - x[1].length).map(([c, v]) => [c, v.length, med(v.map(STAGE.pship)), med(v.map(STAGE.sofd)), med(v.map(STAGE.sdel))]), ['', 'n', 'd', 'd', 'd']);
  const rm = {}; C.filter((x) => !isF(x)).forEach((x) => { const k = x.reason || 'No NDR reason (went straight to RTO / open / lost)'; rm[k] = (rm[k] || 0) + 1; });
  add('reason', '2c. Why the 1st attempt failed (courier NDR reason, top 8)', '% is out of all COD orders of the group.', ['Reason', 'Orders', '% of COD orders'], Object.entries(rm).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([k, v]) => [k, v, v / C.length]), ['', 'n', 'p']);
  add('timing', '3. Pipeline timing (days)', 'Order -> pickup -> shipped -> delivered. Shipped = the courier\'s first in-transit scan.', ['Step', 'Median days', 'Average days'],
    [['3a Order -> picked up', STAGE.pickup], ['3b Picked up -> shipped', STAGE.pship], ['3c Shipped -> 1st out-for-delivery', STAGE.sofd], ['3c Shipped -> delivered (delivered only)', STAGE.sdel], ['4 Order -> delivered (delivered only)', STAGE.odel]]
      .map(([n, f]) => { const v = C.map(f); return [n, med(v), avg(v)]; }), ['', 'd', 'd']);
  add('b3a', '3a. Order -> pickup vs 1st-attempt delivery', '', BH, buckets(C, STAGE.pickup, [1, 2, 3, 4]), BF);
  add('b3b', '3b. Pickup -> shipped vs 1st-attempt delivery', '', BH, buckets(C, STAGE.pship, [0.5, 1, 2]), BF);
  add('b3c', '3c. Shipped -> 1st out-for-delivery vs 1st-attempt delivery', '', BH, buckets(C, STAGE.sofd, [2, 3, 4, 6]), BF);
  add('b4a', '4a. Order -> delivery (delivered orders): share that were 1st attempt', 'Orders with no delivery date yet are not in this table.', BH, buckets(C, STAGE.odel, [3, 4, 5, 6, 8]), BF);
  const wk = (x) => new Date(x.placed + IST).getUTCDay();
  add('weekday', '4b. By weekday the order was placed', '', ['Weekday', 'Orders', 'Share of orders', '1st-attempt delivered %'], WD.map((n, w) => { const v = C.filter((x) => wk(x) === w); return [n, v.length, v.length / C.length, rate(v)]; }), ['', 'n', 'p', 'p']);
  return T;
}

// ---------- the comparison across groups (first tab of the Excel, top of the page)
function summary(groups, now) {
  const H = ['Measure'].concat(groups.map((g) => g.label));
  const col = (f) => groups.map(f);
  const same = (N) => (g) => { const a = g.codList.filter((x) => x.placed + N * D <= now); return a.length ? a.filter((x) => isF(x) && x.delivered != null && x.delivered - x.placed <= N * D).length / a.length : null; };
  const rows = [['COD orders with an AWB'].concat(col((g) => g.o.n)), ['Delivered on 1st attempt %'].concat(col((g) => (g.o.n ? g.o.f / g.o.n : null))), ['Delivered on 2nd+ attempt %'].concat(col((g) => (g.o.n ? g.o.l / g.o.n : null))),
    ['RTO % (back or returning)'].concat(col((g) => (g.o.n ? g.o.r / g.o.n : null))), ['Still open / in transit %'].concat(col((g) => (g.o.n ? g.o.o / g.o.n : null))),
    ['1st-attempt delivered within 5 days of order % (same-age check)'].concat(col(same(5))), ['1st-attempt delivered within 7 days of order % (same-age check)'].concat(col(same(7)))];
  const fmt = ['', ...groups.map(() => 'p')], fmtN = ['', ...groups.map(() => 'n')];
  const T = [{ id: 'sum-out', title: 'COD outcome by group', note: 'Newer groups are less complete: their parcels have had less time, so more are still open. The same-age rows compare groups fairly.', head: H, rows, fmt: null, rowFmt: [fmtN, fmt, fmt, fmt, fmt, fmt, fmt] }];
  const m4 = (f) => col((g) => med(g.codList.map(f)));
  T.push({ id: 'sum-time', title: 'Pipeline timing, median days (COD)', note: '', head: H, fmt: ['', ...groups.map(() => 'd')],
    rows: [['Order -> picked up'].concat(m4(STAGE.pickup)), ['Picked up -> shipped'].concat(m4(STAGE.pship)), ['Shipped -> 1st out-for-delivery'].concat(m4(STAGE.sofd)), ['Shipped -> delivered (delivered only)'].concat(m4(STAGE.sdel)), ['Order -> delivered (delivered only)'].concat(m4(STAGE.odel))] });
  const cs = {}; groups.forEach((g) => g.codList.forEach((x) => { cs[x.courier] = (cs[x.courier] || 0) + 1; }));
  const cRows = []; Object.entries(cs).sort((a, b) => b[1] - a[1]).slice(0, 4).forEach(([c]) => { cRows.push([c + ' — share of COD orders'].concat(col((g) => (g.codList.length ? g.codList.filter((x) => x.courier === c).length / g.codList.length : null)))); cRows.push([c + ' — 1st-attempt delivered %'].concat(col((g) => rate(g.codList.filter((x) => x.courier === c))))); });
  T.push({ id: 'sum-courier', title: 'Courier mix and 1st-attempt delivered %', note: '', head: H, fmt: ['', ...groups.map(() => 'p')], rows: cRows });
  const zRows = []; for (const z of ['z_a', 'z_b', 'z_c', 'z_d', 'z_e']) zRows.push(['Zone ' + z.slice(2).toUpperCase() + ' — 1st-attempt delivered %'].concat(col((g) => rate(g.codList.filter((x) => x.zone === z)))));
  T.push({ id: 'sum-zone', title: 'Zone-wise 1st-attempt delivered %', note: '', head: H, fmt: ['', ...groups.map(() => 'p')], rows: zRows });
  const wk = (x) => new Date(x.placed + IST).getUTCDay();
  T.push({ id: 'sum-wd', title: 'Weekday placed', note: '', head: H, fmt: ['', ...groups.map(() => 'p')],
    rows: [['Fri-Sat-Mon orders — 1st-attempt delivered %'].concat(col((g) => rate(g.codList.filter((x) => [5, 6, 1].includes(wk(x)))))), ['Tue-Wed-Thu orders — 1st-attempt delivered %'].concat(col((g) => rate(g.codList.filter((x) => [2, 3, 4].includes(wk(x))))))] });
  return T;
}

const isDay = (s) => { s = String(s || ''); const t = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(s + 'T00:00:00Z') : NaN; return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === s; };   // 31 Feb is not a day
// Groups come from the user: clean them (bad ones are dropped with a reason, nothing crashes). [{ label, from, to }]
function cleanGroups(raw) {
  const out = [], skipped = [];
  (Array.isArray(raw) ? raw : []).slice(0, MAX_GROUPS).forEach((g, i) => {
    const from = String(g && g.from || '').slice(0, 10), to = String(g && g.to || '').slice(0, 10);
    if (!isDay(from) || !isDay(to)) { skipped.push('Group ' + (i + 1) + ': pick both dates'); return; }
    if (from > to) { skipped.push('Group ' + (i + 1) + ': "from" is after "to"'); return; }
    const label = String(g.label || '').trim().slice(0, 40) || (from === to ? from : from + ' to ' + to);
    out.push({ label, from, to });
  });
  if (Array.isArray(raw) && raw.length > MAX_GROUPS) skipped.push('Only the first ' + MAX_GROUPS + ' groups are used');
  return { groups: out, skipped };
}
function eachDay(from, to) {
  const out = []; if (!isDay(from) || !isDay(to) || from > to) return out;
  for (let t = Date.parse(from + 'T00:00:00Z'), end = Date.parse(to + 'T00:00:00Z'), n = 0; t <= end && n < 400; t += D, n++) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

// rows: shipment_tracking rows joined with orders_master (see deliveryAttemptsDb). opts: { from, to (day-wise range), groups, now }
function build(rows, opts = {}) {
  const now = opts.now ? +new Date(opts.now) : Date.now();
  const recs = rows.map(prep).filter((r) => r.day);
  const byDay = new Map(); recs.forEach((r) => { (byDay.get(r.day) || byDay.set(r.day, []).get(r.day)).push(r); });
  const days = eachDay(opts.from, opts.to).map((day) => { const l = byDay.get(day) || []; return { day, cod: calc(l.filter((x) => x.cod)), prepaid: calc(l.filter((x) => !x.cod)), all: calc(l) }; });
  const cg = cleanGroups(opts.groups);
  const groups = cg.groups.map((g) => {
    const list = recs.filter((x) => x.day >= g.from && x.day <= g.to), cod = list.filter((x) => x.cod), pre = list.filter((x) => !x.cod);
    return { ...g, cod: calc(cod), prepaid: calc(pre), all: calc(list), codList: cod, o: outc(cod), unchecked: list.filter((x) => !x.checked).length, shipments: list.length };
  });
  const sum = groups.length ? summary(groups, now) : [];
  const total = (k) => days.reduce((a, d) => merge(a, d[k]), { tot: 0, D: [0, 0, 0], R: [0, 0, 0], O: 0 });
  return { generated_at: new Date(now).toISOString(), row_head: ROW_HEAD, skipped: cg.skipped,
    coverage: { shipments: recs.length, unchecked: recs.filter((x) => !x.checked).length, earliest: recs.reduce((m, x) => (!m || x.day < m ? x.day : m), ''), latest: recs.reduce((m, x) => (x.day > m ? x.day : m), '') },
    days: days.map((d) => ({ day: d.day, cod: d.cod, prepaid: d.prepaid, all: d.all })), days_total: days.length ? { cod: total('cod'), prepaid: total('prepaid'), all: total('all') } : null,
    groups: groups.map((g) => ({ label: g.label, from: g.from, to: g.to, cod: g.cod, prepaid: g.prepaid, all: g.all, shipments: g.shipments, unchecked: g.unchecked, tables: analysis(g.codList) })), summary: sum };
}

module.exports = { build, prep, calc, rowCells, merge, cleanGroups, eachDay, normCourier, analysis, ROW_HEAD, MAX_GROUPS };
