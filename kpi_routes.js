// Checkpoint, admin and health pages. Mounted after cc_routes, which has already checked the login (and admin for /api/admin).
const kpi = require('./lib/kpi');
const channels = require('./lib/channelKpi');
const overview = require('./lib/overview');
const audit = require('./lib/reportAudit');
const agents = require('./lib/agents');
const crypto = require('crypto');

const RANGES = { today: 1, '7d': 7, '30d': 30 };
const CHECKLIST = [
  ['shopify', 'Shopify API token and webhook secret'],
  ['whatsapp', 'WhatsApp bridge key and Meta token'],
  ['ivr', 'IVR provider key and webhook secret'],
  ['dialer', '9ance dialer token'],
  ['google', 'Google service account key'],
  ['database', 'Database password'],
  ['session', 'CRM session secret'],
  ['logins', 'Admin, Aman and agent passwords'],
];

module.exports = function mountKpiRoutes(app, { db }) {
  const fail = (res, err) => { console.error('[KPI]', err.message); res.status(500).json({ error: 'Could not load this report' }); };
  const days = (req) => RANGES[req.query.range] || 1;
  // With the auditor on, a report that fails a check is not shown at all.
  const blocked = (failures) => (failures.length && agents.enabled('report_audit') ? { blocked: true, failures: failures.slice(0, 10) } : null);

  // Each team sees only its own numbers; the admin may pick.
  app.get('/api/cc/checkpoints', async (req, res) => {
    const role = req.agent.role;
    if (role === 'agent') return res.status(403).json({ error: 'Not allowed for your account' });
    const scope = role === 'aman' ? 'aman' : ['cc', 'aman', 'all'].includes(req.query.scope) ? req.query.scope : 'all';
    try { res.json(await kpi.report(db, { days: days(req), scope })); } catch (err) { fail(res, err); }
  });

  // A team's own day (lib/myWork.js): no other team or channel in it. The call centre sees its own, Aman his own, the admin either.
  app.get('/api/cc/my-work', async (req, res) => {
    const role = req.agent.role, who = role === 'aman' ? 'aman' : role === 'agent' ? 'cc' : req.query.team === 'aman' ? 'aman' : 'cc';
    try {
      const data = await require('./lib/myWork').load(db, new Date(), who);
      res.json(blocked(audit.auditMyWork(data)) || data);
    } catch (err) { fail(res, err); }
  });

  app.get('/api/admin/ops-report', async (req, res) => {
    try {
      const data = await require('./lib/opsReport').load(db);
      res.json(blocked(data.audit.failures) || data);
    } catch (err) { fail(res, err); }
  });

  // Agent Control Room (admin only, like every /api/admin route).
  app.get('/api/admin/agent-control', async (req, res) => {
    try {
      const [list, runs, waiting] = [await agents.status(db), await agents.recent(db, { agent: String(req.query.agent || ''), state: String(req.query.status || '') }), await agents.awaiting(db)];
      res.json({ agents: list, runs, waiting });
    } catch (err) { fail(res, err); }
  });
  app.post('/api/admin/agent-control/:id/decide', async (req, res) => {
    const id = Number(req.params.id), approve = req.body && req.body.approve;
    if (!Number.isInteger(id) || typeof approve !== 'boolean') return res.status(400).json({ error: 'Bad request' });
    try {
      if (!(await agents.decide(db, id, approve, req.agent.display_name))) return res.status(409).json({ error: 'Already decided' });
      res.json({ ok: true });
    } catch (err) { fail(res, err); }
  });

  // Call recording records from a telephony provider. Closed unless the agent is on AND a secret is set on the server.
  app.post('/webhook/call-recording', async (req, res) => {
    const secret = String(process.env.AGENT_QA_WEBHOOK_SECRET || '');
    if (!agents.enabled('auto_qa') || secret.length < 16) return res.status(404).json({ error: 'Not found' });
    const given = Buffer.from(String(req.get('x-webhook-secret') || '')), want = Buffer.from(secret);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return res.status(401).json({ error: 'Not allowed' });
    try { const out = await agents.acceptRecording(db, req.body || {}); res.status(out.ok ? 200 : 400).json(out); } catch (err) { fail(res, err); }
  });

  app.get('/api/admin/kpi', async (req, res) => {
    try {
      const now = new Date(), dates = kpi.daysBack(days(req), now), start = kpi.istStart(dates[0]);
      const rows = (await kpi.loadRows(db, start, now));
      const marks = await channels.marks(db, rows.map(r => r.id));
      const [whatsapp, ivr, heartbeat, late] = await Promise.all([
        channels.whatsapp(db, start, now, now), channels.ivr(db, start, now, now), channels.heartbeat(db, now),
        db(`SELECT COUNT(*) FILTER (WHERE outcome = 'ALREADY_CONFIRMED')::int AS late FROM confirm_attempts WHERE at >= $1`, [start]),
      ]);
      const all = kpi.combined(rows, marks, require('./lib/waBridge').langForState);
      const failures = [...audit.auditRows(rows), ...audit.auditAdmin(all), ...audit.auditWhatsApp(whatsapp), ...audit.auditIvr(ivr)];
      res.json({ from: dates[0], to: dates[dates.length - 1], ...all, late_duplicates: late[0].late, whatsapp, ivr, heartbeat, audit: audit.summary(failures) });
    } catch (err) { fail(res, err); }
  });

  async function ensureChecklist() {
    await db(`CREATE TABLE IF NOT EXISTS rotation_checklist (item TEXT PRIMARY KEY, done_at TIMESTAMPTZ, done_by TEXT)`);
  }
  app.get('/api/admin/health', async (req, res) => {
    try {
      await ensureChecklist();
      const done = new Map((await db('SELECT item, done_at, done_by FROM rotation_checklist WHERE done_at IS NOT NULL')).map(r => [r.item, r]));
      res.json({
        backup: await overview.lastBackup({}), ivr_heartbeat: await channels.heartbeat(db),
        rotation: CHECKLIST.map(([item, label]) => ({ item, label, done_at: done.get(item)?.done_at || null, done_by: done.get(item)?.done_by || null })),
      });
    } catch (err) { fail(res, err); }
  });
  // The last stored run of the integrity checks, and a button to run them now.
  app.get('/api/admin/audit', async (req, res) => {
    try {
      if (req.query.run === '1') return res.json(await audit.runAndStore(db));
      const [last] = await db('SELECT data FROM report_audit_runs ORDER BY id DESC LIMIT 1');
      res.json(last ? last.data : { ran_at: null, ok: null, results: [] });
    } catch (err) { fail(res, err); }
  });
  app.post('/api/admin/health/rotation', async (req, res) => {
    const { item, done } = req.body || {};
    if (!CHECKLIST.some(([i]) => i === item)) return res.status(400).json({ error: 'Unknown item' });
    try {
      await ensureChecklist();
      await db(`INSERT INTO rotation_checklist (item, done_at, done_by) VALUES ($1, $2, $3) ON CONFLICT (item) DO UPDATE SET done_at = EXCLUDED.done_at, done_by = EXCLUDED.done_by`,
        [item, done ? new Date() : null, done ? req.agent.display_name : null]);
      res.json({ ok: true });
    } catch (err) { fail(res, err); }
  });
};
