// Database side of the shipment tracker (rules in lib/shipTrack.js). Runs in the web service, where the Shiprocket login lives.
//   1. seed():  every AWB the CRM knows (orders_master.awb_number) from the last TRACK_DAYS days, plus the AWBs Shopify holds on fulfilled orders, go into shipment_tracking.
//   2. batch(): the shipments not finished yet (not delivered / RTO delivered / lost) are asked again from Shiprocket, never-checked first, then the longest unchecked.
//              A finished shipment is never asked again (the same saving the AWB Cache tab gave the Apps Script).
// Nothing here changes orders_master: the tracker only writes its own table, so it can never break the calling queues.
const st = require('./shipTrack');

const num = (v, d) => (v !== undefined && v !== '' && !isNaN(Number(v)) ? Number(v) : d);
function settings(env = process.env) {
  // days = 120 so the Delivery Attempts report can look back to October
  return { on: String(env.SHIP_TRACK || 'on').toLowerCase() !== 'off', days: num(env.SHIP_TRACK_DAYS, 120), batch: num(env.SHIP_TRACK_BATCH, 300), parallel: num(env.SHIP_TRACK_PARALLEL, 8), recheckMinutes: num(env.SHIP_TRACK_RECHECK_MINUTES, 60) };
}

async function ensureTables(db) {
  await db(`CREATE TABLE IF NOT EXISTS shipment_tracking (
    awb TEXT PRIMARY KEY, order_id UUID, order_name TEXT, is_cod BOOLEAN, courier TEXT, source TEXT DEFAULT 'shiprocket',
    found BOOLEAN, status TEXT, raw_status TEXT, pickup_at TIMESTAMPTZ, delivered_at TIMESTAMPTZ, rto_at TIMESTAMPTZ,
    ofd_days JSONB DEFAULT '[]', ndr_reason TEXT, last_event_at TIMESTAMPTZ, events JSONB DEFAULT '[]', terminal BOOLEAN DEFAULT FALSE,
    error TEXT, fails INTEGER DEFAULT 0, checked_at TIMESTAMPTZ, added_at TIMESTAMPTZ DEFAULT NOW(), placed_at TIMESTAMPTZ)`);
  await db(`ALTER TABLE shipment_tracking ADD COLUMN IF NOT EXISTS shipped_at TIMESTAMPTZ`);      // Delivery Attempts report: the courier's first in-transit scan
  await db(`ALTER TABLE shipment_tracking ADD COLUMN IF NOT EXISTS first_ofd_at TIMESTAMPTZ`);    // ... and the first out-for-delivery scan
  await db(`ALTER TABLE shipment_tracking ADD COLUMN IF NOT EXISTS ship_pincode TEXT`);          // from Shiprocket's own order list, for parcels with no CRM order
  await db(`ALTER TABLE shipment_tracking ADD COLUMN IF NOT EXISTS ship_state TEXT`);
  await db(`CREATE INDEX IF NOT EXISTS idx_ship_track_due ON shipment_tracking (terminal, checked_at)`);
  await db(`CREATE INDEX IF NOT EXISTS idx_ship_track_placed ON shipment_tracking (placed_at)`);
}

const IS_COD = `(UPPER(COALESCE(o.payment_method,'')) = 'COD' AND o.converted_to_prepaid IS NOT TRUE)`;

async function seed(db, s = settings()) {
  const r = await db(`INSERT INTO shipment_tracking (awb, order_id, order_name, is_cod, courier, placed_at)
      SELECT DISTINCT ON (TRIM(o.awb_number)) TRIM(o.awb_number), o.id, o.order_name, ${IS_COD}, o.courier_name, COALESCE(o.shopify_created_at, o.created_at)
      FROM orders_master o WHERE NULLIF(TRIM(o.awb_number), '') IS NOT NULL AND COALESCE(o.shopify_created_at, o.created_at) > NOW() - ($1 || ' days')::interval
      ORDER BY TRIM(o.awb_number), COALESCE(o.shopify_created_at, o.created_at) DESC
    ON CONFLICT (awb) DO UPDATE SET is_cod = EXCLUDED.is_cod, order_id = COALESCE(shipment_tracking.order_id, EXCLUDED.order_id) RETURNING (xmax = 0) AS added`, [String(s.days)]);
  return { from_crm: r.filter(x => x.added).length };
}

// The AWBs Shopify holds (fulfilled orders), for orders the courier webhook never linked. fetchPage(url) -> { orders, next }.
async function seedFromShopify(db, fetchPage, startUrl) {
  let url = startUrl, n = 0;
  for (let page = 0; page < 40 && url; page++) {
    const { orders, next } = await fetchPage(url);
    const pairs = [];
    for (const o of orders || []) for (const f of o.fulfillments || []) { const awb = String(f.tracking_number || '').trim(); if (awb) pairs.push([awb, String(o.id)]); }
    if (pairs.length) {
      const r = await db(`INSERT INTO shipment_tracking (awb, order_id, order_name, is_cod, courier, placed_at)
          SELECT p.awb, o.id, o.order_name, ${IS_COD}, o.courier_name, COALESCE(o.shopify_created_at, o.created_at)
          FROM unnest($1::text[], $2::text[]) AS p(awb, sid) JOIN orders_master o ON o.shopify_order_id::text = p.sid
        ON CONFLICT (awb) DO NOTHING RETURNING awb`, [pairs.map(p => p[0]), pairs.map(p => p[1])]);
      n += r.length;
    }
    url = next;
  }
  return { from_shopify: n };
}

// Every parcel Shiprocket itself holds (its order list, newest first), so the report does not depend on the AWB being saved on a CRM order.
// fetchPage(page) -> array of Shiprocket orders (200 a page). Stops at the first empty page, or when a whole page is older than the look-back. Existing rows are never overwritten:
// a known AWB only gets its missing pincode, state and order link filled in. Returns { from_shiprocket, pages, seen, error }.
async function seedFromShiprocket(db, fetchPage, s = settings(), maxPages = 150, pauseMs = 200) {
  const cutoff = Date.now() - s.days * 86400e3;
  let added = 0, seen = 0, pages = 0, error = null;
  for (let page = 1; page <= maxPages; page++) {
    let data;
    try { data = await fetchPage(page); }
    catch (e1) {
      try { data = await fetchPage(page); } catch (e2) { error = String(e2.message || e2).slice(0, 200); break; }
    }
    if (!Array.isArray(data) || !data.length) break;
    pages++;
    const rows = st.srOrderRows(data);
    seen += rows.length;
    if (rows.length) {
      const r = await db(`INSERT INTO shipment_tracking (awb, order_id, order_name, is_cod, courier, source, placed_at, ship_pincode, ship_state)
          SELECT p.awb, o.id, COALESCE(o.order_name, p.name), COALESCE(CASE WHEN o.id IS NOT NULL THEN ${IS_COD} END, p.cod), NULLIF(p.courier, ''), 'shiprocket',
                 COALESCE(o.shopify_created_at, o.created_at, p.placed), NULLIF(p.pin, ''), NULLIF(p.state, '')
          FROM unnest($1::text[], $2::text[], $3::boolean[], $4::text[], $5::timestamptz[], $6::text[], $7::text[]) AS p(awb, name, cod, courier, placed, pin, state)
          LEFT JOIN LATERAL (SELECT m.* FROM orders_master m WHERE p.name IS NOT NULL AND m.order_name = ANY(ARRAY[p.name, LTRIM(p.name, '#')]) ORDER BY m.created_at DESC LIMIT 1) o ON TRUE
          WHERE COALESCE(o.shopify_created_at, o.created_at, p.placed) > NOW() - ($8 || ' days')::interval
        ON CONFLICT (awb) DO UPDATE SET ship_pincode = COALESCE(shipment_tracking.ship_pincode, EXCLUDED.ship_pincode), ship_state = COALESCE(shipment_tracking.ship_state, EXCLUDED.ship_state),
          order_id = COALESCE(shipment_tracking.order_id, EXCLUDED.order_id), placed_at = COALESCE(shipment_tracking.placed_at, EXCLUDED.placed_at) RETURNING (xmax = 0) AS added`,
        [rows.map(x => x.awb), rows.map(x => x.name), rows.map(x => x.cod), rows.map(x => x.courier), rows.map(x => (x.placed ? x.placed.toISOString() : null)), rows.map(x => x.pin), rows.map(x => x.state), String(s.days)]);
      added += r.filter(x => x.added).length;
      const dated = rows.filter(x => x.placed);
      if (dated.length && dated.every(x => x.placed.getTime() < cutoff)) break;
    }
    if (data.length < 200) break;
    if (pauseMs) await new Promise(res => setTimeout(res, pauseMs));
  }
  return { from_shiprocket: added, pages, seen, error };
}

// One round: ask Shiprocket about the shipments that are due. track(awb) -> raw JSON (throws on a network or API error).
async function batch(db, track, s = settings(), now = new Date()) {
  const due = await db(`SELECT awb FROM shipment_tracking WHERE NOT terminal AND fails < 6 AND placed_at > NOW() - ($1 || ' days')::interval
      AND (checked_at IS NULL OR checked_at < NOW() - ($2 || ' minutes')::interval)
      ORDER BY checked_at NULLS FIRST, placed_at DESC LIMIT $3`, [String(s.days), String(s.recheckMinutes), s.batch]);
  let ok = 0, missing = 0, failed = 0;
  const queue = due.map(d => d.awb);
  async function worker() {
    while (queue.length) {
      const awb = queue.shift();
      try {
        const p = st.parse(await track(awb));
        if (!p.found) {
          missing++;
          await db(`UPDATE shipment_tracking SET found = FALSE, error = $2, fails = fails + 1, checked_at = NOW() WHERE awb = $1`, [awb, p.error]);
          continue;
        }
        ok++;
        await db(`UPDATE shipment_tracking SET found = TRUE, status = $2, raw_status = $3, courier = COALESCE(NULLIF($4, ''), courier), pickup_at = $5, delivered_at = $6, rto_at = $7,
            ofd_days = $8, ndr_reason = $9, last_event_at = $10, events = $11, terminal = $12, shipped_at = $13, first_ofd_at = $14, error = NULL, fails = 0, checked_at = NOW() WHERE awb = $1`,
          [awb, p.status, p.raw_status, p.courier, p.pickup_at, p.delivered_at, p.rto_at, JSON.stringify(p.ofd_days), p.ndr_reason, p.last_event_at, JSON.stringify(p.events), p.terminal, p.shipped_at, p.first_ofd_at]);
      } catch (e) {
        failed++;
        await db(`UPDATE shipment_tracking SET error = $2, fails = fails + 1, checked_at = NOW() WHERE awb = $1`, [awb, String(e.message || e).slice(0, 200)]).catch(() => {});
        if (/401|403|login/i.test(String(e.message))) { queue.length = 0; }   // the login is wrong: stop this round, do not burn every AWB
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, s.parallel) }, worker));
  return { asked: due.length, ok, not_found: missing, failed };
}

// The rows the report needs: everything still relevant to the chosen day (picked up, out, delivered or open around it).
async function rowsFor(db, day, s = settings()) {
  return db(`SELECT awb, order_name, is_cod, found, status, pickup_at, delivered_at, rto_at, ofd_days, ndr_reason, checked_at, terminal FROM shipment_tracking
      WHERE placed_at > ($1::date - ($2 || ' days')::interval)`, [day, String(s.days)]);
}

module.exports = { settings, ensureTables, seed, seedFromShopify, seedFromShiprocket, batch, rowsFor };
