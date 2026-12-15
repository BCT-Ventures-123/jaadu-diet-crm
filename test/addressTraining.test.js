const test = require('node:test');
const assert = require('node:assert/strict');
const at = require('../lib/addressTraining');

const row = (o = {}) => ({ order_name: '#1', placed_at: '2026-12-01T05:00:00Z', courier: 'Delhivery', status: 'delivered', found: true, ofd_days: ['2026-12-04'], ndr_reason: null,
  shipping_address1: 'House 12 Gandhi Nagar', shipping_address2: 'Near Shiv Mandir', shipping_city: 'Jalor', shipping_province: 'Rajasthan', shipping_zip: '343001', address_is_short: false, address_fixed: false, ...o });

test('address training: delivered on the first attempt is a good address', () => {
  const r = at.prep(row()); assert.equal(r.outcome, 'delivered_first'); assert.equal(r.label, 'good'); assert.equal(r.attempts, 1);
  assert.equal(at.prep(row({ ofd_days: [] })).label, 'good');                       // delivered with no recorded out-for-delivery day still counts as first time
});

test('address training: delivered only after several attempts is unclear, never good', () => {
  const r = at.prep(row({ ofd_days: ['a', 'b', 'c'] })); assert.equal(r.outcome, 'delivered_later'); assert.equal(r.label, 'unclear');
});

test('address training: bad needs BOTH an RTO and an address reason; a refused parcel is not a bad address', () => {
  const bad = at.prep(row({ status: 'rto_delivered', ofd_days: ['a', 'b'], ndr_reason: 'Consignee address incomplete' }));
  assert.equal(bad.outcome, 'rto'); assert.equal(bad.address_reason, 1); assert.equal(bad.label, 'bad');
  for (const why of ['Customer refused to accept', 'Consignee unavailable', null, '']) { const r = at.prep(row({ status: 'rto_initiated', ndr_reason: why })); assert.equal(r.label, 'unclear', String(why)); }
  assert.equal(at.prep(row({ status: 'delivered', ndr_reason: 'wrong address, later fixed' })).label, 'good');   // an old reason on a parcel that was delivered first time changes nothing
});

test('address training: wording that blames the address is recognised', () => {
  for (const w of ['Incorrect address', 'Wrong address / pincode', 'Unable to locate', 'Landmark not found', 'Address not found', 'House number missing', 'Not serviceable pincode']) assert.equal(at.addressReason({ ndr_reason: w }), true, w);
  for (const w of ['Customer not reachable', 'Refused', 'Out of delivery area time', 'Consignee unavailable']) assert.equal(at.addressReason({ ndr_reason: w }), false, w);
});

test('address training: parcels still moving are open and are left out of the file unless asked for', async () => {
  assert.equal(at.outcomeOf(row({ status: 'in_transit' })), 'open'); assert.equal(at.outcomeOf(row({ found: false, status: 'delivered' })), 'open');
  const db = async () => [row(), row({ status: 'in_transit', order_name: '#2' }), row({ status: 'rto_delivered', ndr_reason: 'wrong address', order_name: '#3' })];
  assert.deepEqual((await at.load(db)).map((x) => x.order), ['#1', '#3']);
  assert.equal((await at.load(db, { includeOpen: true })).length, 3);
});

test('address training: the row carries the address as the CRM judges it, plus length and word counts', () => {
  const r = at.prep(row({ shipping_address1: 'Ward 4', shipping_address2: '', shipping_city: 'Jalor', shipping_province: 'Rajasthan' }));
  assert.equal(r.full_address, 'Ward 4 Jalor Rajasthan'); assert.equal(r.words, 4); assert.equal(r.chars, 22); assert.equal(r.crm_says_short, 1);
  assert.equal(at.prep(row()).crm_says_short, 0);
});

test('address training: CSV keeps commas, quotes and Indian scripts intact, with a byte-order mark for Excel', () => {
  const csv = at.toCsv([at.prep(row({ shipping_address1: 'गांधी नगर, "वार्ड 4"', ndr_reason: 'a, b' }))]);
  assert.ok(csv.startsWith('\ufefforder,placed_at,address1'));
  const lines = csv.trim().split('\r\n'); assert.equal(lines.length, 2);
  assert.ok(lines[1].includes('"गांधी नगर, ""वार्ड 4"""')); assert.ok(lines[1].includes('"a, b"'));
  assert.deepEqual(at.summary([at.prep(row()), at.prep(row({ status: 'rto_initiated', ndr_reason: 'wrong address' })), at.prep(row({ status: 'rto_initiated' }))]), { rows: 3, good: 1, bad: 1, unclear: 1 });
});

test('address training: prepaid orders can be asked for on their own (no confirmation call, so nobody fixed the address)', async () => {
  let sql = '';
  const db = async (q) => { sql = q; return [row({ is_cod: false }), row({ is_cod: true, order_name: '#9' })]; };
  const out = await at.load(db, { payment: 'prepaid' });
  assert.match(sql, /t\.is_cod = FALSE/); assert.equal(out[0].payment, 'prepaid'); assert.equal(out[1].payment, 'cod');
  await at.load(db); assert.match(sql, /t\.is_cod IS NOT FALSE/);                 // the default is still COD only
  await at.load(db, { payment: 'all' }); assert.match(sql, /WHERE TRUE/);
  await at.load(db, { payment: 'nonsense' }); assert.match(sql, /t\.is_cod IS NOT FALSE/);   // anything else falls back to COD, never to an injected string
  assert.ok(at.COLUMNS.includes('payment'));
});
