const test = require('node:test');
const assert = require('node:assert/strict');
const agents = require('../lib/agents');
const priority = require('../lib/priority');
const audit = require('../lib/reportAudit');
const work = require('../lib/myWork');
const ops = require('../lib/opsReport');
const flow = require('../lib/ccFlow');
const k = require('../lib/kpi');

const at = (day, hm) => new Date(`2026-12-${day}T${hm}:00+05:30`);
// a database that only records what it was asked
const fakeDb = (answer = () => []) => { const log = []; const db = async (q, p) => { log.push({ q, p }); return answer(q, p); }; db.log = log; return db; };
const inserts = (db) => db.log.filter(x => /INSERT INTO agent_runs/.test(x.q)).map(x => ({ agent: x.p[0], target: x.p[2], decision: JSON.parse(x.p[3]), status: x.p[4] }));

test('every agent is off unless its flag says so, and an off agent touches nothing', async () => {
  for (const a of agents.AGENTS) assert.equal(agents.enabled(a.name, {}), false);
  assert.equal(agents.enabled('prioritizer', { AGENT_PRIORITIZER_ENABLED: 'true' }), true);
  assert.equal(agents.enabled('prioritizer', { AGENT_PRIORITIZER_ENABLED: 'false' }), false);
  const db = fakeDb();
  for (const run of [agents.runPrioritizer, agents.runAuditor, agents.runWaOptimizer]) assert.deepEqual(await run(db, at('22', '10:00'), {}), { skipped: 'flag_off' });
  assert.equal(db.log.length, 0);
});

test('agent_runs: a run is written with every column, and a failing agent records an error instead of throwing', async () => {
  agents._reset();
  const db = fakeDb();
  await agents.logRun(db, { agent: 'report_audit', status: 'ok', ms: 12, decision: { total: 0 } });
  assert.ok(db.log.some(x => /CREATE TABLE IF NOT EXISTS agent_runs/.test(x.q)));
  assert.deepEqual(db.log.at(-1).p, ['report_audit', 'rules', null, '{"total":0}', 'ok', 12, 0]);
  const out = await agents.guarded(db, 'wa_optimizer', { AGENT_WA_OPTIMIZER_ENABLED: 'true' }, async () => { throw new Error('boom'); });
  assert.equal(out.error, 'boom');
  assert.equal(inserts(db).at(-1).status, 'error');
});

test('a recommendation can be decided once, and deciding only records it', async () => {
  let open = true;
  const db = fakeDb((q) => (/^UPDATE agent_runs/.test(q) ? (open ? (open = false, [{ id: 1 }]) : []) : []));
  assert.equal(await agents.decide(db, 1, true, 'Owner'), true);
  assert.equal(await agents.decide(db, 1, false, 'Owner'), false);
  assert.ok(!db.log.some(x => /orders_master|wa_messages/.test(x.q)));
});

test('recording webhook keeps no phone number and refuses a record without a call id', async () => {
  const db = fakeDb();
  assert.equal((await agents.acceptRecording(db, {})).ok, false);
  await agents.acceptRecording(db, { call_id: 'abc', from: '9999999999', customer_name: 'X', recording_url: 'http://insecure', duration_seconds: 42 });
  const row = inserts(db).at(-1);
  assert.deepEqual([row.target, row.status, row.decision.seconds, row.decision.recording_url], ['abc', 'awaiting_transcript', 42, null]);
  assert.ok(!/9999999999|customer/.test(JSON.stringify(row.decision)));
});

test('WhatsApp advice: only confirmation messages are judged, and languages only through the same-states test', () => {
  const stats = [{ template: 'confirm', sent: 400, confirmed: 100 }, { template: 'ofd_1', sent: 300, confirmed: 0 }, { template: 'ndr_1', sent: 300, confirmed: 0 },
    { template: 'prepaid_confirm', sent: 300, confirmed: 0 }, { template: 'm2_hi', sent: 200, confirmed: 50 }, { template: 'm2_en', sent: 200, confirmed: 20 }, { template: 'm3_en', sent: 200, confirmed: 2 }];
  assert.deepEqual(agents.waAdvice(stats).suggestions.map(s => s.template), ['m3_en']);
  const ab = { verdict_confirmed_24h: 'regional is better (95% sure)', regional: { confirmed_24h_pct: 30 }, english: { confirmed_24h_pct: 20 } };
  assert.match(agents.waAdvice(stats, ab).suggestions.at(-1).text, /regional 30\.0% against English 20\.0%/);
  assert.equal(agents.waAdvice([], { verdict_confirmed_24h: 'no clear difference yet' }).suggestions.length, 0);
});
test('tiers: waiting callback, then before 2 PM, then new, then retry; finished and aged last', () => {
  const morning = at('22', '10:00'), after = at('22', '15:00');
  const tier = (o, now) => priority.tierOf({ created_at: at('22', '09:00'), attempts: 0, ...o }, now, 4).tier;
  assert.equal(tier({ callback_at: at('22', '09:30') }, morning), 'P1');
  assert.equal(tier({ callback_at: at('23', '09:30') }, morning), 'LATER');
  assert.equal(tier({}, morning), 'P2');
  assert.equal(tier({}, after), 'NEW');
  assert.equal(tier({ attempts: 2 }, after), 'P3');
  assert.equal(tier({ attempts: 4 }, after), 'DONE');
  assert.equal(tier({ created_at: at('19', '09:00') }, after), 'AGED');
  assert.equal(priority.tierOf({ created_at: morning, attempts: 0, callback_at: at('22', '14:30') }, after).red, true);
  const rows = [{ attempts: 2 }, { attempts: 0 }, { created_at: at('19', '09:00') }, { callback_at: at('22', '14:00') }, { attempts: 1 }].map(o => priority.tierOf({ created_at: at('22', '09:00'), attempts: 0, ...o }, after));
  assert.deepEqual(rows.sort(priority.compareTiers).map(t => t.tier + t.attempts), ['P10', 'NEW0', 'P31', 'P32', 'AGED0']);
});

const order = (id, placed, extra = {}) => k.prepare({ id, placed, status: 'pending', team: 'CC', calls: [], ...extra });
const call = (day, hm, d = 'confirmed') => ({ t: at(day, hm), d, role: 'agent', who: 'A' });
const rows = () => [
  order(1, at('22', '09:00'), { status: 'confirmed', confirmed_at: at('22', '09:11'), confirmed_by: 'call_centre', calls: [call('22', '09:10')] }),
  order(2, at('22', '09:00'), { calls: [call('22', '09:30', 'ringing_no_response'), call('22', '12:30', 'ringing_no_response')] }),
  order(3, at('20', '09:00')),
  order(4, at('22', '08:00'), { status: 'confirmed', confirmed_at: at('22', '08:30'), confirmed_by: 'whatsapp' }),
];

test('team numbers: RPC, dial connectivity, yield, speed to lead and queue tiers', () => {
  const d = work.build(rows(), at('22', '16:00'), 'cc', {});
  assert.deepEqual([d.now.orders, d.now.called, d.now.connected, d.now.attempts, d.now.connected_dials], [3, 2, 1, 3, 1]);
  assert.deepEqual([d.now.rpc_pct, d.now.dial_pct, d.now.yield_100, d.today.stl_min, d.today.ttc_min], [50, 33.3, 33.3, 20, 11]);
  assert.equal(d.queue.reduce((n, r) => n + r.orders, 0), 2);
  assert.deepEqual(audit.auditMyWork(d), []);
});

test('each of the nine integrity checks catches its own fault', () => {
  const bad = (change) => { const d = work.build(rows(), at('22', '16:00'), 'cc', {}); change(d); return audit.auditMyWork(d).map(f => f.check); };
  assert.ok(bad(d => { d.slots[1].data.attempts = 0; }).includes('monotonic'));
  assert.ok(bad(d => { d.now.left_once++; }).includes('double counting'));
  assert.ok(bad(d => { d.now.cancelled++; }).includes('status partition'));
  assert.ok(bad(d => { d.now.connected = 99; }).includes('funnel'));
  assert.ok(bad(d => { d.now.confirmed_reached = 0; }).includes('human credit'));
  assert.ok(bad(d => { d.now.compliance_done = 5; }).includes('eligible denominator'));
  assert.ok(audit.auditRows([{ payment_method: 'COD', total_price: 100, line_items: [] }]).some(f => f.check === 'clean base'));
  assert.ok(bad(d => { d.today.orders++; }).includes('fresh/old isolation'));
  assert.ok(bad(d => { d.now.rpc_pct = 33.333; }).includes('format'));
});

test('owner view: the funnel never grows, and today is split by source', () => {
  const f = ops.funnel(rows(), at('22', '16:00'));
  assert.deepEqual(f.map(x => x.orders), [4, 3, 2, 2]);
  const h = ops.headline(rows(), at('22', '16:00'), flow.settings({}));
  assert.deepEqual([h.orders, h.confirmed, h.net_conversion_pct, h.by_source.whatsapp, h.dials, h.stl_min], [3, 2, 66.7, 1, 3, 20]);
});
