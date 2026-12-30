// The agent registry, the overnight call-audit worker and the small scheduled jobs around it.
// Two switches protect every new agent: the server setting (.env) AND the registry mode. Both are off by default.
const truth = require('./callTruthGate');
const stt = require('./audioTranscriber');
const qa = require('./qaScorer');

const on = (v) => String(v || '').trim().toLowerCase() === 'true';
const num = (v, d) => (v !== undefined && v !== '' && !isNaN(Number(v)) ? Number(v) : d);

const registry = (db) => db(`SELECT key, parent_key, name, department, kind, mode, implemented, env_flag, description, updated_by, updated_at FROM agent_registry ORDER BY department, kind DESC, key`);
async function setMode(db, key, mode, by) {
  const r = await db(`UPDATE agent_registry SET mode = $2, updated_by = $3, updated_at = NOW() WHERE key = $1 AND (implemented OR $2 = 'off') RETURNING key, mode`, [key, mode, by]);
  return r[0] || null;
}
const registryOn = async (db, key) => !!(await db(`SELECT 1 FROM agent_registry WHERE key = $1 AND mode <> 'off'`, [key])).length;

const inNightWindow = (now = new Date()) => new Date(now.getTime() + 19800000).getUTCHours() < 4;

async function heartbeat(env = process.env, http = fetch) {
  const url = String(env.UPTIME_PING_URL || '').trim();
  if (!/^https:\/\//.test(url)) return false;
  try { await http(url, { signal: AbortSignal.timeout(8000) }); return true; } catch (e) { return false; }
}

async function download(client, callId, maxBytes = 30 * 1048576) {
  const res = await client.recording(callId, false);
  const chunks = []; let size = 0;
  for await (const c of res.data) { size += c.length; if (size > maxBytes) throw new Error('Recording is larger than 30 MB'); chunks.push(c); }
  return Buffer.concat(chunks);
}

const logRun = (db, name, target, status, decision, ms) => db(`INSERT INTO agent_runs (agent_name, mode, target_id, decision_json, status, latency_ms, est_cost_inr) VALUES ($1,'rules',$2,$3,$4,$5,0)`, [name, target, JSON.stringify(decision || {}), status, ms]);

// Calls waiting to be audited: queued by the admin first, then the newest pending ones.
const candidates = (db, limit, queuedOnly) => db(`SELECT c.call_id, c.order_id, c.crm_agent_id, c.talk_secs, c.has_recording, c.audio_valid, o.total_price, o.address_is_short, o.customer_name, o.confirmation_status,
      (SELECT g.disposition FROM lead_call_log g WHERE g.order_id = c.order_id AND g.agent_id = c.crm_agent_id AND g.created_at BETWEEN c.started_at AND c.started_at + INTERVAL '20 minutes' AND g.disposition <> 'note' ORDER BY g.created_at LIMIT 1) AS disposition
    FROM nineance_calls c LEFT JOIN orders_master o ON o.id = c.order_id
   WHERE EXISTS (SELECT 1 FROM agents a WHERE a.id = c.crm_agent_id AND a.role = 'agent') AND c.qa_status IN (${queuedOnly ? "'queued'" : "'queued','pending'"}) AND c.talk_secs >= $2 AND c.has_recording AND c.started_at > NOW() - INTERVAL '7 days'
   ORDER BY (c.qa_status = 'queued') DESC, c.started_at DESC LIMIT $1`, [limit, truth.limits().minTalkSecs]);

async function markSkips(db, env = process.env) {
  const r = await db(`UPDATE nineance_calls SET qa_status = 'skipped_short' WHERE qa_status = 'pending' AND talk_secs < $1 AND started_at < NOW() - INTERVAL '1 hour' RETURNING call_id`, [truth.limits(env).minTalkSecs]);
  return r.length;
}

async function loadRules(db) {
  const profile = (await db(`SELECT * FROM product_profiles WHERE key = 'arjuna_tea'`))[0];
  if (!profile) throw new Error('Product profile arjuna_tea is missing: run the migration');
  const rules = await db(`SELECT flag_type, phrase, action FROM qa_lexicon_rules WHERE active`);
  return { profile, rules };
}

// Saves the score and its flags. A flag a person already upheld or dismissed is never reopened.
async function saveResult(db, c, t, result, llm) {
  await db(`INSERT INTO call_transcripts (call_id, order_id, crm_agent_id, engine, transcript_redacted, words, talk_secs, audio_metrics_json) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (call_id) DO UPDATE SET transcript_redacted = EXCLUDED.transcript_redacted, words = EXCLUDED.words, audio_metrics_json = EXCLUDED.audio_metrics_json`,
    [c.call_id, c.order_id, c.crm_agent_id, t.engine, t.transcript, t.words, c.talk_secs, JSON.stringify(t.metrics)]);
  await db(`INSERT INTO call_qa_scores (call_id, order_id, crm_agent_id, score, passed, items_json, audio_metrics_json, llm_review_json) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (call_id) DO UPDATE SET score = EXCLUDED.score, passed = EXCLUDED.passed, items_json = EXCLUDED.items_json, audio_metrics_json = EXCLUDED.audio_metrics_json, llm_review_json = EXCLUDED.llm_review_json`,
    [c.call_id, c.order_id, c.crm_agent_id, result.score, result.passed, JSON.stringify(result.items), JSON.stringify(t.metrics), llm ? JSON.stringify(llm) : null]);
  await db(`DELETE FROM qa_flags WHERE call_id = $1 AND status = 'open'`, [c.call_id]);
  for (const f of result.flags) await db(`INSERT INTO qa_flags (call_id, order_id, crm_agent_id, flag_type, severity, phrase, evidence) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (call_id, flag_type) DO NOTHING`,
    [c.call_id, c.order_id, c.crm_agent_id, f.type, f.severity, f.phrase, f.evidence]);
}

// A confirmation saved by a caller where every synced call to that order was under the minimum talk time. No recording is needed to see this.
// Orders with no synced call at all are not flagged: the caller may have used another phone.
async function flagShortConfirms(db, env = process.env) {
  const r = await db(`INSERT INTO qa_flags (call_id, order_id, crm_agent_id, flag_type, severity, evidence)
      SELECT x.call_id, x.order_id, x.agent_id, 'fake_confirm', 'fatal', 'Saved as confirmed: longest call to this order had ' || x.talk_secs || 's of talk'
        FROM (SELECT DISTINCT ON (g.order_id) g.order_id, g.agent_id, c.call_id, c.talk_secs
                FROM lead_call_log g JOIN agents a ON a.id = g.agent_id AND a.role = 'agent' JOIN nineance_calls c ON c.order_id = g.order_id
               WHERE g.disposition = 'confirmed' AND g.created_at > NOW() - INTERVAL '2 days' AND g.created_at < NOW() - INTERVAL '1 hour'
               ORDER BY g.order_id, c.talk_secs DESC) x
       WHERE x.talk_secs < $1 AND NOT EXISTS (SELECT 1 FROM qa_flags f WHERE f.order_id = x.order_id AND f.flag_type = 'fake_confirm')
      ON CONFLICT (call_id, flag_type) DO NOTHING RETURNING id`, [truth.limits(env).minTalkSecs]);
  return r.length;
}

// Turns IVR recordings into text so a person can read why a customer pressed nothing. No score and no flag: the recorded message itself says "cancel" and "address".
async function transcribeIvr(db, { env = process.env, limit = 30, run, http, now = () => new Date() } = {}) {
  if (!on(env.AUDIO_QA_ENABLED) || !(await registryOn(db, 'channels.ivr_audit'))) return { skipped: 'off' };
  const ivr = require('./ivrProvider');
  await ivr.ensureTables(db);
  const rows = await db(`SELECT p.provider_log_id FROM ivr_provider_calls p JOIN ivr_calls i ON i.id = p.ivr_call_id
     WHERE p.transcript_redacted IS NULL AND p.recording_url IS NOT NULL AND p.outcome = 'answered' AND i.result IS DISTINCT FROM 'confirmed' AND p.call_time > NOW() - INTERVAL '2 days'
     ORDER BY (i.result IS NOT NULL) DESC, p.call_time DESC LIMIT $1`, [limit]);
  let done = 0;
  for (const r of rows) {
    if (stt.memAvailableGb() < num(env.AUDIO_MIN_FREE_GB, 3) || !inNightWindow(now())) break;
    try {
      const res = await ivr.openRecording(db, r.provider_log_id, http);
      if (!res) continue;
      const chunks = []; let size = 0;
      for await (const c of res.data) { size += c.length; if (size > 20 * 1048576) throw new Error('Recording is too large'); chunks.push(c); }
      const t = await stt.transcribe(Buffer.concat(chunks), { env, run });
      await db(`UPDATE ivr_provider_calls SET transcript_redacted = $2 WHERE provider_log_id = $1`, [r.provider_log_id, t.transcript]);
      done++;
    } catch (e) { await db(`UPDATE ivr_provider_calls SET transcript_redacted = '' WHERE provider_log_id = $1`, [r.provider_log_id]); console.error('[QA] IVR recording skipped:', e.message); }
  }
  return { transcribed: done };
}

// One batch. manual = started by hand (scripts/qa_run.js): ignores the two switches and the night window, never the memory guard.
async function runBatch(db, client, { limit = 20, env = process.env, manual = false, dryRun = false, queuedOnly = false, run, now = () => new Date(), log = () => {} } = {}) {
  if (!manual) {
    if (!on(env.AUDIO_QA_ENABLED)) return { skipped: 'AUDIO_QA_ENABLED is not true' };
    if (!(await registryOn(db, 'audit.transcriber')) || !(await registryOn(db, 'audit.qa_scorer'))) return { skipped: 'transcriber or scorer is off in Agent OS' };
    if (!inNightWindow(now())) return { skipped: 'outside 00:00-04:00 IST' };
  }
  await require('./nineanceDb').ensureTables(db);
  const { profile, rules } = await loadRules(db);
  const rows = await candidates(db, limit, queuedOnly);
  const out = { found: rows.length, scored: 0, errors: 0, skipped_audio: 0, flags: 0, stopped: null };
  let judged = 0;
  for (const c of rows) {
    if (stt.memAvailableGb() < num(env.AUDIO_MIN_FREE_GB, 3)) { out.stopped = 'free memory below the limit'; break; }
    if (!manual && !inNightWindow(now())) { out.stopped = 'night window over'; break; }
    const start = Date.now();
    try {
      const wav = await download(client, c.call_id);
      const audio = truth.inspectWav(wav, env);
      if (!dryRun) await db(`UPDATE nineance_calls SET audio_bytes = $2, audio_valid = $3, qa_status = CASE WHEN $3 THEN qa_status ELSE 'skipped_no_audio' END WHERE call_id = $1`, [c.call_id, audio.bytes, audio.valid]);
      if (!audio.valid) { out.skipped_audio++; continue; }
      const t = await stt.transcribe(wav, { env, names: [c.customer_name], run });
      const result = qa.score({ transcript: t.transcript, talk_secs: c.talk_secs, disposition: c.disposition, order: c, metrics: t.metrics }, profile, rules, env);
      let llm = null;
      if (qa.llmOn(env) && judged < 15 && qa.llmEligible(result, c)) { judged++; try { llm = await qa.llmReview(t.transcript, result, { env }); } catch (e) { llm = { error: e.message.slice(0, 120) }; } }
      if (!dryRun) {
        await saveResult(db, c, t, result, llm);
        await db(`UPDATE nineance_calls SET qa_status = 'scored' WHERE call_id = $1`, [c.call_id]);
        await logRun(db, 'audit.qa_scorer', c.call_id, 'ok', { score: result.score, flags: result.flags.map(f => f.type) }, Date.now() - start);
      }
      out.scored++; out.flags += result.flags.length;
      log(`call ${c.call_id.slice(0, 8)}: score ${result.score}, flags ${result.flags.map(f => f.type).join(', ') || 'none'}, ${Math.round((Date.now() - start) / 1000)}s`);
    } catch (e) {
      out.errors++;
      log(`call ${String(c.call_id).slice(0, 8)}: ${e.message}`);
      if (!dryRun) { await db(`UPDATE nineance_calls SET qa_status = 'error' WHERE call_id = $1`, [c.call_id]); await logRun(db, 'audit.transcriber', c.call_id, 'error', { error: String(e.message).slice(0, 200) }, Date.now() - start); }
    }
  }
  return out;
}

module.exports = { flagShortConfirms, transcribeIvr, registry, setMode, registryOn, inNightWindow, heartbeat, runBatch, markSkips, loadRules, saveResult, download, on };
