// Delivery Dashboard % columns (owner 2026-12-01): delivered today ÷ went out today, per attempt, shown right beside each Delivered column.
const test = require('node:test');
const assert = require('node:assert');
const ops = require('../lib/opsSheet');

const DAY = '2026-12-01';
let n = 0;
// A COD parcel that went out today on attempt `a` (earlier OFD days before it); delivered today or still out / NDR.
function parcel(a, delivered, cod = true) {
  const days = [];
  for (let i = a - 1; i >= 1; i--) days.push('2026-11-' + String(30 - i).padStart(2, '0'));
  days.push(DAY);
  return { awb: 'A' + (++n), is_cod: cod, found: true, checked_at: DAY + 'T14:00:00Z', ofd_days: days, pickup_at: '2026-11-25T06:00:00Z',
    status: delivered ? 'delivered' : (a > 1 ? 'ndr' : 'out_for_delivery'), delivered_at: delivered ? DAY + 'T10:00:00Z' : null, terminal: !!delivered };
}
function many(count, a, delivered, cod) { const o = []; for (let i = 0; i < count; i++) o.push(parcel(a, delivered, cod)); return o; }

// The owner's example: 1st attempt 110 out / 90 delivered, 2nd 30 / 10, 3rd 10 / 1.
const rows = [].concat(many(90, 1, true), many(20, 1, false), many(10, 2, true), many(20, 2, false), many(1, 3, true), many(9, 3, false),
  many(8, 1, true, false), many(2, 1, false, false));

test('headers: a % column right after each Delivered column', () => {
  const h = ops.DELIVERY_VIEW_HEADERS, at = (x) => h.indexOf(x);
  assert.strictEqual(h.length, 42 + 24);
  assert.strictEqual(at('COD Went Out 1st'), at('COD Del 1st') - 1);
  assert.strictEqual(at('COD Went Out'), at('COD Delivered') - 1);
  assert.strictEqual(at('Total Went Out'), at('Total Delivered') - 1);
  assert.ok(h.includes('COD OFD (still out)'));
  for (const [a, b] of [['COD Delivered', 'COD Del %'], ['Total Delivered', 'Total Del %'], ['COD Del 1st', 'COD Del 1st %'], ['COD Del 3rd+', 'COD Del 3rd+ %'],
    ['Prepaid Del 2nd', 'Prepaid Del 2nd %'], ['Combined Del 1st', 'Combined Del 1st %']]) assert.strictEqual(at(b), at(a) + 1, b);
});

test('owner example: 81.8% / 33.3% / 10.0% and the COD total', () => {
  const v = ops.deliveryView(ops.deliveryRow(rows, DAY, 'EOD_DELIVERY')), h = ops.DELIVERY_VIEW_HEADERS, c = (x) => v[h.indexOf(x)];
  assert.strictEqual(c('COD Del 1st'), 90);
  assert.strictEqual(c('COD Went Out 1st'), 110);
  assert.strictEqual(c('COD Went Out 2nd'), 30);
  assert.strictEqual(c('COD Went Out 3rd+'), 10);
  assert.strictEqual(c('COD Went Out'), 150);
  assert.strictEqual(c('Total Went Out'), 160);
  assert.strictEqual(c('COD Del 1st %'), '81.8%');
  assert.strictEqual(c('COD Del 2nd %'), '33.3%');
  assert.strictEqual(c('COD Del 3rd+ %'), '10.0%');
  assert.strictEqual(c('COD Del %'), '67.3%');
  assert.strictEqual(c('Prepaid Del 1st %'), '80.0%');
  assert.strictEqual(c('Combined Del 1st %'), '81.7%');
  assert.strictEqual(c('Total Del %'), '68.1%');
});

test('never above 100%, morning and old sheet rows stay blank', () => {
  const v = ops.deliveryView(ops.deliveryRow(rows, DAY, 'EOD_DELIVERY'));
  for (const x of v) { const m = /^([\d.]+)%/.exec(String(x)); if (m) assert.ok(Number(m[1]) <= 100); }
  const mv = ops.deliveryView(ops.deliveryRow(rows, DAY, 'MORNING_DELIVERY')), h = ops.DELIVERY_VIEW_HEADERS;
  assert.strictEqual(mv[h.indexOf('COD Del 1st %')], '');
  const old = new Array(42).fill(5);   // a row copied from the Google Sheet
  assert.strictEqual(ops.deliveryView(old)[h.indexOf('COD Del 1st %')], '');
  assert.strictEqual(ops.deliveryView(old).length, h.length);
});
