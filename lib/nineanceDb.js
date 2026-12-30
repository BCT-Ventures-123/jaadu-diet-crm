// Database side of the 9ance call-centre dialer (client in lib/nineance.js).
//   nineance_agents: the 9ance agents (synced) and which CRM call-centre login each one is mapped to.
//   nineance_calls:  every call: those started from the CRM (click-to-call) and those pulled from 9ance's call history, with recording flag, talk time and the outcome.
// Nothing here changes orders_master; the call centre's outcomes still go through /api/cc/lead/disposition.
const { callFromApi, normPhone, didFromAgent } = require('./nineance');

let ready = false;
async function ensureTables(db) {
  if (ready) return;
  await db(`CREATE TABLE IF NOT EXISTS nineance_agents (
    agent_uuid TEXT PRIMARY KEY, provider_agent_id TEXT, name TEXT, phone TEXT, extension TEXT, is_active BOOLEAN NOT NULL DEFAULT TRUE, status TEXT,
    did_id TEXT, did_number TEXT, did_last10 TEXT, did_source TEXT,
    crm_agent_id UUID, synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  // The table predates the DID columns on every database that is already live, and CREATE TABLE
  // IF NOT EXISTS does not add them, so widen it here. Additive and idempotent.
  for (const col of ['did_id TEXT', 'did_number TEXT', 'did_last10 TEXT', 'did_source TEXT']) {
    await db(`ALTER TABLE nineance_agents ADD COLUMN IF NOT EXISTS ${col}`);
  }
  await db(`CREATE UNIQUE INDEX IF NOT EXISTS nineance_agents_crm_idx ON nineance_agents (crm_agent_id) WHERE crm_agent_id IS NOT NULL`);
  await db(`CREATE TABLE IF NOT EXISTS nineance_calls (
    call_id TEXT PRIMARY KEY, provider_call_id TEXT, direction TEXT, status TEXT, call_result TEXT, agent_uuid TEXT, agent_name TEXT, crm_agent_id UUID, order_id UUID,
    customer_number TEXT, from_number TEXT, to_number TEXT, did_number TEXT, started_at TIMESTAMPTZ, answered_at TIMESTAMPTZ, ended_at TIMESTAMPTZ,
    duration_secs INT NOT NULL DEFAULT 0, ring_secs INT NOT NULL DEFAULT 0, talk_secs INT NOT NULL DEFAULT 0, connected BOOLEAN NOT NULL DEFAULT FALSE, has_recording BOOLEAN NOT NULL DEFAULT FALSE,
    disposition TEXT, disposition_sent TEXT, disposition_error TEXT, source TEXT NOT NULL DEFAULT 'sync', initiated_at TIMESTAMPTZ, synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  for (const col of ['true_connected BOOLEAN', 'audio_bytes INTEGER', 'audio_valid BOOLEAN', `qa_status TEXT NOT NULL DEFAULT 'pending'`]) await db(`ALTER TABLE nineance_calls ADD COLUMN IF NOT EXISTS ${col}`);
  await db(`CREATE INDEX IF NOT EXISTS nineance_calls_started_idx ON nineance_calls (started_at DESC)`);
  await db(`CREATE INDEX IF NOT EXISTS nineance_calls_order_idx ON nineance_calls (order_id)`);
  await db(`CREATE INDEX IF NOT EXISTS nineance_calls_cust_idx ON nineance_calls (customer_number)`);
  await db(`CREATE INDEX IF NOT EXISTS nineance_calls_agent_idx ON nineance_calls (crm_agent_id, started_at DESC)`);
  await db(`CREATE TABLE IF NOT EXISTS nineance_state (name TEXT PRIMARY KEY, value TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  ready = true;
}

async function getState(db, name) { const r = await db(`SELECT value FROM nineance_state WHERE name = $1`, [name]); return r[0] ? r[0].value : null; }
async function setState(db, name, value) {
  await db(`INSERT INTO nineance_state (name, value) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [name, value == null ? null : String(value)]);
}

// ---------------------------------------------------------------- agents
async function saveAgents(db, list) {
  let n = 0;
  for (const a of list || []) {
    if (!a || !a.id) continue;
    const d = didFromAgent(a);
    await db(`INSERT INTO nineance_agents (agent_uuid, provider_agent_id, name, phone, extension, is_active, status, did_id, did_number, did_last10, did_source, synced_at)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW())
              ON CONFLICT (agent_uuid) DO UPDATE SET provider_agent_id = EXCLUDED.provider_agent_id, name = EXCLUDED.name, phone = EXCLUDED.phone, extension = EXCLUDED.extension,
                is_active = EXCLUDED.is_active, status = EXCLUDED.status,
                did_id = EXCLUDED.did_id, did_number = EXCLUDED.did_number, did_last10 = EXCLUDED.did_last10, did_source = EXCLUDED.did_source, synced_at = NOW()`,
      [String(a.id), a.provider_agent_id ? String(a.provider_agent_id) : null, String(a.name || '').slice(0, 80) || null, a.phone ? String(a.phone).slice(0, 30) : null,
        a.extension ? String(a.extension).slice(0, 20) : null, a.is_active !== false, a.status ? String(a.status).slice(0, 20) : null,
        d.did_id, d.did_number, d.did_last10, d.did_source]);
    n++;
  }
  return n;
}
// One 9ance agent per CRM login and the other way round. crmAgentId null = unmap.
async function assign(db, agentUuid, crmAgentId) {
  if (crmAgentId) await db(`UPDATE nineance_agents SET crm_agent_id = NULL WHERE crm_agent_id = $1 AND agent_uuid <> $2`, [crmAgentId, agentUuid]);
  const r = await db(`UPDATE nineance_agents SET crm_agent_id = $2 WHERE agent_uuid = $1 RETURNING agent_uuid`, [agentUuid, crmAgentId || null]);
  return r.length > 0;
}
const agentFor = async (db, crmAgentId) => (await db(`SELECT * FROM nineance_agents WHERE crm_agent_id = $1 AND is_active`, [crmAgentId]))[0] || null;
// For the admin screen: every 9ance agent with the CRM login it is mapped to, plus the CRM logins that can be mapped (call centre, and admin for testing; never Aman).
async function agentsView(db) {
  const agents = await db(`SELECT n.*, a.display_name AS crm_name, a.username AS crm_username FROM nineance_agents n LEFT JOIN agents a ON a.id = n.crm_agent_id ORDER BY n.name`);
  const crm = await db(`SELECT id, display_name, username, role FROM agents WHERE is_active AND role IN ('agent', 'admin') ORDER BY role DESC, display_name`);
  return { agents, crm_agents: crm, unmapped_crm: crm.filter(c => c.role === 'agent' && !agents.some(a => a.crm_agent_id === c.id)).map(c => c.display_name) };
}

// ---------------------------------------------------------------- calls
const COLS = ['call_id', 'provider_call_id', 'direction', 'status', 'call_result', 'agent_uuid', 'agent_name', 'crm_agent_id', 'order_id', 'customer_number', 'from_number', 'to_number', 'did_number',
  'started_at', 'answered_at', 'ended_at', 'duration_secs', 'ring_secs', 'talk_secs', 'connected', 'has_recording', 'disposition', 'source', 'initiated_at'];
async function upsertCall(db, r) {
  const ZERO = ['duration_secs', 'ring_secs', 'talk_secs'], FALSY = ['connected', 'has_recording'];     // NOT NULL columns: a missing value means 0 / false
  const vals = COLS.map(c => (r[c] === undefined || r[c] === null ? (ZERO.includes(c) ? 0 : FALSY.includes(c) ? false : null) : r[c]));
  await db(`INSERT INTO nineance_calls (${COLS.join(', ')}, true_connected, synced_at) VALUES (${COLS.map((_, i) => '$' + (i + 1)).join(', ')}, ${(Number(r.talk_secs) || 0) > 0}, NOW())
    ON CONFLICT (call_id) DO UPDATE SET
      provider_call_id = COALESCE(EXCLUDED.provider_call_id, nineance_calls.provider_call_id), direction = EXCLUDED.direction, status = COALESCE(NULLIF(EXCLUDED.status, ''), nineance_calls.status),
      call_result = COALESCE(EXCLUDED.call_result, nineance_calls.call_result), agent_uuid = COALESCE(EXCLUDED.agent_uuid, nineance_calls.agent_uuid), agent_name = COALESCE(EXCLUDED.agent_name, nineance_calls.agent_name),
      crm_agent_id = COALESCE(nineance_calls.crm_agent_id, EXCLUDED.crm_agent_id), order_id = COALESCE(nineance_calls.order_id, EXCLUDED.order_id),
      customer_number = COALESCE(nineance_calls.customer_number, EXCLUDED.customer_number), from_number = COALESCE(EXCLUDED.from_number, nineance_calls.from_number),
      to_number = COALESCE(EXCLUDED.to_number, nineance_calls.to_number), did_number = COALESCE(EXCLUDED.did_number, nineance_calls.did_number),
      started_at = COALESCE(EXCLUDED.started_at, nineance_calls.started_at), answered_at = COALESCE(EXCLUDED.answered_at, nineance_calls.answered_at), ended_at = COALESCE(EXCLUDED.ended_at, nineance_calls.ended_at),
      duration_secs = GREATEST(EXCLUDED.duration_secs, nineance_calls.duration_secs), ring_secs = GREATEST(EXCLUDED.ring_secs, nineance_calls.ring_secs), talk_secs = GREATEST(EXCLUDED.talk_secs, nineance_calls.talk_secs),
      connected = GREATEST(EXCLUDED.talk_secs, nineance_calls.talk_secs) > 0, true_connected = GREATEST(EXCLUDED.talk_secs, nineance_calls.talk_secs) > 0, has_recording = EXCLUDED.has_recording OR nineance_calls.has_recording,
      disposition = COALESCE(EXCLUDED.disposition, nineance_calls.disposition), synced_at = NOW()`, vals);
}

// A click-to-call the agent just started from the CRM. The row exists at once, so the call is tracked even before 9ance's history shows it.
async function recordInitiated(db, { call_id, provider_call_id, agent, crm_agent_id, order_id, customer_number }) {
  await upsertCall(db, { call_id: String(call_id), provider_call_id: provider_call_id ? String(provider_call_id) : null, direction: 'outbound', status: 'initiated', agent_uuid: agent.agent_uuid, agent_name: agent.name || null,
    crm_agent_id, order_id, customer_number: normPhone(customer_number) || null, connected: false, has_recording: false, source: 'click', initiated_at: new Date().toISOString() });
}

// Calls with no order yet (history rows, or calls made outside the CRM): the customer's latest order with that phone.
async function linkOrders(db) {
  const r = await db(`UPDATE nineance_calls c SET order_id = sub.oid
    FROM (SELECT DISTINCT ON (c2.call_id) c2.call_id AS cid, o.id AS oid FROM nineance_calls c2
          JOIN orders_master o ON RIGHT(REGEXP_REPLACE(COALESCE(o.customer_phone, ''), '[^0-9]', '', 'g'), 10) = c2.customer_number
          WHERE c2.order_id IS NULL AND c2.customer_number IS NOT NULL AND COALESCE(c2.started_at, c2.initiated_at) > NOW() - INTERVAL '4 days'
          ORDER BY c2.call_id, o.created_at DESC) sub
    WHERE c.call_id = sub.cid RETURNING c.call_id`);
  return r.length;
}

// Pull 9ance's call history into nineance_calls. Default: from a little before the last successful sync (first run: 3 days). days = a manual back-fill.
async function syncRecent(db, client, { days = null, maxPages = 20, now = new Date() } = {}) {
  await ensureTables(db);
  const last = await getState(db, 'last_sync_at');
  const since = days ? new Date(now.getTime() - days * 86400e3) : (last ? new Date(new Date(last).getTime() - 15 * 60000) : new Date(now.getTime() - 3 * 86400e3));
  const map = new Map((await db(`SELECT agent_uuid, crm_agent_id FROM nineance_agents`)).map(a => [a.agent_uuid, a.crm_agent_id]));
  let fetched = 0, pages = 0;
  for (let page = 1; page <= maxPages; page++) {
    const r = await client.listCalls({ since: since.toISOString(), page, page_size: 100, ...(page === 1 ? { sync: 1 } : {}) });
    pages++;
    for (const raw of r.rows) {
      const c = callFromApi(raw);
      if (!c) continue;
      fetched++;
      await upsertCall(db, { ...c, crm_agent_id: c.agent_uuid ? (map.get(c.agent_uuid) || null) : null, source: 'sync' });
    }
    if (!r.next && r.rows.length < 100) break;
    if (!r.rows.length) break;
  }
  const linked = await linkOrders(db);
  await setState(db, 'last_sync_at', now.toISOString());
  await setState(db, 'last_error', '');
  return { fetched, pages, linked, since: since.toISOString() };
}

// ---------------------------------------------------------------- reports
const DAY = `(COALESCE(c.started_at, c.initiated_at) AT TIME ZONE 'Asia/Kolkata')::date`;
async function stats(db, from, to) {
  await ensureTables(db);
  const p = [from, to];
  const summary = (await db(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE c.direction = 'outbound')::int AS outbound, COUNT(*) FILTER (WHERE c.direction = 'inbound')::int AS inbound,
      COUNT(*) FILTER (WHERE c.direction = 'outbound' AND c.connected)::int AS connected, COUNT(*) FILTER (WHERE c.direction = 'outbound' AND NOT c.connected)::int AS not_connected,
      COALESCE(SUM(c.talk_secs), 0)::int AS talk_secs, COALESCE(ROUND(AVG(c.talk_secs) FILTER (WHERE c.connected)), 0)::int AS avg_talk_secs,
      COUNT(DISTINCT c.agent_name)::int AS active_agents, COUNT(DISTINCT c.customer_number)::int AS unique_customers, COUNT(*) FILTER (WHERE c.has_recording)::int AS recorded
    FROM nineance_calls c WHERE ${DAY} BETWEEN $1::date AND $2::date`, p))[0];
  const by_agent = await db(`SELECT COALESCE(c.agent_name, 'Unknown') AS agent, COUNT(*) FILTER (WHERE c.direction = 'outbound')::int AS outbound, COUNT(*) FILTER (WHERE c.direction = 'inbound')::int AS inbound,
      COUNT(*) FILTER (WHERE c.direction = 'outbound' AND c.connected)::int AS connected, COUNT(*) FILTER (WHERE c.direction = 'outbound' AND NOT c.connected)::int AS not_connected,
      COALESCE(SUM(c.talk_secs), 0)::int AS talk_secs, COALESCE(ROUND(AVG(c.talk_secs) FILTER (WHERE c.connected)), 0)::int AS avg_talk_secs, COUNT(DISTINCT c.order_id)::int AS orders_called
    FROM nineance_calls c WHERE ${DAY} BETWEEN $1::date AND $2::date GROUP BY 1 ORDER BY outbound DESC`, p);
  return { summary, by_agent };
}

// Integrity check for the call centre: a "confirmed" outcome by a call-centre agent with no connected call on 9ance for that order (the customer's number, or the order, within the day before).
// Counted only from the first CRM click-to-call onwards, so the days before go-live never show up as "no call".
async function confirmedWithoutCall(db, from, to) {
  await ensureTables(db);
  const g = (await db(`SELECT MIN(COALESCE(started_at, initiated_at)) AS t FROM nineance_calls WHERE source = 'click'`))[0];
  if (!g || !g.t) return { golive: null, checked: 0, rows: [] };
  const rows = await db(`SELECT l.created_at, l.agent_name, o.order_name, o.customer_phone, x.calls, x.connected_calls
    FROM lead_call_log l JOIN agents a ON a.id = l.agent_id AND a.role = 'agent' JOIN orders_master o ON o.id = l.order_id
    CROSS JOIN LATERAL (SELECT COUNT(*)::int AS calls, COUNT(*) FILTER (WHERE c.connected)::int AS connected_calls FROM nineance_calls c
        WHERE c.crm_agent_id = l.agent_id AND c.direction = 'outbound' AND (c.order_id = l.order_id OR c.customer_number = RIGHT(REGEXP_REPLACE(COALESCE(o.customer_phone, ''), '[^0-9]', '', 'g'), 10))
          AND COALESCE(c.started_at, c.initiated_at) BETWEEN l.created_at - INTERVAL '1 day' AND l.created_at + INTERVAL '5 minutes') x
    WHERE l.disposition = 'confirmed' AND l.created_at >= $3 AND (l.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date
    ORDER BY l.created_at DESC LIMIT 500`, [from, to, g.t]);
  return { golive: g.t, checked: rows.length, rows: rows.filter(r => !r.connected_calls) };
}

async function listCalls(db, q = {}) {
  await ensureTables(db);
  const w = [], p = [];
  const add = (sql, v) => { p.push(v); w.push(sql.replace('$$', () => '$' + p.length)); };
  if (q.from) add(`${DAY} >= $$::date`, q.from);
  if (q.to) add(`${DAY} <= $$::date`, q.to);
  if (q.agent) add(`c.agent_name = $$`, q.agent);
  if (q.phone) add(`c.customer_number = $$`, normPhone(q.phone));
  if (q.direction) add(`c.direction = $$`, q.direction);
  if (q.connected === '1' || q.connected === '0') add(`c.connected = $$`, q.connected === '1');
  if (q.order_id) add(`c.order_id = $$`, q.order_id);
  if (q.crm_agent_id) add(`c.crm_agent_id = $$`, q.crm_agent_id);
  return db(`SELECT c.*, o.order_name, o.customer_name FROM nineance_calls c LEFT JOIN orders_master o ON o.id = c.order_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''}
             ORDER BY COALESCE(c.started_at, c.initiated_at) DESC LIMIT ${Math.min(Number(q.limit) || 500, 1000)}`, p);
}

// ---------------------------------------------------------------- outcome copied to the 9ance call
const DISPOSITION_SET = [
  { value: 'confirmed', label: 'Confirmed', color: '#4CAF50' }, { value: 'cancelled', label: 'Cancelled', color: '#F44336' }, { value: 'dnp', label: 'Did not pick up', color: '#FF9800' },
  { value: 'callback', label: 'Callback', color: '#9C27B0' }, { value: 'address_fix', label: 'Address fixed', color: '#2196F3' }, { value: 'wrong_number', label: 'Wrong number', color: '#795548' },
  { value: 'dnc', label: 'Do not call', color: '#607D8B' }, { value: 'escalated', label: 'Escalated', color: '#FFC107' },
];
// The agent's CRM outcome goes onto their latest call to that order (last 6 hours, not yet marked). Best effort: a 9ance refusal is stored on the call and never touches the order.
async function pushDisposition(db, client, ev) {
  await ensureTables(db);
  const row = (await db(`SELECT call_id FROM nineance_calls WHERE crm_agent_id = $1 AND order_id = $2 AND direction = 'outbound' AND disposition_sent IS NULL
      AND COALESCE(started_at, initiated_at) > NOW() - INTERVAL '6 hours' ORDER BY COALESCE(started_at, initiated_at) DESC LIMIT 1`, [ev.crm_agent_id, ev.order_id]))[0];
  if (!row) return { pushed: false, reason: 'no_call' };
  try {
    await client.disposition(row.call_id, { disposition: ev.disposition, notes: ev.notes, follow_up_at: ev.callback_at ? new Date(ev.callback_at).toISOString() : undefined });
    await db(`UPDATE nineance_calls SET disposition_sent = $2, disposition = COALESCE(disposition, $2), disposition_error = NULL WHERE call_id = $1`, [row.call_id, ev.disposition]);
    return { pushed: true, call_id: row.call_id };
  } catch (e) {
    await db(`UPDATE nineance_calls SET disposition_sent = 'error', disposition_error = $2 WHERE call_id = $1`, [row.call_id, String(e.message).slice(0, 200)]);
    return { pushed: false, reason: 'error', error: e.message };
  }
}

module.exports = { ensureTables, getState, setState, saveAgents, assign, agentFor, agentsView, upsertCall, recordInitiated, linkOrders, syncRecent, stats, confirmedWithoutCall, listCalls, pushDisposition, DISPOSITION_SET };
