// Admin Overview: the last 7 full days at a glance. Read-only; it never changes an order.
// Same base as the Daily report: real COD tea orders (no prepaid, no test or fee orders), held by the call centre or Aman.
const productsLib = require('./products');

const GOAL = 95, DAYS = 7, TZ = 'Asia/Kolkata';
const BUCKET = 'bct-jaadu-crm-backups', STALE_HOURS = 30;   // the dump runs nightly at 02:30 IST
const OPEN = ['pending', 'unreachable'];

const ROWS_SQL = `
  SELECT o.id, o.order_name, o.confirmation_status AS status, COALESCE(o.is_duplicate,FALSE) AS is_duplicate,
         (COALESCE(o.shopify_created_at, o.created_at) AT TIME ZONE '${TZ}')::date::text AS day,
         right(regexp_replace(COALESCE(o.customer_phone,''), '\\D', '', 'g'), 10) AS phone
    FROM orders_master o
   WHERE COALESCE(o.shopify_created_at, o.created_at) >= $1 AND COALESCE(o.shopify_created_at, o.created_at) < $2
     AND o.assigned_to IN ('CC','InHouse') AND UPPER(COALESCE(o.payment_method,'')) = 'COD' AND COALESCE(o.converted_to_prepaid,FALSE) = FALSE
     AND NOT (LOWER(TRIM(COALESCE(o.customer_name,''))) IN ('test test','test','test order','dummy') OR COALESCE(o.customer_name,'') ~* '^\\s*test\\M')
     AND o.total_price >= $3
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(o.line_items) = 'array' THEN o.line_items ELSE '[]'::jsonb END) li, unnest($4::text[]) p WHERE starts_with(COALESCE(li->>'title',''), p))
     AND ${productsLib.callableSql('o')}`;

const istDay = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: TZ });
const istMidnight = (iso) => new Date(iso + 'T00:00:00+05:30');

// The 7 full days before today (IST).
function window7(now = new Date()) {
  const end = istMidnight(istDay(now));
  const start = new Date(end.getTime() - DAYS * 864e5);
  return { start, end, from: istDay(start), to: istDay(new Date(end.getTime() - 1)) };
}

// rows: the base; confirmedPhones: phone -> ids of confirmed orders; ivrIds: orders the IVR has really tried
function build(rows, { confirmedPhones = new Map(), ivrIds = new Set() } = {}) {
  const count = (s) => rows.filter(r => r.status === s).length;
  const n = rows.length, confirmed = count('confirmed');
  const open = rows.filter(r => OPEN.includes(r.status));
  // a duplicate to decide: marked duplicate, still open, and the same customer already confirmed another order
  const dups = open.filter(r => r.is_duplicate && (confirmedPhones.get(r.phone) || []).some(id => id !== r.id));
  const dupIds = new Set(dups.map(r => r.id));
  return {
    orders: n, confirmed, cancelled: count('cancelled'), pending: count('pending'), unreachable: count('unreachable') + count('wrong_number'),
    confirmed_pct: n ? Math.round(confirmed / n * 1000) / 10 : null,
    goal: GOAL, need_for_goal: Math.max(0, Math.ceil(GOAL * n / 100) - confirmed),
    duplicates: dups.map(r => ({ order_name: r.order_name, day: r.day })).sort((a, b) => a.day.localeCompare(b.day) || String(a.order_name).localeCompare(String(b.order_name))),
    ivr_not_tried: open.filter(r => !dupIds.has(r.id) && !ivrIds.has(r.id)).length,
  };
}

// The newest dump in the backup bucket, read with the VM's own identity. Anything that fails is reported as unknown, never as fine.
async function lastBackup({ http = require('axios'), bucket = process.env.BACKUP_BUCKET, now = new Date() } = {}) {
  const name = String(bucket || BUCKET).replace(/^gs:\/\//, '').replace(/\/+$/, '');
  try {
    const t = await http.get('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', { headers: { 'Metadata-Flavor': 'Google' }, timeout: 3000 });
    const r = await http.get(`https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(name)}/o`, { params: { prefix: 'jaadu-', fields: 'items(timeCreated),nextPageToken', maxResults: 1000 }, headers: { Authorization: 'Bearer ' + t.data.access_token }, timeout: 8000 });
    const times = (r.data.items || []).map(i => new Date(i.timeCreated).getTime()).filter(Number.isFinite);
    if (!times.length) return { known: true, at: null, ok: false, copies: 0 };
    const at = Math.max(...times);
    return { known: true, at: new Date(at).toISOString(), ok: now.getTime() - at < STALE_HOURS * 3600e3, copies: times.length };
  } catch (e) {
    console.error('[Overview] could not read the backup list:', e.message);
    return { known: false, at: null, ok: false, copies: null };
  }
}

async function load(db, { now = new Date(), http } = {}) {
  const w = window7(now);
  const rows = await db(ROWS_SQL, [w.start, w.end, productsLib.MIN_PRICE, productsLib.ALLOWED_PREFIXES]);
  const open = rows.filter(r => OPEN.includes(r.status));
  const confirmedPhones = new Map();
  const phones = [...new Set(open.filter(r => r.is_duplicate && r.phone.length === 10).map(r => r.phone))];
  if (phones.length) {
    const found = await db(`SELECT id, right(regexp_replace(COALESCE(customer_phone,''), '\\D', '', 'g'), 10) AS phone FROM orders_master
                             WHERE confirmation_status = 'confirmed' AND created_at >= $1 AND right(regexp_replace(COALESCE(customer_phone,''), '\\D', '', 'g'), 10) = ANY($2)`,
      [new Date(w.start.getTime() - DAYS * 864e5), phones]);
    for (const f of found) { if (!confirmedPhones.has(f.phone)) confirmedPhones.set(f.phone, []); confirmedPhones.get(f.phone).push(f.id); }
  }
  let ivrIds = new Set(), ivrKnown = true;
  if (open.length) {
    try {
      ivrIds = new Set((await db(`SELECT DISTINCT order_id FROM ivr_calls WHERE order_id = ANY($1) AND NOT is_test AND status NOT IN ('skipped','failed','failed_system')`, [open.map(r => r.id)])).map(r => r.order_id));
    } catch (e) { ivrKnown = false; console.error('[Overview] could not read the IVR calls:', e.message); }
  }
  const out = build(rows, { confirmedPhones, ivrIds });
  if (!ivrKnown) out.ivr_not_tried = null;
  return { ...out, from: w.from, to: w.to, backup: await lastBackup({ http, now }), generated_at: now.toISOString() };
}

// The same "real COD tea order" test for other reports: $3 = minimum price, $4 = tea title prefixes.
const BASE_WHERE = ROWS_SQL.slice(ROWS_SQL.indexOf('AND o.assigned_to IN'));

module.exports = { load, build, lastBackup, window7, GOAL, BASE_WHERE };
