// Call quality, coaching and training. Mounted after cc_routes.js, which makes /api/admin/* admin-only and /api/cc/* login-only.
// Call-centre logins only ever see their own cards and scores, and only approved training clips.
const coach = require('./lib/coachingEngine');
const agentOs = require('./lib/agentOs');

const ID = /^\d{1,12}$/;
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

module.exports = function mountQa(app, { db }) {
  const wrap = (fn) => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { if (!e.status) console.error('[QA]', e.message); res.status(e.status || 500).json({ error: e.status ? e.message : 'Could not load this. Has the latest migration run?' }); }
  };
  const id = (req) => { if (!ID.test(req.params.id)) throw bad('Invalid id'); return req.params.id; };
  const who = (req) => req.agent.display_name;

  // the call table is created by the phone sync; make sure it is there before the screen joins to it
  const calls = () => require('./lib/nineanceDb').ensureTables(db);

  app.get('/api/admin/qa/scores', wrap(async () => (await calls(), {
    scores: await db(`SELECT s.id, s.call_id, s.score, s.passed, s.review_status, s.created_at, s.items_json, s.audio_metrics_json, s.llm_review_json, o.order_name, a.display_name AS caller, t.transcript_redacted, t.talk_secs
        FROM call_qa_scores s LEFT JOIN orders_master o ON o.id = s.order_id LEFT JOIN agents a ON a.id = s.crm_agent_id LEFT JOIN call_transcripts t ON t.call_id = s.call_id
       ORDER BY s.created_at DESC LIMIT 200`),
    queue: await db(`SELECT qa_status, COUNT(*)::int AS n FROM nineance_calls GROUP BY 1 ORDER BY 1`).catch(() => []),
    rules: await db(`SELECT id, flag_type, phrase, action, active, created_by FROM qa_lexicon_rules ORDER BY id DESC LIMIT 200`),
  })));

  // Uphold, or override with your own score. Override can also teach the scorer a phrase to look for.
  app.post('/api/admin/qa/scores/:id/review', wrap(async (req) => {
    const { action, note, score, add_phrase, flag_type } = req.body || {};
    if (!['uphold', 'override'].includes(action)) throw bad('action must be uphold or override');
    const n = action === 'override' && score !== undefined ? Number(score) : null;
    if (n !== null && !(Number.isInteger(n) && n >= 0 && n <= 100)) throw bad('score must be 0 to 100');
    const r = await db(`UPDATE call_qa_scores SET review_status = $2, reviewer = $3, review_note = $4, reviewed_at = NOW(), score = COALESCE($5, score),
        passed = CASE WHEN $5::int IS NULL THEN passed ELSE $5 >= 80 END WHERE id = $1 RETURNING call_id`, [id(req), action === 'uphold' ? 'upheld' : 'overridden', who(req), String(note || '').slice(0, 500), n]);
    if (!r.length) throw bad('No such score', 404);
    const phrase = String(add_phrase || '').trim().slice(0, 100);
    if (phrase) {
      if (!['medical_claim', 'rudeness'].includes(flag_type)) throw bad('flag_type must be medical_claim or rudeness to add a phrase');
      await db(`INSERT INTO qa_lexicon_rules (flag_type, phrase, action, created_by) VALUES ($1,$2,'add',$3) ON CONFLICT (flag_type, phrase, action) DO UPDATE SET active = TRUE`, [flag_type, phrase.toLowerCase(), who(req)]);
    }
    return { success: true };
  }));

  app.get('/api/admin/qa/flags', wrap(async (req) => ({
    flags: await db(`SELECT f.id, f.call_id, f.flag_type, f.severity, f.evidence, f.status, f.created_at, f.resolved_by, o.order_name, a.display_name AS caller
        FROM qa_flags f LEFT JOIN orders_master o ON o.id = f.order_id LEFT JOIN agents a ON a.id = f.crm_agent_id
       WHERE ($1 = 'all' OR f.status = 'open') ORDER BY (f.severity = 'fatal') DESC, f.created_at DESC LIMIT 300`, [req.query.status === 'all' ? 'all' : 'open']),
  })));

  app.post('/api/admin/qa/flags/:id/resolve', wrap(async (req) => {
    const action = (req.body || {}).action;
    if (!['uphold', 'dismiss'].includes(action)) throw bad('action must be uphold or dismiss');
    const r = await db(`UPDATE qa_flags SET status = $2, resolved_by = $3, resolved_at = NOW() WHERE id = $1 RETURNING flag_type, evidence, phrase`, [id(req), action === 'uphold' ? 'upheld' : 'dismissed', who(req)]);
    if (!r.length) throw bad('No such flag', 404);
    // Dismissing a wording flag teaches the scorer to ignore that same wording next time (not every use of the word).
    const f = r[0];
    if (action === 'dismiss' && ['medical_claim', 'rudeness'].includes(f.flag_type) && f.evidence) {
      await db(`INSERT INTO qa_lexicon_rules (flag_type, phrase, action, created_by) VALUES ($1,$2,'suppress',$3) ON CONFLICT (flag_type, phrase, action) DO UPDATE SET active = TRUE`, [f.flag_type, f.evidence.slice(0, 200), who(req)]);
    }
    return { success: true };
  }));

  // Queues the newest eligible calls. The overnight worker picks them up only when the two switches are on.
  app.post('/api/admin/qa/run-sample', wrap(async (req) => {
    const n = Math.max(1, Math.min(50, Number((req.body || {}).limit) || 20));
    await calls();
    const r = await db(`UPDATE nineance_calls SET qa_status = 'queued' WHERE call_id IN (SELECT call_id FROM nineance_calls WHERE qa_status IN ('pending','error') AND talk_secs >= $2 AND has_recording AND EXISTS (SELECT 1 FROM agents a WHERE a.id = crm_agent_id AND a.role = 'agent')
        AND started_at > NOW() - INTERVAL '7 days' ORDER BY started_at DESC LIMIT $1) RETURNING call_id`, [n, require('./lib/callTruthGate').limits().minTalkSecs]);
    return { queued: r.length, will_run: agentOs.on(process.env.AUDIO_QA_ENABLED) ? 'tonight 00:00-04:00 IST if the transcriber and scorer are on in Agent OS' : 'not until AUDIO_QA_ENABLED=true, or run scripts/qa_run.js by hand' };
  }));

  app.post('/api/admin/training/library/:id/approve', wrap(async (req) => {
    const status = (req.body || {}).reject ? 'rejected' : 'approved';
    const r = await db(`UPDATE training_library SET status = $2, approved_by = $3, approved_at = NOW() WHERE id = $1 RETURNING id`, [id(req), status, who(req)]);
    if (!r.length) throw bad('No such clip', 404);
    return { success: true, status };
  }));

  app.get('/api/admin/training/overview', wrap(async () => ({
    library: await db(`SELECT id, kind, score, excerpt, status, created_at FROM training_library ORDER BY created_at DESC LIMIT 100`),
    callers: await db(`SELECT a.display_name, a.is_certified, a.certified_at, (SELECT MAX(quiz_score) FROM training_certifications t WHERE t.crm_agent_id = a.id) AS best_quiz,
        (SELECT acked_at FROM coaching_cards c WHERE c.crm_agent_id = a.id ORDER BY card_date DESC LIMIT 1) AS last_ack FROM agents a WHERE a.role = 'agent' AND a.is_active ORDER BY a.display_name`),
  })));

  // ---------------------------------------------------------------- IVR and WhatsApp handling
  app.get('/api/admin/audit/channels', wrap(async (req) => require('./lib/channelAudit').run(db, { days: req.query.days })));
  app.get('/api/admin/audit/ivr/recording/:id', async (req, res) => {
    try {
      const r = await require('./lib/ivrProvider').openRecording(db, req.params.id);
      if (!r) return res.status(404).json({ error: 'No recording for this call' });
      res.setHeader('Content-Type', 'audio/wav'); res.setHeader('Cache-Control', 'no-store');
      r.data.on('error', () => res.end()); r.data.pipe(res);
    } catch (e) { console.error('[QA] recording:', e.message); res.status(502).json({ error: 'The recording could not be fetched' }); }
  });

  // ---------------------------------------------------------------- the caller's own page (call centre logins only)
  app.use(['/api/cc/coaching', '/api/cc/training'], (req, res, next) => (req.agent && req.agent.role === 'agent' ? next() : res.status(403).json({ error: 'Training is for call centre logins' })));
  app.get('/api/cc/coaching/today', wrap(async (req) => {
    const card = (await db(`SELECT id, card_date, win, fix, say_line, calls_scored, acked_at FROM coaching_cards WHERE crm_agent_id = $1 ORDER BY card_date DESC LIMIT 1`, [req.agent.id]))[0] || null;
    const mine = await db(`SELECT COUNT(*)::int AS n, ROUND(AVG(score))::int AS avg FROM call_qa_scores WHERE crm_agent_id = $1 AND created_at > NOW() - INTERVAL '7 days'`, [req.agent.id]);
    const me = (await db(`SELECT is_certified FROM agents WHERE id = $1`, [req.agent.id]))[0] || {};
    return { card, last7: mine[0], certified: !!me.is_certified };
  }));

  app.post('/api/cc/coaching/:id/ack', wrap(async (req) => {
    const r = await db(`UPDATE coaching_cards SET acked_at = COALESCE(acked_at, NOW()) WHERE id = $1 AND crm_agent_id = $2 RETURNING id`, [id(req), req.agent.id]);
    if (!r.length) throw bad('No such card', 404);
    await db(`UPDATE agents SET must_ack_coaching = FALSE WHERE id = $1`, [req.agent.id]);
    return { success: true };
  }));

  app.get('/api/cc/training/library', wrap(async () => ({ clips: await db(`SELECT id, kind, score, excerpt FROM training_library WHERE status = 'approved' ORDER BY approved_at DESC LIMIT 30`), quiz: coach.publicQuiz() })));

  app.post('/api/cc/training/quiz/submit', wrap(async (req) => {
    const a = (req.body || {}).answers;
    if (!a || typeof a !== 'object') throw bad('answers are required');
    return coach.submitQuiz(db, req.agent.id, a);
  }));
};
