const test = require('node:test');
const assert = require('node:assert');
const { planPrepaidSync, syncPrepaidToShopify, mergeTags } = require('../lib/shopifyPrepaid');

const codOrder = { id: 1, financial_status: 'pending', fulfillment_status: null, cancelled_at: null, total_price: '667.00', currency: 'INR', tags: 'fastrr, high', note: null };

test('an unpaid COD order is planned to be marked paid, with the COD fee noted and the tags kept', () => {
  const p = planPrepaidSync({ ...codOrder, shipping_lines: [{ price: '68.00' }] }, { paid: 599, paymentId: 'pay_1', mode: 'full' });
  assert.equal(p.needsPayment, true);
  assert.equal(p.codFee, 68);
  assert.equal(p.paid, 599);
  assert.match(p.note, /COD fee Rs 68\.00 adjusted/);
  assert.match(p.tags, /prepaid-razorpay/);
  assert.match(p.tags, /fastrr/);
});

test('no shipping charge means no COD fee line in the note', () => {
  const p = planPrepaidSync(codOrder, { paid: 599, paymentId: 'pay_1' });
  assert.equal(p.codFee, 0);
  assert.doesNotMatch(p.note, /COD fee/);
});

test('skips cancelled and fulfilled Shopify orders', () => {
  assert.equal(planPrepaidSync({ ...codOrder, cancelled_at: '2026-10-08' }, { paid: 599 }).skip, 'shopify_order_cancelled');
  assert.equal(planPrepaidSync({ ...codOrder, fulfillment_status: 'fulfilled' }, { paid: 599 }).skip, 'shopify_order_already_fulfilled');
  assert.equal(planPrepaidSync(null, { paid: 599 }).skip, 'shopify_order_not_found');
});

test('an already-paid order is only tagged, no second payment is recorded', () => {
  const p = planPrepaidSync({ ...codOrder, financial_status: 'paid' }, { paid: 599 });
  assert.equal(p.transaction, null);
  assert.match(p.tags, /prepaid-razorpay/);
});

test('tags are not duplicated', () => {
  assert.equal(mergeTags('a, Prepaid-Razorpay', ['prepaid-razorpay']), 'a, Prepaid-Razorpay');
});

function fakeHttp(order) {
  const calls = [];
  return {
    calls,
    get: async (url) => { calls.push(['get', url]); return { data: { order } }; },
    post: async (url, body) => { calls.push(['post', url, body]); return { data: {} }; },
    put: async (url, body) => { calls.push(['put', url, body]); return { data: {} }; },
  };
}
const base = { store: 'x.myshopify.com', token: 't', apiVersion: '2024-10', shopifyOrderId: 1, paid: 599, paymentId: 'pay_1', mode: 'full' };

test('sync marks the order paid through GraphQL, then tags it', async () => {
  const http = fakeHttp(codOrder);
  const r = await syncPrepaidToShopify({ ...base, http });
  assert.equal(r.status, 'synced');
  assert.deepEqual(http.calls.map(c => c[0]), ['get', 'post', 'put']);
  assert.match(http.calls[1][1], /graphql\.json$/);
  assert.match(http.calls[1][2].query, /orderMarkAsPaid/);
  assert.match(http.calls[2][2].order.tags, /prepaid-razorpay/);
});

test('dry run never writes', async () => {
  const http = fakeHttp(codOrder);
  const r = await syncPrepaidToShopify({ ...base, http, dryRun: true });
  assert.equal(r.status, 'dry_run');
  assert.deepEqual(http.calls.map(c => c[0]), ['get']);
});

test('missing Shopify config is skipped, not an error', async () => {
  const r = await syncPrepaidToShopify({ ...base, http: fakeHttp(codOrder), token: '' });
  assert.equal(r.status, 'skipped');
});
