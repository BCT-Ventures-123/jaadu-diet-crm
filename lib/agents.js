// The four agents. All are rule based (no paid AI service), OFF unless their env flag is set, and none of them calls, messages or cancels anything.
// Every run is written to agent_runs.
const fs = require('fs'), path = require('path');
const AGENTS = [
  { name: 'prioritizer', env: 'AGENT_PRIORITIZER_ENABLED', title: 'Lead Prioritizer', does: 'Orders the calling lists by tier and records the ranking.' },
  { name: 'report_audit', env: 'AGENT_REPORT_AUDIT_ENABLED', title: 'Report Integrity Auditor', does: 'Runs the report checks and hides numbers that break one.' },
  { name: 'wa_optimizer', env: 'AGENT_WA_OPTIMIZER_ENABLED', title: 'WhatsApp Copy Advisor', does: 'Weekly reading of message results. Suggests; never changes a message.' },
  { name: 'auto_qa', env: 'AGENT_AUTO_QA_ENABLED', title: 'Auto-QA (stub)', does: 'Accepts call recording records. Scoring starts once a telephony provider sends transcripts.' },
];
const enabled = (name, env = process.env) => /^(1|true|on)$/i.test(String(env[AGENTS.find(a => a.name === name).env] || '').trim());

let ready = false;
async function ensureTable(db) {
  if (ready) return;
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '010_agent_runs.sql'), 'utf8').replace(/^--.*$/gm, '');
  for (const part of sql.split(';').map(s => s.trim()).filter(Boolean)) await db(part);
  ready = true;
}
const _reset = () => { ready = false; };

async function logRun(db, { agent, target = null, decision = {}, status, ms = null, cost = 0, mode = 'rules' }) {
  await ensureTable(db);
  await db('INSERT INTO agent_runs (agent_name, mode, target_id, decision_json, status, latency_ms, est_cost_inr) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [agent, mode, target, JSON.stringify(decision), status, ms, cost]);
}

// Runs one agent if its flag is on. An error is recorded, never thrown.
async function guarded(db, name, env, work) {
  if (!enabled(name, env)) return { skipped: 'flag_off' };
  const t = Date.now();
  try { return await work(t); } catch (err) {
    console.error(`[AGENT ${name}]`, err.message);
    await logRun(db, { agent: name, decision: { error: String(err.message).slice(0, 300) }, status: 'error', ms: Date.now() - t }).catch(() => {});
    return { error: err.message };
  }
}

const runPrioritizer = (db, now = new Date(), env = process.env) => guarded(db, 'prioritizer', env, async (t) => {
  const lists = await require('./ccFlowDb').lists(db, now, env);
  const rows = [...lists.live, ...lists.backlog].filter(r => r.tier).sort((a, b) => require('./priority').compareTiers(a.tier, b.tier));
  const counts = {};
  for (const r of rows) counts[r.tier.label] = (counts[r.tier.label] || 0) + 1;
  await logRun(db, { agent: 'prioritizer', decision: { queue: rows.length, counts, top: rows.slice(0, 20).map(r => ({ order: r.order_name, tier: r.tier.label, attempts: r.tier.attempts })) }, status: 'ok', ms: Date.now() - t });
  return { queue: rows.length };
});

const runAuditor = (db, now = new Date(), env = process.env) => guarded(db, 'report_audit', env, async (t) => {
  const audit = require('./reportAudit'), myWork = require('./myWork');
  const run = await audit.runAll(db, now);
  const failures = run.results.flatMap(r => r.failures.map(f => ({ ...f, report: r.report })));
  for (const who of ['cc', 'aman']) failures.push(...audit.auditMyWork(await myWork.load(db, now, who)).map(f => ({ ...f, report: 'My work ' + who })));
  await logRun(db, { agent: 'report_audit', decision: { checked: run.results.length + 2, failures: failures.slice(0, 20), total: failures.length }, status: failures.length ? 'blocked' : 'ok', ms: Date.now() - t });
  return { ok: !failures.length };
});

// What each WhatsApp template led to: a send gets the credit when it was the last message before a WhatsApp confirmation.
const WA_SQL = `
  WITH sent AS (SELECT send_id, order_id, template_key, sent_at FROM wa_messages WHERE NOT is_test AND status = 'sent' AND sent_at >= $1),
  win AS (SELECT DISTINCT ON (s.order_id) s.send_id FROM sent s JOIN orders_master o ON o.id = s.order_id
           WHERE o.confirmation_status = 'confirmed' AND o.confirmed_by = 'whatsapp' AND s.sent_at <= o.confirmed_at ORDER BY s.order_id, s.sent_at DESC)
  SELECT s.template_key AS template, COUNT(*)::int AS sent, COUNT(w.send_id)::int AS confirmed FROM sent s LEFT JOIN win w ON w.send_id = s.send_id GROUP BY 1 ORDER BY 1`;

// Pure: the suggestions that the numbers support. Small samples give none.
// Only order-confirmation messages are judged: delivery, failed-delivery and prepaid messages do not ask to confirm a COD order.
// Languages are compared only through the CRM's own A/B test (same states, split at random), never against all English sends,
// which include the states that get English only.
function waAdvice(stats, ab = null, minSent = 100) {
  const { KEYS, V2_KEYS } = require('./waBridge');
  const asks = new Set([...KEYS, ...V2_KEYS]);
  const rate = (s) => Math.round(s.confirmed / s.sent * 1000) / 10;
  const rows = stats.filter(s => asks.has(s.template) && s.sent >= minSent).map(s => ({ ...s, rate_pct: rate(s) }));
  const out = [], first = rows.find(r => r.template === KEYS[0]);
  for (const r of rows) {
    if (first && r !== first && r.rate_pct < first.rate_pct / 4) out.push({ template: r.template, text: `${r.template} confirms ${r.rate_pct.toFixed(1)}% of sends against ${first.rate_pct.toFixed(1)}% for the first message. Try a shorter text with one clear button.` });
  }
  const verdict = String((ab && ab.verdict_confirmed_24h) || '');
  if (/^(regional|English) is better/.test(verdict)) {
    const better = verdict.startsWith('regional') ? 'The regional language' : 'English';
    out.push({ template: 'm2_language', text: `${better} does better on message 2 in the same states: confirmed within 24 hours, regional ${ab.regional.confirmed_24h_pct.toFixed(1)}% against English ${ab.english.confirmed_24h_pct.toFixed(1)}%. Consider sending it to everyone in those states.` });
  }
  return { rows, suggestions: out };
}
const runWaOptimizer = (db, now = new Date(), env = process.env) => guarded(db, 'wa_optimizer', env, async (t) => {
  const bridge = require('./waBridge');
  await bridge.ensureTables(db);
  await ensureTable(db);
  const stats = await db(WA_SQL, [new Date(now.getTime() - 30 * 864e5)]);
  const { rows, suggestions } = waAdvice(stats, await bridge.abReport(db, now, 30));
  const open = new Set((await db(`SELECT target_id FROM agent_runs WHERE agent_name = 'wa_optimizer' AND status = 'awaiting_approval'`)).map(r => r.target_id));
  for (const s of suggestions.filter(x => !open.has(x.template))) await logRun(db, { agent: 'wa_optimizer', target: s.template, decision: { recommendation: s.text }, status: 'awaiting_approval', ms: Date.now() - t });
  await logRun(db, { agent: 'wa_optimizer', decision: { templates: rows, suggestions: suggestions.length }, status: 'ok', ms: Date.now() - t });
  return { suggestions: suggestions.length };
});

// A call recording record from a telephony provider. Phone numbers and names are not stored.
async function acceptRecording(db, body = {}) {
  const callId = String(body.call_id || body.CallSid || body.uuid || '').slice(0, 80);
  if (!callId) return { ok: false, error: 'call_id is required' };
  const url = String(body.recording_url || body.RecordingUrl || '');
  await logRun(db, { agent: 'auto_qa', target: callId, status: 'awaiting_transcript', decision: {
    provider: String(body.provider || 'unknown').slice(0, 30), seconds: Number(body.duration_seconds || body.CallDuration) || null,
    recording_url: /^https:\/\//.test(url) ? url.slice(0, 500) : null,
    checks: { dpdp_notice: null, greeting: null, objection_handling: null, prohibited_claims: null } } });
  return { ok: true };
}

async function status(db, env = process.env) {
  await ensureTable(db);
  const rows = await db(`SELECT agent_name, MAX(created_at) AS last_run, COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours')::int AS runs_24h,
      COUNT(*) FILTER (WHERE status = 'error' AND created_at > NOW() - INTERVAL '24 hours')::int AS errors_24h,
      COALESCE(SUM(est_cost_inr) FILTER (WHERE created_at > NOW() - INTERVAL '30 days'), 0)::float AS cost_30d FROM agent_runs GROUP BY 1`);
  const by = new Map(rows.map(r => [r.agent_name, r]));
  return AGENTS.map(a => ({ name: a.name, title: a.title, does: a.does, flag: a.env, on: enabled(a.name, env), last_run: null, runs_24h: 0, errors_24h: 0, cost_30d: 0, ...by.get(a.name) }));
}

async function recent(db, { agent = '', state = '' } = {}) {
  await ensureTable(db);
  return db(`SELECT id, agent_name, mode, target_id, decision_json, status, latency_ms, est_cost_inr::float AS est_cost_inr, created_at FROM agent_runs
              WHERE ($1 = '' OR agent_name = $1) AND ($2 = '' OR status = $2) ORDER BY id DESC LIMIT 60`, [agent, state]);
}
const awaiting = (db) => recent(db, { state: 'awaiting_approval' });

// Approving only records the owner's decision; no message or setting changes by itself.
async function decide(db, id, approve, by) {
  await ensureTable(db);
  const rows = await db(`UPDATE agent_runs SET status = $2, decision_json = decision_json || $3::jsonb WHERE id = $1 AND status = 'awaiting_approval' RETURNING id`,
    [id, approve ? 'approved' : 'dismissed', JSON.stringify({ decided_by: by, decided_at: new Date().toISOString() })]);
  return rows.length > 0;
}

module.exports = { AGENTS, enabled, ensureTable, _reset, logRun, guarded, runPrioritizer, runAuditor, runWaOptimizer, waAdvice, acceptRecording, status, recent, awaiting, decide };