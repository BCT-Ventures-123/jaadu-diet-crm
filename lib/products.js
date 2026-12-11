// The products the business sells (one place), the minimum order value, and helpers to read an order's items.
// Orders that contain none of these products, or are below MIN_PRICE, are not real tea orders
// (fee / transaction-only orders, other stores' products) and are left out of reports.
const PRODUCTS = [
  { key: 'arjuna_cardio', name: 'Arjuna Cardio Tea', prefix: "Dr. Bimal's Arjuna Cardio Care Tea with Ashwagandha, Shankhpushpi & Daalchini" },
  { key: 'arjuna_black', name: 'Arjuna Cardio Black Tea', prefix: "Dr. Bimal's Arjuna Cardio Care Black Tea with Ashwagandha, Brahmi & Daalchini" },
  { key: 'black_leaf', name: 'Black Leaf Tea', prefix: "Dr.Bimal's Arjuna Cardio Care Black Leaf Tea" },
  { key: 'bundle2', name: 'Bundle of 2', prefix: "Bundle of 2 - Dr. Bimal's Arjuna Cardio Care Tea" },
  { key: 'bundle3', name: 'Bundle of 3', prefix: "Bundle of 3 - Dr. Bimal's Arjuna Cardio Care Tea" },
];
const ALLOWED_PREFIXES = PRODUCTS.map(p => p.prefix);
const MIN_PRICE = 350;

// Calling floor. Two Shopify products share the Black Leaf title: the real one (Rs 549) and a Rs 30 one.
// A title cannot tell them apart, so the unit price does. An order with ANY of our tea lines priced below
// this is not called at all (owner's call 2026-12-11: a mixed order is skipped too). Non-tea lines, such as
// a free gift at 0, are ignored. The number sits between 30 and 549 so a discount on the real tea still calls.
const CALL_MIN_LINE_PRICE = 100;

const sqlStr = (v) => "'" + String(v).replace(/'/g, "''") + "'";

// SQL: TRUE when the order may be called. Kept here so the views, the migration and the flow lists cannot drift
// (test/products.test.js asserts views.sql still matches this text).
function callableSql(alias) {
  const a = alias || 'o';
  return `NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${a}.line_items) = 'array' THEN ${a}.line_items ELSE '[]'::jsonb END) li
`
    + `    WHERE NULLIF(li->>'price', '')::numeric < ${CALL_MIN_LINE_PRICE}
`
    + `      AND EXISTS (SELECT 1 FROM unnest(ARRAY[${ALLOWED_PREFIXES.map(sqlStr).join(', ')}]) pfx WHERE starts_with(COALESCE(li->>'title', ''), pfx)))`;
}

// The same rule in JS, for code that already holds the items.
function isCallable(items) {
  return !(Array.isArray(items) ? items : []).some(it => {
    if (!keyOfTitle(it && (it.title || it.t))) return false;
    const raw = it && it.price;
    if (raw === null || raw === undefined || String(raw).trim() === '') return false;   // no price: never drop a real order
    const price = Number(raw);
    return Number.isFinite(price) ? price < CALL_MIN_LINE_PRICE : false;
  });
}

const keyOfTitle = (title) => {
  const t = String(title || '');
  const p = PRODUCTS.find(x => t.startsWith(x.prefix));
  return p ? p.key : null;
};
const productByKey = (key) => PRODUCTS.find(p => p.key === key) || null;

// items: [{ t: title, q: quantity }] (as built in the SQL) -> one entry per product line that we sell.
function skusOf(items) {
  const out = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    const key = keyOfTitle(it.t);
    if (!key) continue;
    out.set(key, (out.get(key) || 0) + (Number(it.q) > 0 ? Number(it.q) : 1));
  }
  return [...out.entries()].map(([key, qty]) => ({ key, name: productByKey(key).name, qty }));
}

module.exports = { PRODUCTS, ALLOWED_PREFIXES, MIN_PRICE, CALL_MIN_LINE_PRICE, keyOfTitle, productByKey, skusOf, callableSql, isCallable };
