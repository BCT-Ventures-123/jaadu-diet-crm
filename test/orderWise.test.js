const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../lib/orderWise');

const at = (hm, day = '2026-12-20') => new Date(`${day}T${hm}:00+05:30`);
const order = (id, placed, extra = {}) => ({ id, order_name: '#' + id, order_at: placed, status: 'pending', is_duplicate: false, ...extra });
const call = (t, connected = false, team = 'cc') => ({ t, connected, team });
const opts = { date: '2026-12-20', now: at('23:00', '2026-12-25') };

test('an order called four times is still one order', () => {
  const touches = new Map([[1, [call(at('10:05')), call(at('10:20')), call(at('12:30')), call(at('17:00'), true)]]]);
  const d = w.build([order(1, at('10:00'), { status: 'confirmed', decided_at: at('17:01'), actor: 'agent', actor_role: 'agent' })], touches, opts);
  assert.equal(d.total.orders, 1);
  assert.deepEqual(d.total.attempts.map(a => a.orders.n), [1, 1, 1, 1]);
  assert.equal(d.total.attempts[3].connected.n, 1);
});

test('confirm percentage is of all orders, fresh and old apart, duplicates out', () => {
  const rows = [order(1, at('09:00'), { status: 'confirmed', decided_at: at('09:30') }), order(2, at('09:10')),
    order(3, at('09:00', '2026-12-18')), order(4, at('09:20'), { is_duplicate: true })];
  const d = w.build(rows, new Map([[2, [call(at('09:15'))]]]), opts);
  assert.equal(d.fresh.orders, 2);
  assert.equal(d.old.orders, 1);
  assert.equal(d.fresh.confirmed.pct, 50);
  assert.equal(d.fresh.not_called.n, 0);
  assert.equal(d.old.not_called.n, 1);
  assert.equal(d.duplicates_left_out, 1);
});

test('a report time only counts what had happened by then', () => {
  const rows = [order(1, at('10:00'), { status: 'confirmed', decided_at: at('16:00') }), order(2, at('13:00'))];
  const d = w.build(rows, new Map([[1, [call(at('10:05')), call(at('16:00'), true)]]]), { ...opts, slot: 12 });
  assert.equal(d.total.orders, 1);
  assert.equal(d.total.attempts[1].orders.n, 0);
  assert.equal(d.total.confirmed.n, 0);
  assert.match(w.toCsv(d), /#1,Fresh/);
});

test('old goes back 7 days; older open orders are only counted', () => {
  const d = w.build([order(1, at('09:00', '2026-12-14')), order(2, at('09:00', '2026-12-12')), order(3, at('09:00', '2026-12-01'))], new Map(), opts);
  assert.equal(d.old.orders, 1);
  assert.equal(d.older_left_out, 2);
});
