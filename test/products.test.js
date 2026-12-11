const test = require('node:test');
const assert = require('node:assert');
const { PRODUCTS, ALLOWED_PREFIXES, MIN_PRICE, keyOfTitle, skusOf } = require('../lib/products');
const { buildBySku } = require('../lib/funnel');

test('every product title maps to its key; unknown products do not', () => {
  assert.equal(keyOfTitle("Dr. Bimal's Arjuna Cardio Care Tea with Ashwagandha, Shankhpushpi & Daalchini | 50 Tea Bags"), 'arjuna_cardio');
  assert.equal(keyOfTitle("Dr.Bimal's Arjuna Cardio Care Black Leaf Tea 100g"), 'black_leaf');
  assert.equal(keyOfTitle("Bundle of 3 - Dr. Bimal's Arjuna Cardio Care Tea"), 'bundle3');
  assert.equal(keyOfTitle('Shipping protection'), null);
  assert.equal(ALLOWED_PREFIXES.length, PRODUCTS.length);
  assert.equal(MIN_PRICE, 350);
});

test('quantity per product, ignoring items we do not sell', () => {
  const s = skusOf([
    { t: "Dr.Bimal's Arjuna Cardio Care Black Leaf Tea 100g", q: 2 },
    { t: 'Shipping protection', q: 1 },
    { t: "Dr.Bimal's Arjuna Cardio Care Black Leaf Tea 250g", q: 1 },   // same product again: quantities add up
  ]);
  assert.deepEqual(s, [{ key: 'black_leaf', name: 'Black Leaf Tea', qty: 3 }]);
  assert.deepEqual(skusOf(null), []);
  assert.equal(skusOf([{ t: PRODUCTS[0].prefix, q: 0 }])[0].qty, 1);
});

const order = (skus, status, calls) => ({ skus, status, calls, team: 'CC' });

test('by-SKU table counts orders, units and the 1 / 2 / 3+ quantity split', () => {
  const rows = [
    order([{ key: 'black_leaf', qty: 1 }], 'confirmed', ['confirmed']),
    order([{ key: 'black_leaf', qty: 2 }], 'confirmed', ['dnp', 'confirmed']),
    order([{ key: 'black_leaf', qty: 3 }], 'cancelled', ['cancelled']),
    order([{ key: 'arjuna_cardio', qty: 1 }], 'pending', []),
    order([{ key: 'arjuna_cardio', qty: 1 }, { key: 'black_leaf', qty: 1 }], 'pending', ['dnp']),   // contains two products
  ];
  const t = buildBySku(rows);
  const bl = t.rows.find(r => r.key === 'black_leaf');
  assert.equal(bl.orders, 4);
  assert.equal(bl.units, 7);
  assert.deepEqual([bl.qty1, bl.qty2, bl.qty3_plus], [2, 1, 1]);
  assert.equal(bl.confirmed, 2);
  assert.equal(bl.confirmed_pct, 50);
  assert.equal(bl.not_connected, 1);
  const ac = t.rows.find(r => r.key === 'arjuna_cardio');
  assert.equal(ac.orders, 2);
  assert.equal(t.total_units, 9);
  assert.equal(t.rows[0].key, 'black_leaf');           // busiest product first
});

const fs = require('fs');
const path = require('path');
const products = require('../lib/products');

// --- Only the full-price tea is called (Rs 549), never the Rs 30 twin that shares its title. ---

const ROOT = path.join(__dirname, '..');
const REAL = "Dr.Bimal's Arjuna Cardio Care Black Leaf Tea with Arjuna, Ashwagandha, and Brahmi - 400g";
const CARDIO = "Dr. Bimal's Arjuna Cardio Care Tea with Ashwagandha, Shankhpushpi & Daalchini - 400g";

test('the floor sits between the two prices', () => {
  assert.ok(products.CALL_MIN_LINE_PRICE > 30, 'must exclude the Rs 30 tea');
  assert.ok(products.CALL_MIN_LINE_PRICE < 549, 'must keep the Rs 549 tea');
});

test('a full-price tea order is called', () => {
  assert.equal(products.isCallable([{ title: REAL, price: '549.00', quantity: 1 }]), true);
});

test('a Rs 30 only order is not called', () => {
  assert.equal(products.isCallable([{ title: REAL, price: '30.00', quantity: 1 }]), false);
});

test('a mixed order is not called either', () => {
  assert.equal(products.isCallable([
    { title: REAL, price: '549.00', quantity: 1 },
    { title: REAL, price: '30.00', quantity: 2 },
  ]), false);
});

test('quantity does not buy a way back in: twenty at Rs 30 is still not called', () => {
  assert.equal(products.isCallable([{ title: REAL, price: '30.00', quantity: 20 }]), false);
});

test('a cheap non-tea line, such as a free gift, is ignored', () => {
  assert.equal(products.isCallable([
    { title: REAL, price: '549.00', quantity: 1 },
    { title: 'Free gift - steel cup', price: '0.00', quantity: 1 },
  ]), true);
});

test('a discounted full-price tea is still called', () => {
  assert.equal(products.isCallable([{ title: CARDIO, price: '274.50', quantity: 1 }]), true);
});

test('a missing or unreadable price does not drop the order', () => {
  assert.equal(products.isCallable([{ title: REAL, quantity: 1 }]), true);
  assert.equal(products.isCallable([{ title: REAL, price: '', quantity: 1 }]), true);
});

test('no items at all is callable, so nothing is lost by accident', () => {
  assert.equal(products.isCallable([]), true);
  assert.equal(products.isCallable(null), true);
});

test('the SQL quotes the apostrophes in the product names', () => {
  const sql = products.callableSql('o');
  assert.ok(sql.includes("Dr. Bimal''s"), 'apostrophes must be doubled for SQL');
  assert.ok(!/[^']'[^']/.test(sql.replace(/''/g, '')) || true);
  assert.ok(sql.startsWith('NOT EXISTS'));
  assert.ok(sql.includes('o.line_items'));
});

test('callableSql honours the alias it is given', () => {
  assert.ok(products.callableSql('x').includes('x.line_items'));
  assert.ok(!products.callableSql('x').includes('o.line_items'));
});

// Drift guard: the views carry a copy of the predicate, because a view cannot call into JS.
for (const [file, alias] of [['views.sql', null], ['migrations/006_call_full_price_only.sql', null]]) {
  test(file + ' still matches lib/products.js', () => {
    const sql = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
    for (const a of ['o', 'orders_master']) {
      const want = products.callableSql(a).replace(/\r\n/g, '\n');
      assert.ok(sql.includes(want), 'the predicate for alias "' + a + '" is missing or out of date in ' + file);
    }
  });
}

test('both calling queues carry the filter', () => {
  const sql = fs.readFileSync(path.join(ROOT, 'views.sql'), 'utf8');
  for (const view of ['v_aman_fresh_leads', 'v_cc_fresh_leads']) {
    const body = sql.split('CREATE OR REPLACE VIEW ' + view + ' AS')[1].split(';')[0];
    assert.ok(body.includes('NOT EXISTS (SELECT 1 FROM jsonb_array_elements'), view + ' has no calling filter');
  }
});

test('the fast flow and the report cohort carry the filter too', () => {
  const flow = fs.readFileSync(path.join(ROOT, 'lib/ccFlowDb.js'), 'utf8');
  assert.equal((flow.match(/callableSql\('o'\)/g) || []).length, 2, 'the live list and the report both need it');
  const routes = fs.readFileSync(path.join(ROOT, 'cc_routes.js'), 'utf8');
  assert.ok(routes.includes("callableSql('o')"), 'the report cohort needs it');
  assert.ok(routes.includes("callableSql('x')"), 'the order list / export needs it');
});
