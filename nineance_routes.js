// 9ance cloud dialer for the CALL CENTRE (not Aman): click-to-call, agent mapping, call tracking, recordings and reports. Replaces the Callyzer sync (callyzer_routes.js, removed).
// Wiring (server.js): const nineance = require('./nineance_routes')({ db, dbOne }); pass nineance.afterDisposition to cc_routes; nineance.mount(app) after cc_routes (so /api/cc needs a login and /api/admin needs admin);
// setInterval(nineance.tick, 60000) pulls 9ance's call history every minute. Everything is off until NINEANCE_EMAIL and NINEANCE_PASSWORD are set.
const nin = require('./lib/nineance');
const flowDb = require('./lib/ccFlowDb');
const ndb = require('./lib/nineanceDb');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const istToday = () => new Date(Date.now() + 19800000).toISOString().slice(0, 10);
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

module.exports = function setup({ db, dbOne, client = nin.createClient() }) {
  const S = () => nin.settings();
  const lastClick = new Map();                                    // order + agent -> time, so a double click cannot ring two calls

  const send = (res, err) => {
    // Our own refusals keep their status. Anything 9ance answers (401, 403, 400 ...) becomes 502: the admin page treats 401/403 from us as "not logged in / not admin" and wipes the screen.
    const status = err && err.userFacing && err.status >= 400 && err.status < 600 ? err.status : (err && err.status >= 400 ? 502 : 500);
    if (!(err && err.userFacing)) console.error('[9ance]', err && err.message);
    res.status(status === 0 ? 502 : status).json({ error: err && err.message ? String(err.message).slice(0, 300) : 'Server error' });
  };
  const user = (status, message) => Object.assign(new Error(message), { status, userFacing: true });
  const needConfig = () => { if (!S().configured) throw user(503, '9ance is not set up yet (NINEANCE_JWT / NINEANCE_SERVICE_TOKEN are missing).'); };

  async function tick() {
    if (!S().configured || tick.busy) return;
    tick.busy = true;
    try {
      await ndb.ensureTables(db);
      const r = await ndb.syncRecent(db, client);
      if (r.fetched) console.log(`[9ance] call history: ${r.fetched} calls read, ${r.linked} matched to orders`);
    } catch (e) {
      console.error('[9ance] history sync failed:', e.message);
      await ndb.setState(db, 'last_error', String(e.message).slice(0, 200)).catch(() => {});
    } finally { tick.busy = false; }
  }

  // The agent's outcome from the CRM goes onto their 9ance call. Never throws, never blocks the CRM.
  async function afterDisposition(ev) {
    try {
      if (!S().configured || !S().pushDisposition || !ev || !ev.agent || ev.agent.role === 'aman') return;
      await ndb.pushDisposition(db, client, { crm_agent_id: ev.agent.id, order_id: ev.order_id, disposition: ev.disposition, notes: ev.notes, callback_at: ev.callback_at });
    } catch (e) { console.error('[9ance] outcome not copied:', e.message); }
  }

  // The dial template barely changes, so it is fetched once and kept for a few minutes rather than
  // asked for on every dial. NINEANCE_BROWSER_PHONE_URL skips the fetch entirely.
  let tplCache = { at: 0, url: null };
  async function dialTemplate() {
    const s = S();
    if (s.browserPhoneUrl) return s.browserPhoneUrl;
    if (tplCache.url && Date.now() - tplCache.at < 10 * 60000) return tplCache.url;
    try {
      needConfig();
      const cfg = await client.softphoneConfig();
      const bp = (cfg && cfg.browser_phone) || {};
      if (bp.enabled === false) throw user(503, '9ance has not enabled the browser phone for this account.');
      const url = s.browserPhoneIdentity === 'shared' ? (bp.dial_url_template_with_client || bp.dial_url_template) : bp.dial_url_template;
      if (!url) throw user(503, '9ance did not return a browser phone address for this account.');
      tplCache = { at: Date.now(), url };
      return url;
    } catch (e) {
      // 9ance unreachable, or answering badly: carry on with the address that worked last rather
      // than stopping the whole floor from calling. Only a first run with nothing cached fails.
      if (tplCache.url) { console.error('[9ance] browser phone address not refreshed, using the last one:', e.message); return tplCache.url; }
      throw e;
    }
  }

  // Everything /api/cc/call checks before it rings: the call centre only, a real lead, not on the Do
  // Not Call list, theirs to work, not locked by somebody else, and a usable number.
  async function guardLead(req) {
    const a = req.agent;
    if (a.role === 'aman') throw user(403, 'The cloud dialer is for the call centre only.');
    const id = req.body && req.body.order_id;
    if (!UUID_RE.test(String(id))) throw user(400, 'Invalid order_id');
    const o = await dbOne(`SELECT id, customer_phone, assigned_to, confirmation_status, dnc, lead_locked_by FROM orders_master WHERE id = $1`, [id]);
    if (!o) throw user(404, 'Lead not found');
    if (o.dnc) throw user(400, 'This customer is on the Do Not Call list.');
    if (o.assigned_to !== 'CC' && a.role !== 'admin') throw user(403, 'This lead belongs to the in-house team.');
    if (o.lead_locked_by && o.lead_locked_by !== a.display_name) throw user(409, 'Being handled by ' + o.lead_locked_by + '.');
    const phone = nin.normPhone(o.customer_phone);
    if (phone.length !== 10) throw user(400, 'This order has no valid phone number.');
    return { agent: a, id, phone };
  }

  function mount(app) {
    // ------------------------------------------------------------ call centre: browser phone
    // The caller talks through 9ance's own page in a popup, so no handset and no SIM. The dial is
    // written to cc_flow_dials here, the moment the button is pressed: the fast flow report measures
    // "called within 3 minutes" from that row, and the call itself only reaches us a minute later
    // through the history sync.
    app.post('/api/cc/call/browser', async (req, res) => {
      try {
        const s = S();
        if (!s.browserPhone) throw user(503, 'The browser phone is switched off (NINEANCE_BROWSER_PHONE).');
        const { agent, id, phone } = await guardLead(req);
        const key = id + ':' + agent.id, t = lastClick.get(key) || 0;
        if (Date.now() - t < 20000) throw user(429, 'A call to this customer was just started. Please wait a few seconds.');
        lastClick.set(key, Date.now());
        if (lastClick.size > 500) for (const [k, v] of lastClick) if (Date.now() - v > 60000) lastClick.delete(k);
        let url;
        try { url = nin.dialUrl(await dialTemplate(), phone); }
        catch (e) { lastClick.delete(key); throw (e && e.userFacing) ? e : user(502, e.message); }
        // The page opens the window before it asks us, so it already knows whether the browser
        // allowed it. A blocked window means no call was placed: recording a dial then would tell
        // the fast flow report the customer was called when nobody spoke to them.
        const opened = !(req.body && req.body.popup_open === false);
        if (opened) {
          try { await flowDb.logDial(db, id, agent.display_name); } catch (e) { console.error('[9ance] dial not logged:', e.message); }
        } else {
          lastClick.delete(key);                                    // let them retry the moment pop-ups are allowed
        }
        res.json({ success: true, dial_url: url, dial_logged: opened, message: 'Opening the dialer. Use your headset.' });
      } catch (err) { send(res, err); }
    });

    // ------------------------------------------------------------ call centre: click-to-call
    app.post('/api/cc/call', async (req, res) => {
      try {
        const a = req.agent;
        if (a.role === 'aman') throw user(403, 'The cloud dialer is for the call centre only.');
        needConfig();
        const id = req.body && req.body.order_id;
        if (!UUID_RE.test(String(id))) throw user(400, 'Invalid order_id');
        await ndb.ensureTables(db);
        const o = await dbOne(`SELECT id, customer_phone, assigned_to, confirmation_status, dnc, lead_locked_by FROM orders_master WHERE id = $1`, [id]);
        if (!o) throw user(404, 'Lead not found');
        if (o.dnc) throw user(400, 'This customer is on the Do Not Call list.');
        if (o.assigned_to !== 'CC' && a.role !== 'admin') throw user(403, 'This lead belongs to the in-house team.');
        if (o.lead_locked_by && o.lead_locked_by !== a.display_name) throw user(409, 'Being handled by ' + o.lead_locked_by + '.');
        const phone = nin.normPhone(o.customer_phone);
        if (phone.length !== 10) throw user(400, 'This order has no valid phone number.');
        const agent = await ndb.agentFor(db, a.id);
        if (!agent) throw user(409, 'Your 9ance agent is not linked to your login yet. Ask the admin to map it (Admin > Call tracking > Agents).');
        const key = id + ':' + a.id, t = lastClick.get(key) || 0;
        if (Date.now() - t < 20000) throw user(429, 'A call to this customer was just started. Please wait a few seconds.');
        lastClick.set(key, Date.now());
        if (lastClick.size > 500) for (const [k, v] of lastClick) if (Date.now() - v > 60000) lastClick.delete(k);
        let r;
        try {
          r = await client.clickToCall({ customer_number: phone, agent_id: agent.agent_uuid, lead_id: S().sendLeadId ? id : undefined, wait_seconds: S().waitSeconds });
        } catch (e) { lastClick.delete(key); throw e; }
        if (!r || r.success === false || !r.call_id) { lastClick.delete(key); throw user(502, (r && (r.message || r.detail)) || '9ance did not start the call.'); }
        await ndb.recordInitiated(db, { call_id: r.call_id, provider_call_id: r.provider_call_id, agent, crm_agent_id: a.id, order_id: id, customer_number: phone });
        res.json({ success: true, call_id: r.call_id, message: 'Your phone will ring first, then the customer is connected.' });
      } catch (err) { send(res, err); }
    });

    // The agent's own recent calls (optionally for one order), so the call centre can see what was dialled.
    app.get('/api/cc/call/mine', async (req, res) => {
      try {
        if (req.agent.role === 'aman') throw user(403, 'The cloud dialer is for the call centre only.');
        const q = { crm_agent_id: req.agent.id, limit: 50 };
        if (UUID_RE.test(String(req.query.order_id || ''))) q.order_id = req.query.order_id; else q.from = istToday();
        const rows = await ndb.listCalls(db, q);
        res.json({ configured: S().configured, calls: rows.map(c => ({ call_id: c.call_id, order_name: c.order_name, customer_number: c.customer_number, status: c.status, connected: c.connected, talk_secs: c.talk_secs, at: c.started_at || c.initiated_at })) });
      } catch (err) { send(res, err); }
    });
    // ------------------------------------------------------------ call centre: call logs
    // What the floor needs when a customer rings back or an order is disputed: every call the call
    // centre made on a day, which order it belonged to, and the recording. Aman is not part of this.
    app.get('/api/cc/call/log', async (req, res) => {
      try {
        if (req.agent.role === 'aman') throw user(403, 'The call log is for the call centre only.');
        await ndb.ensureTables(db);
        const from = isDay(req.query.from) ? req.query.from : istToday();
        const to = isDay(req.query.to) ? req.query.to : from;
        const q = { from, to, limit: 500 };
        if (req.query.phone) q.phone = req.query.phone;
        if (req.query.agent) q.agent = String(req.query.agent).slice(0, 80);
        if (UUID_RE.test(String(req.query.order_id || ''))) q.order_id = req.query.order_id;
        if (req.query.connected === '1' || req.query.connected === '0') q.connected = req.query.connected;
        if (req.query.mine === '1') q.crm_agent_id = req.agent.id;        // the caller's own calls only
        const rows = await ndb.listCalls(db, q);
        res.json({
          configured: S().configured, from, to,
          calls: rows.map(c => ({
            call_id: c.call_id, order_id: c.order_id, order_name: c.order_name, customer_name: c.customer_name,
            customer_number: c.customer_number, agent_name: c.agent_name, direction: c.direction,
            status: c.status, connected: c.connected, talk_secs: c.talk_secs, ring_secs: c.ring_secs,
            disposition: c.disposition, has_recording: c.has_recording, at: c.started_at || c.initiated_at,
          })),
        });
      } catch (err) { send(res, err); }
    });
    // The recording itself, streamed straight through from 9ance: nothing is stored here, and the id
    // must already be a call we hold, so this cannot be used to fish for other tenants' recordings.
    app.get('/api/cc/call/recording/:id', async (req, res) => {
      try {
        if (req.agent.role === 'aman') throw user(403, 'The call log is for the call centre only.');
        needConfig();
        const row = await dbOne(`SELECT call_id FROM nineance_calls WHERE call_id = $1`, [String(req.params.id).slice(0, 80)]);
        if (!row) throw user(404, 'Call not found');
        const r = await client.recording(row.call_id, req.query.download === '1');
        if (r.headers && r.headers['content-type']) res.setHeader('Content-Type', r.headers['content-type']);
        if (req.query.download === '1') res.setHeader('Content-Disposition', 'attachment; filename="call-' + row.call_id + '.mp3"');
        r.data.on('error', () => res.end());
        r.data.pipe(res);
      } catch (err) { send(res, err); }
    });
    // Is the dialer ready for this login? (the call button uses it to explain a missing mapping before the click)
    app.get('/api/cc/call/ready', async (req, res) => {
      try {
        const s = S();
        if (req.agent.role === 'aman') return res.json({ ready: false, reason: 'in_house', mode: 'phone' });
        // The browser phone needs no agent mapping - 9ance's page signs the caller in itself - and
        // no account either when the address is pinned, which is how it runs on a dev machine.
        if (s.browserPhone && (s.browserPhoneUrl || s.configured)) return res.json({ ready: true, mode: 'browser' });
        if (!s.configured) return res.json({ ready: false, reason: 'not_configured', mode: 'phone' });
        await ndb.ensureTables(db);
        const agent = await ndb.agentFor(db, req.agent.id);
        res.json(agent ? { ready: true, mode: 'phone' } : { ready: false, reason: 'not_mapped', mode: 'phone' });
      } catch (err) { send(res, err); }
    });

    // ------------------------------------------------------------ admin
    app.get('/api/admin/9ance/status', async (req, res) => {
      try {
        const s = S();
        const out = { configured: s.configured, base: s.base, push_disposition: s.pushDisposition, send_lead_id: s.sendLeadId, token: client._state() };
        if (s.configured) {
          await ndb.ensureTables(db);
          const [ag, calls, last, err] = await Promise.all([db(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE crm_agent_id IS NOT NULL)::int AS mapped FROM nineance_agents`),
            db(`SELECT COUNT(*)::int AS n, MIN(COALESCE(started_at, initiated_at)) AS first FROM nineance_calls`), ndb.getState(db, 'last_sync_at'), ndb.getState(db, 'last_error')]);
          Object.assign(out, { agents: ag[0], calls: calls[0], last_sync_at: last, last_error: err || null });
        }
        res.json(out);
      } catch (err) { send(res, err); }
    });
    app.post('/api/admin/9ance/test', async (req, res) => {
      try { needConfig(); const d = await client.testConnection(); res.json({ success: !!(d && d.success !== false), result: d }); } catch (err) { send(res, err); }
    });
    app.get('/api/admin/9ance/agents', async (req, res) => { try { await ndb.ensureTables(db); res.json(await ndb.agentsView(db)); } catch (err) { send(res, err); } });
    app.post('/api/admin/9ance/agents/sync', async (req, res) => {
      try {
        needConfig(); await ndb.ensureTables(db);
        const sync = await client.syncAgents().catch(e => { throw e; });
        await client.syncDids().catch(() => null);                 // numbers are optional for click-to-call (the agent's own default is used)
        const saved = await ndb.saveAgents(db, await client.listAgents());
        res.json({ success: true, synced: saved, provider: sync });
      } catch (err) { send(res, err); }
    });
    app.post('/api/admin/9ance/agents/assign', async (req, res) => {
      try {
        const agentUuid = String((req.body && req.body.agent_uuid) || ''), crm = req.body && req.body.crm_agent_id ? String(req.body.crm_agent_id) : null;
        if (!agentUuid) throw user(400, 'agent_uuid is required');
        if (crm) {
          if (!UUID_RE.test(crm)) throw user(400, 'Invalid crm_agent_id');
          const who = await dbOne(`SELECT role, is_active FROM agents WHERE id = $1`, [crm]);
          if (!who || !who.is_active) throw user(404, 'CRM login not found');
          if (who.role === 'aman') throw user(400, 'Aman does not use the cloud dialer (call centre only).');
        }
        await ndb.ensureTables(db);
        if (!(await ndb.assign(db, agentUuid, crm))) throw user(404, '9ance agent not found. Sync agents first.');
        res.json({ success: true });
      } catch (err) { send(res, err); }
    });
    app.post('/api/admin/9ance/sync', async (req, res) => {
      try {
        needConfig();
        const days = Math.min(Math.max(Number(req.body && req.body.days) || 1, 1), 30);
        res.json({ success: true, ...(await ndb.syncRecent(db, client, { days })) });
      } catch (err) { send(res, err); }
    });
    app.get('/api/admin/9ance/calls', async (req, res) => {
      try { res.json(await ndb.listCalls(db, { from: isDay(req.query.from) ? req.query.from : undefined, to: isDay(req.query.to) ? req.query.to : undefined, agent: req.query.agent, phone: req.query.phone, direction: req.query.direction, connected: req.query.connected })); }
      catch (err) { send(res, err); }
    });
    app.get('/api/admin/9ance/stats', async (req, res) => {
      try {
        const from = isDay(req.query.from) ? req.query.from : istToday(), to = isDay(req.query.to) ? req.query.to : from;
        const [s, i] = await Promise.all([ndb.stats(db, from, to), ndb.confirmedWithoutCall(db, from, to)]);
        res.json({ from, to, ...s, confirmed_without_call: i });
      } catch (err) { send(res, err); }
    });
    // Recording: 9ance proxies it and checks permission on every request, so the service login must be an admin there. Streamed through, nothing is stored.
    app.get('/api/admin/9ance/recording/:id', async (req, res) => {
      try {
        needConfig();
        const row = await dbOne(`SELECT call_id FROM nineance_calls WHERE call_id = $1`, [String(req.params.id).slice(0, 80)]);
        if (!row) throw user(404, 'Call not found');
        const r = await client.recording(row.call_id, req.query.download === '1');
        if (r.headers && r.headers['content-type']) res.setHeader('Content-Type', r.headers['content-type']);
        if (req.query.download === '1') res.setHeader('Content-Disposition', 'attachment; filename="call-' + row.call_id + '.mp3"');
        r.data.on('error', () => res.end());
        r.data.pipe(res);
      } catch (err) { send(res, err); }
    });
    // The standard outcomes on 9ance (once), so the outcome copied from the CRM is accepted there.
    app.post('/api/admin/9ance/dispositions/setup', async (req, res) => {
      try {
        needConfig();
        const have = new Set((await client.listDispositions()).map(d => String(d.value || '').toLowerCase()));
        const created = [];
        for (const d of ndb.DISPOSITION_SET) if (!have.has(d.value)) { await client.createDisposition(d); created.push(d.value); }
        res.json({ success: true, created, already: ndb.DISPOSITION_SET.filter(d => have.has(d.value)).map(d => d.value) });
      } catch (err) { send(res, err); }
    });
    app.get('/api/admin/9ance/analytics', async (req, res) => {
      try { needConfig(); res.json(await client.agentAnalytics(isDay(req.query.date) ? req.query.date : istToday())); } catch (err) { send(res, err); }
    });
    app.get('/api/admin/9ance/live', async (req, res) => { try { needConfig(); res.json(await client.liveCalls()); } catch (err) { send(res, err); } });
  }

  return { mount, tick, afterDisposition, configured: () => S().configured, client };
};
