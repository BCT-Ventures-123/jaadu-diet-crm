// Agent OS control room, product profiles, the Today screen and the link auditor. Mounted after cc_routes.js: /api/admin/* is admin-only.
const os = require('./lib/agentOs');
const links = require('./lib/waLinkAuditor');
const productsLib = require('./lib/products');
const cfg = require('./lib/config');

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

module.exports = function mountAgentOs(app, { db }) {
  const wrap = (fn) => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { if (!e.status) console.error('[AgentOS]', e.message); res.status(e.status || 500).json({ error: e.status ? e.message : 'Could not load this. Has the latest migration run?' }); }
  };

  app.get('/api/admin/agent-os/registry', wrap(async () => ({
    agents: (await os.registry(db)).map(a => ({ ...a, server_switch: a.env_flag ? (process.env[a.env_flag] === undefined ? 'not set' : /^(true|on|1)$/i.test(process.env[a.env_flag]) ? 'on' : 'set') : null })),
    runs: await db(`SELECT agent_name, COUNT(*)::int AS runs, COUNT(*) FILTER (WHERE status = 'error')::int AS errors, MAX(created_at) AS last_run, SUM(est_cost_inr)::float AS cost_inr FROM agent_runs WHERE created_at > NOW() - INTERVAL '7 days' GROUP BY 1 ORDER BY 1`),
    sync: await db(`SELECT name, value, updated_at FROM nineance_state WHERE name IN ('last_sync_at','last_error')`).catch(() => []),
  })));

  app.post('/api/admin/agent-os/registry/:key/mode', wrap(async (req) => {
    const mode = (req.body || {}).mode;
    if (!['off', 'rules'].includes(mode)) throw bad('mode must be off or rules');
    const r = await os.setMode(db, String(req.params.key).slice(0, 80), mode, req.agent.display_name);
    if (!r) throw bad('No such agent, or it is not built yet', 404);
    return { success: true, ...r };
  }));

  app.get('/api/admin/agent-os/products', wrap(async () => ({ products: await db(`SELECT key, name, rubric, lexicon, price_tolerance, pass_score, links, active, updated_at FROM product_profiles ORDER BY key`) })));
  app.post('/api/admin/agent-os/products', wrap(async (req) => {
    const p = req.body || {};
    const key = String(p.key || '').toLowerCase();
    if (!/^[a-z0-9_]{3,40}$/.test(key) || !p.name) throw bad('key (a-z, 0-9, _) and name are required');
    if (!Array.isArray(p.rubric) || !p.rubric.length || p.rubric.some(i => !i.key || !i.label || !Array.isArray(i.any) || !(Number(i.weight) > 0))) throw bad('rubric items need key, label, weight and a list of words');
    if (p.rubric.reduce((s, i) => s + Number(i.weight), 0) !== 100) throw bad('rubric weights must add up to 100');
    if (!p.lexicon || typeof p.lexicon !== 'object') throw bad('lexicon is required');
    await db(`INSERT INTO product_profiles (key, name, rubric, lexicon, price_tolerance, pass_score, links) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, rubric = EXCLUDED.rubric, lexicon = EXCLUDED.lexicon, price_tolerance = EXCLUDED.price_tolerance, pass_score = EXCLUDED.pass_score, links = EXCLUDED.links, updated_at = NOW()`,
      [key, String(p.name).slice(0, 80), JSON.stringify(p.rubric), JSON.stringify(p.lexicon), Number(p.price_tolerance ?? 5), Number(p.pass_score ?? 80), JSON.stringify(Array.isArray(p.links) ? p.links.slice(0, 50) : [])]);
    return { success: true, key };
  }));

  // What needs action now. Every count is the length of the list sent with it.
  app.get('/api/admin/agent-os/today', wrap(async () => {
    const guard = require('./lib/queueGuard').notBlacklisted('o');
    const cutoff = await db(`SELECT o.order_name, o.total_price, o.assigned_to, o.call_attempts, COALESCE(o.shopify_created_at, o.created_at) AS order_at FROM orders_master o
       WHERE o.confirmation_status = 'pending' AND o.order_status = 'new' AND UPPER(COALESCE(o.payment_method, 'COD')) = 'COD' AND o.total_price >= $1 AND COALESCE(o.dnc, FALSE) = FALSE AND COALESCE(o.is_duplicate, FALSE) = FALSE AND ${guard}
         AND ${productsLib.callableSql('o')} AND COALESCE(o.shopify_created_at, o.created_at) >= GREATEST($2::timestamptz, NOW() - INTERVAL '7 days')
         AND COALESCE(o.shopify_created_at, o.created_at) < ((NOW() AT TIME ZONE 'Asia/Kolkata')::date + TIME '14:00') AT TIME ZONE 'Asia/Kolkata'
       ORDER BY order_at LIMIT 1000`, [productsLib.MIN_PRICE, cfg.CALLING_STARTED_ON + 'T00:00:00+05:30']);
    const overdue = await db(`SELECT o.order_name, o.callback_at, o.assigned_to, o.callback_note FROM orders_master o
       WHERE o.confirmation_status = 'pending' AND o.order_status = 'new' AND o.callback_at < NOW() - INTERVAL '15 minutes' AND COALESCE(o.dnc, FALSE) = FALSE ORDER BY o.callback_at LIMIT 500`);
    const flags = await db(`SELECT f.flag_type, f.evidence, f.created_at, f.order_id, o.order_name, o.shipped_at, a.display_name AS caller FROM qa_flags f LEFT JOIN orders_master o ON o.id = f.order_id LEFT JOIN agents a ON a.id = f.crm_agent_id
       WHERE f.status = 'open' AND f.severity = 'fatal' ORDER BY f.created_at DESC LIMIT 300`).catch(() => []);
    return { as_of: new Date().toISOString(), pending_cutoff: cutoff, overdue_callbacks: overdue, fatal_flags: flags, ship_holds: flags.filter(f => f.flag_type === 'fake_confirm' && !f.shipped_at) };
  }));

  app.get('/api/admin/wa/link-audits', wrap(async () => ({
    enabled: os.on(process.env.WA_LINK_AUDIT_ENABLED),
    rows: await db(`SELECT kind, source, url, http_status, problem, detail, created_at FROM wa_link_audits WHERE run_id = (SELECT run_id FROM wa_link_audits ORDER BY id DESC LIMIT 1) ORDER BY problem, kind`),
  })));
  // A button press is an explicit request, so it runs even while the daily schedule is off. It sends no message.
  app.post('/api/admin/wa/link-audits/run', wrap(async () => { const r = await links.run(db); return { checked: r.checked, problems: r.problems }; }));
};
