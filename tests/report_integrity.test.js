// The report integrity auditor: clean reports pass, and every kind of broken number is caught.
const test = require('node:test');
const assert = require('node:assert/strict');
const k = require('../lib/kpi');
const A = require('../lib/reportAudit');
const ccFlow = require('../lib/ccFlow');

const flow = ccFlow.settings({});
const at = (hm) => new Date(`2026-12-21T${hm}:00+05:30`);
const tea = [{ title: "Dr.Bimal's Arjuna Cardio Care Black Leaf Tea", price: '549' }];
const order = (id, hm, extra = {}) => k.prepare({ id, placed: at(hm), status: 'pending', team: 'CC', calls: [], payment_method: 'COD', total_price: 549, customer_name: 'A B', line_items: tea, ...extra });

// 60 orders through a day: some called, some confirmed by a call, WhatsApp or IVR, some cancelled
const rows = Array.from({ length: 60 }, (_, i) => {
  const min = 9 * 60 + i * 7, hm = String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');
  const later = (m) => new Date(at(hm).getTime() + m * 60000);
  const calls = i % 4 === 3 ? [] : [{ t: later(3), d: i % 4 === 0 ? 'confirmed' : 'dnp', role: 'agent' }, { t: later(10), d: 'dnp', role: 'agent' }];
  const state = i % 4 === 0 ? { status: 'confirmed', confirmed_by: 'call_centre', confirmed_at: later(3) }
    : i % 4 === 1 ? { status: 'confirmed', confirmed_by: i % 8 === 1 ? 'whatsapp' : 'ivr', confirmed_at: later(20) }
      : i % 12 === 2 ? { status: 'cancelled', cancelled_at: later(200) } : {};
  return order(i, hm, { calls, ...state });
});

function report(data = rows) {
  const slots = k.SLOTS.map(slot => { const c = k.checkpoint(data, '2026-12-21', slot, 'cc', at('20:00'), flow); return { slot, days: 1, overlap: c.overlap, fresh: k.withPct(c.fresh), old: k.withPct(c.old) }; });
  return { scope: 'cc', days: 1, slots };
}
const checks = (failures) => [...new Set(failures.map(f => f.check))];
const broken = (change) => { const r = JSON.parse(JSON.stringify(report())); change(r.slots); return checks(A.auditCheckpoints(r)); };

test('a correctly built report passes every check', () => {
  assert.deepEqual(A.auditCheckpoints(report()), []);
  assert.deepEqual(A.auditRows(rows), []);
  const marks = { waSent: new Set([1]), waDelivered: new Set([1]), ivrDialled: new Set([2]), ivrPressed: new Set(), waTapped: new Set() };
  assert.deepEqual(A.auditAdmin(k.combined(rows, marks)), []);
});

test('each broken number is caught', () => {
  assert.ok(broken(s => { s[1].fresh.attempts = s[0].fresh.attempts - 6; }).includes('monotonic'));
  assert.ok(broken(s => { s[0].fresh.by_source.whatsapp++; }).includes('double counting'));
  assert.ok(broken(s => { s[0].fresh.pending--; }).includes('status partition'));
  assert.ok(broken(s => { s[0].fresh.connected = s[0].fresh.tried + 1; }).includes('bounds'));
  assert.ok(broken(s => { s[0].fresh.by_source.call_centre = s[0].fresh.cc_connected + 1; }).includes('human credit'));
  assert.ok(broken(s => { s[0].fresh.discipline_need = 3; }).includes('eligible denominator'));
  assert.ok(broken(s => { s[2].overlap = 1; }).includes('fresh/old isolation'));
  assert.ok(broken(s => { s[0].fresh.confirm_pct = NaN; }).length);
  assert.ok(broken(s => { s[0].fresh.confirm_pct = 120; }).includes('percentage'));
  assert.ok(broken(s => { s[0].fresh.confirm_pct = 33.3333; }).includes('format'));
});

test('a confirm credited to the call centre without any connected call is flagged', () => {
  const bad = [...rows, order(99, '09:00', { status: 'confirmed', confirmed_by: 'call_centre', confirmed_at: at('09:05') })];
  assert.ok(checks(A.auditCheckpoints(report(bad))).includes('human credit'));
});

test('test, fee, cheap and prepaid orders are caught if they leak in', () => {
  const leak = [order(1, '09:00', { payment_method: 'PREPAID' }), order(2, '09:00', { converted_to_prepaid: true }), order(3, '09:00', { total_price: 30 }),
    order(4, '09:00', { customer_name: 'Test Order' }), order(5, '09:00', { line_items: [{ title: 'Convenience fee', price: '400' }] })];
  assert.equal(A.auditRows(leak).length, 4);
});

test('a wrong number counts as unreachable; an unknown status is flagged', () => {
  const wrong = order(100, '09:00', { status: 'wrong_number', updated_at: at('09:30') });
  assert.deepEqual(A.auditCheckpoints(report([...rows, wrong])), []);
  assert.ok(checks(A.auditCheckpoints(report([...rows, order(101, '09:00', { status: 'on_hold' })]))).includes('status partition'));
});

test("the call centre's own day leaves out what customers closed before a call, and only builds up", () => {
  const own = [...rows, order(200, '09:00', { status: 'confirmed', confirmed_by: 'whatsapp', confirmed_at: at('09:01') })];
  const work = require('../lib/myWork').build(own, at('20:00'));
  const columns = work.slots.map(s => s.data);
  for (let i = 1; i < columns.length; i++) for (const key of ['orders', 'attempts', 'called', 'connected', 'confirmed']) assert.ok(columns[i][key] >= columns[i - 1][key], key);
  const whatsappOnly = own.filter(o => ['whatsapp', 'ivr'].includes(o.confirmed_by) && !o.calls.length).length;
  assert.ok(whatsappOnly > 0);
  assert.equal(work.now.orders, own.length - whatsappOnly);
  // what the screen lists must add up to the orders, for every column and for today and older apart
  for (const c of [...columns, work.now, work.today, work.older]) assert.equal(c.confirmed + c.customer + c.cancelled + c.unreachable + c.left, c.orders);
  assert.equal(work.today.orders + work.older.orders, work.now.orders);
  // pending splits by calls made, and the time blocks and caller lines account for every call of the day
  for (const c of [work.today, work.older]) assert.equal(c.left_not_called + c.left_once + c.left_twice + c.left_more, c.left);
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  assert.equal(sum(work.blocks.filter(b => b.data).map(b => b.data.dials)), work.now.attempts);
  assert.equal(sum(work.attempts.map(a => a.dials)), work.now.attempts);
  assert.equal(sum(work.callers.map(c => c.dials)), work.now.attempts);
  assert.equal(work.target.need, Math.max(0, Math.ceil(work.today.orders * 0.95) - work.today.total_confirmed));
  assert.ok(work.now.confirmed <= work.now.connected);
  assert.equal(work.now.confirmed, rows.filter(o => o.confirmed_by === 'call_centre').length);
});

test('WhatsApp, IVR, overview and order-wise funnels', () => {
  const wa = { sent: 10, delivered: 9, read: 5, undeliverable: 1 };
  assert.deepEqual(A.auditWhatsApp(wa), []);
  assert.equal(A.auditWhatsApp({ ...wa, read: 10, delivered: 9 }).length, 1);
  const ivr = { eligible: 10, dialled: 8, answered: 5, key1_confirmed: 3, callbacks: { asked: 2, called: 2, within_60_min: 1 } };
  assert.deepEqual(A.auditIvr(ivr), []);
  assert.equal(A.auditIvr({ ...ivr, eligible: 7 }).length, 1);
  assert.deepEqual(A.auditOverview({ orders: 4, confirmed: 2, cancelled: 1, pending: 1, unreachable: 0, confirmed_pct: 50 }), []);
  assert.equal(A.auditOverview({ orders: 5, confirmed: 2, cancelled: 1, pending: 1, unreachable: 0, confirmed_pct: 40 }).length, 1);
  const ow = require('../lib/orderWise').build([{ id: 1, order_name: '#1', order_at: at('09:00'), status: 'pending' }], new Map(), { date: '2026-12-21', now: at('20:00') });
  assert.deepEqual(A.auditOrderWise(ow), []);
});
