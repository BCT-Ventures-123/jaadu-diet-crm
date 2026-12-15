// Short-address project (owner 2026-12-15): the data to TRAIN and TEST an address model on what really happened to the parcel, not on a courier's opinion.
// Read-only. One row per shipped order: the address text as ingested, plus the real outcome from the shipment tracker (shipment_tracking, see lib/shipTrackDb.js).
//   outcome 'delivered_first'  = delivered after at most one out-for-delivery day            -> the address worked (label good)
//   outcome 'delivered_later'  = delivered, but only after 2 or more attempts                -> unclear, kept for the model to look at
//   outcome 'rto'              = returned to origin (initiated, in transit or delivered)     -> label bad when the courier's reason points at the address (address_reason), else unclear
//   outcome 'open'             = still moving / not finished: not used for training, left out unless asked for
// label: good | bad | unclear. "bad" needs BOTH an RTO and an address-type reason, so a customer who simply refused the parcel is never counted as a bad address.
const { isShortAddress, fullAddressOf } = require('./address');

const RTO = new Set(['rto_initiated', 'rto_in_transit', 'rto_delivered']);
// Courier failure reasons that blame the address (Shiprocket / courier wording, English). Kept as a plain list so it can be tuned from the downloaded file.
const ADDRESS_REASON = /address|incomplete|incorrect|wrong|not\s*found|cannot\s*locate|can'?t\s*locate|unable\s*to\s*locate|landmark|locality|house\s*(no|number)|pin\s*code|pincode|not\s*serviceable|no\s*such|untraceable|insufficient/i;

const attemptsOf = (r) => (Array.isArray(r.ofd_days) ? r.ofd_days.length : 0);
function outcomeOf(r) {
  const st = r.found === false || !r.status ? 'unknown' : String(r.status);
  if (st === 'delivered') return attemptsOf(r) <= 1 ? 'delivered_first' : 'delivered_later';
  if (RTO.has(st)) return 'rto';
  return 'open';
}
const addressReason = (r) => !!(r.ndr_reason && ADDRESS_REASON.test(String(r.ndr_reason)));
function labelOf(outcome, reasonIsAddress) {
  if (outcome === 'delivered_first') return 'good';
  if (outcome === 'rto' && reasonIsAddress) return 'bad';
  return 'unclear';
}

// One output row from a database row (shipment_tracking joined to orders_master).
function prep(r) {
  const outcome = outcomeOf(r), reason = addressReason(r);
  const full = fullAddressOf(r);
  return {
    order: r.order_name || '', placed_at: r.placed_at ? new Date(r.placed_at).toISOString() : '',
    address1: r.shipping_address1 || '', address2: r.shipping_address2 || '', city: r.shipping_city || '', state: r.shipping_province || '', pincode: String(r.shipping_zip || '').replace(/\D/g, '').slice(0, 6),
    full_address: full, chars: full.length, words: full.trim() ? full.trim().split(/\s+/).length : 0,
    crm_says_short: isShortAddress(full) ? 1 : 0, crm_short_flag: r.address_is_short ? 1 : 0, address_was_fixed: r.address_fixed ? 1 : 0,
    courier: r.courier || r.courier_name || '', status: r.status || '', attempts: attemptsOf(r), ndr_reason: r.ndr_reason || '',
    outcome, address_reason: reason ? 1 : 0, label: labelOf(outcome, reason), payment: r.is_cod === false ? 'prepaid' : 'cod',
  };
}
const COLUMNS = ['order', 'placed_at', 'address1', 'address2', 'city', 'state', 'pincode', 'full_address', 'chars', 'words', 'crm_says_short', 'crm_short_flag', 'address_was_fixed', 'courier', 'status', 'attempts', 'ndr_reason', 'outcome', 'address_reason', 'label', 'payment'];

const cell = (v) => { const s = String(v === null || v === undefined ? '' : v).replace(/\r?\n/g, ' '); return /[",]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
// CSV with a byte-order mark so Excel reads Hindi / Marathi / Bengali names correctly.
function toCsv(rows) { return '﻿' + [COLUMNS.join(',')].concat(rows.map((x) => COLUMNS.map((c) => cell(x[c])).join(','))).join('\r\n') + '\r\n'; }

function summary(rows) { const c = { good: 0, bad: 0, unclear: 0 }; rows.forEach((x) => { c[x.label]++; }); return { rows: rows.length, ...c }; }

// All shipments (one per AWB) with their order's address. includeOpen: also the ones still moving.
// payment: 'cod' (default) | 'prepaid' | 'all'. Prepaid orders ship with no confirmation call, so nobody fixed their address: the clean test of what a short address does.
const PAYMENT_SQL = { cod: 't.is_cod IS NOT FALSE', prepaid: 't.is_cod = FALSE', all: 'TRUE' };
async function load(db, { includeOpen = false, payment = 'cod' } = {}) {
  const where = PAYMENT_SQL[payment] || PAYMENT_SQL.cod;
  const rows = await db(`SELECT t.order_name, t.placed_at, t.courier, o.courier_name, t.status, t.found, t.ofd_days, t.ndr_reason, t.is_cod,
      o.shipping_address1, o.shipping_address2, o.shipping_city, COALESCE(NULLIF(o.shipping_province, ''), t.ship_state) AS shipping_province,
      COALESCE(NULLIF(o.shipping_zip, ''), t.ship_pincode) AS shipping_zip, o.address_is_short, o.address_fixed
    FROM shipment_tracking t JOIN orders_master o ON o.id = t.order_id
    WHERE ${where} ORDER BY t.placed_at DESC LIMIT 20000`);
  const out = rows.map(prep);
  return includeOpen ? out : out.filter((x) => x.outcome !== 'open');
}

module.exports = { prep, toCsv, summary, load, outcomeOf, labelOf, addressReason, COLUMNS, ADDRESS_REASON };
