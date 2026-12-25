// REPORT INTEGRITY AUDITOR. Each function returns a list of failures (empty = the report is consistent).
// Every report that uses it shows the failures on screen; numbers that break a rule are never shown silently.
const productsLib = require('./products');
const { SOURCES } = require('./confirmSource');

const sum = (a) => a.reduce((n, x) => n + x, 0);
const fail = (out, check, where, detail) => out.push({ check, where, detail });
const atMost = (out, check, where, a, b, label) => { if (!(a >= 0 && a <= b)) fail(out, check, where, `${label}: ${a} against ${b}`); };

// Every percentage anywhere in a report: a number from 0 to 100 with one decimal, or null when there is nothing to divide by.
function auditPercentages(obj, out = [], path = '') {
  if (Array.isArray(obj)) obj.forEach((v, i) => auditPercentages(v, out, `${path}[${i}]`));
  else if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) {
    if (/(^|_)pct$/.test(k)) {
      if (v === null) continue;
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) fail(out, 'percentage', `${path}.${k}`, `${v} is not between 0 and 100`);
      else if (Math.abs(v * 10 - Math.round(v * 10)) > 1e-9) fail(out, 'format', `${path}.${k}`, `${v} has more than one decimal`);
    } else auditPercentages(v, out, path ? `${path}.${k}` : k);
  }
  return out;
}

const RISING = ['orders', 'attempts', 'tried', 'connected', 'confirmed'];
function auditCheckpoints(report) {
  const out = auditPercentages({ slots: report.slots }), due = report.slots.filter(s => s.fresh);
  for (const side of ['fresh', 'old']) {
    due.forEach((s, i) => {
      const c = s[side], where = `${report.scope} ${side} ${s.slot}:00`;
      if (i > 0) for (const k of RISING) if (c[k] < due[i - 1][side][k]) fail(out, 'monotonic', where, `${k} fell from ${due[i - 1][side][k]} to ${c[k]}`);
      const bySource = sum(SOURCES.map(x => c.by_source[x]));
      if (bySource !== c.confirmed) fail(out, 'double counting', where, `sources add to ${bySource}, total confirmed is ${c.confirmed}`);
      const parts = c.confirmed + c.pending + c.cancelled + c.unreachable;
      if (parts !== c.orders || c.other_status) fail(out, 'status partition', where, `confirmed + pending + cancelled + unreachable = ${parts}, orders = ${c.orders}`);
      atMost(out, 'bounds', where, c.connected, c.tried, 'connected above called');
      atMost(out, 'bounds', where, c.tried, c.orders, 'called above orders');
      if (c.attempts < c.tried) fail(out, 'bounds', where, `calls made ${c.attempts} below orders called ${c.tried}`);
      if (c.not_called !== c.orders - c.tried) fail(out, 'bounds', where, 'not called is not orders minus called');
      atMost(out, 'bounds', where, c.untouched_any, c.not_called, 'untouched by any channel above not called');
      atMost(out, 'human credit', where, c.by_source.call_centre, c.cc_connected, 'call centre confirmed above call centre connected');
      atMost(out, 'human credit', where, c.by_source.aman, c.aman_connected, 'Aman confirmed above Aman connected');
      if (c.cc_without_call) fail(out, 'human credit', where, `${c.cc_without_call} call centre confirms have no connected call on record`);
      if (c.aman_without_call) fail(out, 'human credit', where, `${c.aman_without_call} Aman confirms have no connected call on record`);
      atMost(out, 'eligible denominator', where, c.discipline_done, c.discipline_need, 'attempt compliance done above due');
      if (side === 'fresh' && report.days === 1 && s.slot <= 17 && c.discipline_need) fail(out, 'eligible denominator', where, `${c.discipline_need} of today's orders graded before their 5 PM call was due`);
    });
  }
  for (const s of due) if (s.overlap) fail(out, 'fresh/old isolation', `${report.scope} ${s.slot}:00`, `${s.overlap} orders are in both Fresh and Old`);
  return out;
}

const TEST_NAMES = ['test test', 'test', 'test order', 'dummy'];
// The orders behind the reports, checked again independently of the SQL that picked them.
function auditRows(rows) {
  const out = [], bad = (label, keep) => { const n = rows.filter(keep).length; if (n) fail(out, 'clean base', 'orders', `${n} ${label}`); };
  bad('prepaid or converted orders', o => String(o.payment_method || '').toUpperCase() !== 'COD' || o.converted_to_prepaid);
  bad(`orders below Rs ${productsLib.MIN_PRICE}`, o => !(Number(o.total_price) >= productsLib.MIN_PRICE));
  bad('test orders', o => { const n = String(o.customer_name || '').trim().toLowerCase(); return TEST_NAMES.includes(n) || /^test\b/.test(n); });
  bad('orders without one of our teas', o => !(Array.isArray(o.line_items) ? o.line_items : []).some(i => productsLib.ALLOWED_PREFIXES.some(p => String(i.title || '').startsWith(p))));
  bad('fee orders', o => !productsLib.isCallable(o.line_items));
  return out;
}

function auditAdmin(a) {
  const out = auditPercentages(a), r = a.reconciliation;
  if (r.variance !== 0 || sum(SOURCES.map(s => r.by_source[s])) !== r.total_confirmed) fail(out, 'double counting', 'admin', `${r.variance} confirmed orders without a single source`);
  for (const f of a.funnel) atMost(out, 'funnel', 'admin ' + f.step, f.orders, a.orders, 'step above COD orders');
  atMost(out, 'funnel', 'admin before 2 PM', a.before_2pm.confirmed_by_2pm, a.before_2pm.orders, 'confirmed above orders');
  for (const k of ['channel_mix', 'by_language']) if (sum(a[k].map(x => x.orders)) !== a.orders) fail(out, 'status partition', 'admin ' + k, 'rows do not add up to the COD orders');
  if (sum(a.cancelled_reasons.map(x => x.orders)) !== a.cancelled) fail(out, 'status partition', 'admin cancel reasons', 'reasons do not add up to cancelled');
  return out;
}

function auditWhatsApp(w) {
  const out = auditPercentages(w);
  atMost(out, 'funnel', 'WhatsApp', w.delivered, w.sent, 'delivered above sent');
  atMost(out, 'funnel', 'WhatsApp', w.read, w.delivered, 'read above delivered');
  atMost(out, 'funnel', 'WhatsApp', w.undeliverable, w.sent, 'undeliverable above sent');
  return out;
}

function auditIvr(v) {
  const out = auditPercentages(v);
  atMost(out, 'funnel', 'IVR', v.dialled, v.eligible, 'dialled above eligible');
  atMost(out, 'funnel', 'IVR', v.answered, v.dialled, 'answered above dialled');
  atMost(out, 'funnel', 'IVR', v.key1_confirmed, v.answered, 'key 1 above answered');
  atMost(out, 'eligible denominator', 'IVR callbacks', v.callbacks.called, v.callbacks.asked, 'called above asked');
  atMost(out, 'eligible denominator', 'IVR callbacks', v.callbacks.within_60_min, v.callbacks.called, 'in time above called');
  return out;
}

// The Overview boxes (lib/overview.js)
function auditOverview(o) {
  const out = auditPercentages(o), parts = o.confirmed + o.cancelled + o.pending + o.unreachable;
  if (parts !== o.orders) fail(out, 'status partition', 'overview', `statuses add to ${parts}, orders = ${o.orders}`);
  return out;
}

// The team screens (lib/myWork.js).
function auditMyWork(d) {
  const out = auditPercentages(d), who = 'my work ' + d.who;
  const due = d.slots.filter(s => s.data);
  due.forEach((s, i) => { if (i) for (const k of ['orders', 'attempts', 'called', 'connected', 'confirmed']) if (s.data[k] < due[i - 1].data[k]) fail(out, 'monotonic', `${who} ${s.slot}:00`, `${k} fell from ${due[i - 1].data[k]} to ${s.data[k]}`); });
  for (const [name, c] of [['today', d.today], ['old', d.older], ['total', d.now]]) {
    const where = `${who} ${name}`;
    if (c.confirmed + c.customer + c.cancelled + c.unreachable + c.left !== c.orders) fail(out, 'status partition', where, 'statuses do not add up to the orders');
    if (c.left_not_called + c.left_once + c.left_twice + c.left_more !== c.left) fail(out, 'double counting', where, 'pending split does not add up to pending');
    atMost(out, 'funnel', where, c.called, c.orders, 'called above orders');
    atMost(out, 'funnel', where, c.connected, c.called, 'connected above called');
    atMost(out, 'human credit', where, c.confirmed, c.confirmed_reached, 'team confirmed above team connected');
    atMost(out, 'eligible denominator', where, c.compliance_done, c.compliance_need, 'attempts done above due');
    atMost(out, 'bounds', where, c.connected_dials, c.attempts, 'connected calls above calls made');
  }
  for (const k of ['orders', 'attempts', 'called', 'confirmed', 'left']) if (d.today[k] + d.older[k] !== d.now[k]) fail(out, 'fresh/old isolation', who, `${k}: fresh and old do not add to the total`);
  return out;
}

// The order-wise day report (lib/orderWise.js)
function auditOrderWise(r) {
  const out = auditPercentages({ fresh: r.fresh, old: r.old, total: r.total });
  for (const side of ['fresh', 'old', 'total']) {
    const c = r[side], parts = c.confirmed.n + c.cancelled.n + c.open.n;
    if (parts !== c.orders) fail(out, 'status partition', 'order-wise ' + side, `statuses add to ${parts}, orders = ${c.orders}`);
    c.attempts.forEach((a, i) => {
      if (a.connected.n + a.not_connected.n !== a.orders.n) fail(out, 'bounds', `order-wise ${side} attempt ${a.attempt}`, 'connected and not connected do not add up');
      atMost(out, 'bounds', `order-wise ${side} attempt ${a.attempt}`, a.orders.n, i ? c.attempts[i - 1].orders.n : c.orders, 'more orders than the step before');
    });
  }
  for (const k of ['orders']) if (r.fresh[k] + r.old[k] !== r.total[k]) fail(out, 'fresh/old isolation', 'order-wise', 'fresh and old do not add to the total');
  return out;
}

const summary = (failures) => ({ ok: !failures.length, failures: failures.slice(0, 40), more: Math.max(0, failures.length - 40) });

// Every checkpoint and combined report, for today, 7 days and 30 days. Read-only apart from the snapshot table.
async function runAll(db, now = new Date()) {
  const kpi = require('./kpi'), channels = require('./channelKpi');
  const results = [];
  const add = (name, range, failures) => results.push({ report: name, range, ...summary(failures) });
  for (const [range, days] of [['today', 1], ['7d', 7], ['30d', 30]]) {
    for (const scope of kpi.SCOPES) add({ cc: 'Call centre', aman: 'Aman', all: 'Everyone' }[scope], range, auditCheckpoints(await kpi.report(db, { days, scope, now })));
    const start = kpi.istStart(kpi.daysBack(days, now)[0]);
    const rows = await kpi.loadRows(db, start, now);
    add('Orders behind the reports', range, auditRows(rows));
    add('Admin', range, auditAdmin(kpi.combined(rows, await channels.marks(db, rows.map(r => r.id)), require('./waBridge').langForState)));
    add('WhatsApp', range, auditWhatsApp(await channels.whatsapp(db, start, now, now)));
    add('IVR', range, auditIvr(await channels.ivr(db, start, now, now)));
  }
  add('Overview', '7d', auditOverview(await require('./overview').load(db, { now })));
  return { ran_at: now.toISOString(), ok: results.every(r => r.ok), results };
}

async function runAndStore(db, now = new Date()) {
  const run = await runAll(db, now);
  await db('INSERT INTO report_audit_runs (ok, data) VALUES ($1, $2)', [run.ok, JSON.stringify(run)]);
  return run;
}

module.exports = { auditMyWork, auditPercentages, auditCheckpoints, auditRows, auditAdmin, auditWhatsApp, auditIvr, auditOverview, auditOrderWise, summary, runAll, runAndStore };
