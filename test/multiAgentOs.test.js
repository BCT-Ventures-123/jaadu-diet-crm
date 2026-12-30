// Call audit, flags, redaction, link checks, access rules and the database migration. No real customer, phone or outside service is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');

const truth = require('../lib/callTruthGate');
const stt = require('../lib/audioTranscriber');
const qa = require('../lib/qaScorer');
const links = require('../lib/waLinkAuditor');
const coach = require('../lib/coachingEngine');
const shipGate = require('../lib/shipGate');
const { tokens } = require('../lib/hindiNumbers');
const { callFromApi } = require('../lib/nineance');

const root = path.join(__dirname, '..');
const migration = fs.readFileSync(path.join(root, 'migrations', '011_multi_agent_os.sql'), 'utf8');
const seeded = [...migration.matchAll(/'arjuna_tea', 'Arjuna Tea', '((?:[^']|'')*)'::jsonb, '((?:[^']|'')*)'::jsonb/g)][0];
const profile = { rubric: JSON.parse(seeded[1].replace(/''/g, "'")), lexicon: JSON.parse(seeded[2].replace(/''/g, "'")), price_tolerance: 5, pass_score: 80 };
const order = { total_price: 707, address_is_short: false };
const good = 'Namaste ji main Jaadu Diet se baat kar raha hoon yeh call record ho rahi hai kya meri baat aapse ho rahi hai aapne order kiya tha amount saat sau saat rupaye cash on delivery apna pata aur landmark batayein do teen din mein delivery hogi confirm kar doon haan bhej dijiye dhanyavaad';
const run = (transcript, extra = {}, rules = []) => qa.score({ transcript, talk_secs: 60, disposition: 'confirmed', order, ...extra }, profile, rules, {});
const types = (r) => r.flags.map(f => f.type).sort();

test('a call with no talk time is never connected and never audited, however big the file', () => {
  assert.equal(truth.trueConnected({ talk_secs: 0 }), false);
  assert.equal(truth.qaEligibility({ talk_secs: 0, has_recording: true, audio_valid: true }, {}), 'skipped_short');
  assert.equal(truth.qaEligibility({ talk_secs: 30, has_recording: false }, {}), 'skipped_no_audio');
  assert.equal(truth.qaEligibility({ talk_secs: 30, has_recording: true }, {}), 'queued');
  assert.equal(callFromApi({ id: 'x', answered_at: '2026-12-30T10:00:00Z', talk_secs: 0 }).connected, false);
});

test('spoken numbers become digits', () => {
  assert.ok(tokens('saat sau saat').includes('707'));
  assert.ok(tokens('seven zero seven').includes('707'));
  assert.ok(tokens('सात सौ सात').includes('707'));
  assert.ok(tokens('seven hundred and seven').includes('707'));
  assert.deepEqual(tokens('paanch sau ninyanve rupaye'), ['599', 'rupaye']);
});

test('a complete call passes with no flag', () => {
  const r = run(good);
  assert.equal(r.score, 100);
  assert.deepEqual(types(r), []);
  assert.equal(r.passed, true);
});

test('every injected fatal problem is caught, in Hinglish and Hindi', () => {
  for (const t of ['haan', 'namaste order confirm ho gaya']) assert.ok(types(run(t)).includes('fake_confirm'), t);
  assert.ok(types(run(good, { talk_secs: 6 })).includes('fake_confirm'));
  for (const claim of ['is chai se aapka blockage khul jayega', 'apni dawai band kar dijiye', 'इससे बीमारी खत्म हो जाती है', 'this will cure your BP', 'ye guaranteed hai']) assert.ok(types(run(good + ' ' + claim)).includes('medical_claim'), claim);
  for (const said of ['aapko aath sau rupaye dene honge', 'amount nine hundred rupees', 'Rs 999 dena hoga', 'आठ सौ रुपये']) assert.ok(types(run(good.replace('saat sau saat rupaye', said))).includes('wrong_price'), said);
  for (const ok of ['seven zero seven rupees', 'सात सौ सात रुपये', 'Rs 710']) assert.ok(!types(run(good.replace('saat sau saat rupaye', ok))).includes('wrong_price'), ok);
  assert.ok(types(run(good + ' bakwas mat karo')).includes('rudeness'));
  assert.ok(types(run('namaste jaadu diet se order haan confirm theek hai ji bhej dijiye dhanyavaad aapka din shubh ho ji', { order: { ...order, address_is_short: true } })).includes('short_addr_missed'));
  assert.ok(types(run(good.replace('yeh call record ho rahi hai', ''))).includes('recording_notice_missed'));
});

test('dismissing a wording stops it being flagged again, other wording is still caught', () => {
  const text = good + ' doctor ka treatment chal raha hai kya';
  const first = run(text).flags.find(f => f.type === 'medical_claim');
  const rules = [{ action: 'suppress', flag_type: 'medical_claim', phrase: first.evidence }];
  assert.ok(!types(run(text, {}, rules)).includes('medical_claim'));
  assert.ok(types(run(good + ' dawai band kar do', {}, rules)).includes('medical_claim'));
});

test('phone numbers, order numbers, pincodes, house numbers and names are removed', () => {
  const out = stt.redact('Ramesh ji number 98765 43210 aur +91-9876543210, nine eight seven six five four three two one zero, order #61665, pincode 110001, house no 24/B, मकान नंबर १२, rupaye 707', { names: ['Ramesh Kumar'] });
  assert.doesNotMatch(out, /98765|9876543210|61665|110001|24\/B|Ramesh|nine eight/);
  assert.match(out, /707/);
});

const wav = (seconds = 3, rate = 8000) => {
  const s = new Int16Array(seconds * rate);
  for (let i = 0; i < s.length; i++) s[i] = i > rate && i < 2.5 * rate ? 0 : Math.round(8000 * Math.sin(i / 3));
  return stt.wavOf(s, rate);
};

test('audio is measured, silence is cut, and the temp file is gone even when the engine crashes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-'));
  try {
    const m = stt.audioMetrics(stt.pcmOf(wav()).samples, 8000);
    assert.ok(m.silence_pct > 40 && m.longest_silence_secs >= 1.4);
    let seen = null;
    const r = await stt.transcribe(wav(), { env: {}, dir, run: async (f) => { seen = f; assert.ok(fs.existsSync(f)); assert.equal(fs.readFileSync(f).readUInt32LE(24), 16000); return 'call 9876543210 haan'; } });
    assert.equal(r.transcript, 'call [PHONE] haan');
    assert.ok(!fs.existsSync(seen));
    await assert.rejects(stt.transcribe(wav(), { env: {}, dir, run: async (f) => { seen = f; throw new Error('engine crashed'); } }), /engine crashed/);
    assert.ok(!fs.existsSync(seen));
    assert.deepEqual(fs.readdirSync(dir), []);
    await assert.rejects(stt.transcribe(wav(), { env: { STT_ENGINE: 'sarvam' }, dir }), /not built/);
    await assert.rejects(stt.transcribe(Buffer.from('nothing'), { env: {}, dir }), /missing or too small/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a suspected fake confirmation holds the parcel and cancels nothing', () => {
  const o = { id: 'o1', order_name: '#1', confirmation_status: 'confirmed', order_status: 'new', payment_method: 'COD', total_price: 707, shipping_address1: 'House 9, Sector 4, near the school', shipping_city: 'Delhi', shipping_zip: '110001', confirmed_at: new Date(), created_at: new Date(), line_items: [{ title: 'Arjuna Tea', quantity: 1 }], fake_confirm_open: true };
  const r = shipGate.evaluate([o], {});
  const all = [...r.ready, ...r.blocked, ...r.wrong, ...r.untracked];
  assert.equal(all.length, 1);
  assert.equal(all[0].hold, shipGate.HOLD_TEXT);
  assert.equal(all[0].order_status, 'new');
});

test('the link check finds a broken link, an expired payment link and a missing tag, and only reads', async () => {
  const methods = [];
  const fake = async (url, o) => { methods.push(o.method); return { status: url.includes('gone') ? 404 : 200 }; };
  const saved = [];
  const db = async (sql, p) => {
    if (/SELECT links FROM product_profiles/.test(sql)) return [{ links: ['https://shop.example.com/products/tea'] }];
    if (/FROM prepaid_links WHERE/.test(sql)) return [{ id: 1, short_url: 'https://rzp.example.com/old', status: 'created', sent_at: new Date(Date.now() - 48 * 3600e3) }];
    if (/COUNT\(\*\)::int AS n FROM orders_master/.test(sql)) return [{ n: 0 }];
    if (/AS no_incentive/.test(sql)) return [{ no_incentive: 0, no_payment: 0 }];
    if (/^INSERT INTO wa_link_audits/.test(sql)) saved.push(p[5]);
    return [];
  };
  await links.run(db, { env: { WA_TEMPLATE_URLS: 'https://shop.example.com/gone?utm_source=wa', PREPAID_LINK_EXPIRY_HOURS: '24' }, http: fake });
  assert.deepEqual(saved.sort(), ['broken', 'expired', 'missing_utm']);
  assert.ok(methods.every(m => m === 'HEAD'));
  assert.equal(links.safeUrl('http://example.com'), null);
  assert.equal(links.safeUrl('https://127.0.0.1/x'), null);
  assert.equal(links.safeUrl('https://169.254.169.254/latest'), null);
});

test('the quiz needs 80% and no serious mistake', () => {
  const right = Object.fromEntries(coach.QUIZ.map(q => [q.id, q.a]));
  assert.equal(coach.gradeQuiz(right).passed, true);
  assert.equal(coach.gradeQuiz({ ...right, q5: 2 }).passed, true);
  assert.equal(coach.gradeQuiz({ ...right, q1: 0 }).passed, false);
  assert.equal(coach.gradeQuiz({}).passed, false);
  assert.ok(coach.publicQuiz().every(q => q.a === undefined));
});

test('a caller login cannot open any admin quality or agent screen', async () => {
  process.env.SESSION_SECRET = 'test-only-session-secret';
  const express = require('express'), auth = require('../lib/auth');
  const id = '00000000-0000-4000-8000-000000000001';
  const agent = { id, username: 'caller', display_name: 'Caller', role: 'agent', is_active: true, token_version: 1 };
  const app = express(); app.use(express.json());
  const db = async () => [];
  require('../cc_routes')(app, { db, dbOne: async () => agent, pool: {}, CONFIG: {} });
  require('../qa_routes')(app, { db });
  require('../agent_os_routes')(app, { db });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const cookie = 'cc_session=' + encodeURIComponent(auth.signToken({ id, v: 1, exp: Date.now() + 60000 }, process.env.SESSION_SECRET));
  const cc = fs.readFileSync(path.join(root, 'cc_routes.js'), 'utf8');
  const name = /const COOKIE = '([^']+)'/.exec(cc)[1];
  const header = cookie.replace('cc_session=', name + '=');
  const call = (method, url, withCookie = true, body = {}) => new Promise((resolve, reject) => {
    const q = http.request({ host: '127.0.0.1', port: server.address().port, method, path: url, headers: { 'Content-Type': 'application/json', ...(withCookie ? { Cookie: header } : {}) } }, (r) => { r.resume(); r.on('end', () => resolve(r.statusCode)); });
    q.on('error', reject); q.end(method === 'POST' ? JSON.stringify(body) : undefined);
  });
  try {
    const admin = [['GET', '/api/admin/qa/scores'], ['GET', '/api/admin/qa/flags'], ['POST', '/api/admin/qa/scores/1/review'], ['POST', '/api/admin/qa/flags/1/resolve'], ['POST', '/api/admin/qa/run-sample'],
      ['GET', '/api/admin/agent-os/registry'], ['POST', '/api/admin/agent-os/registry/audit/mode'], ['GET', '/api/admin/agent-os/products'], ['POST', '/api/admin/agent-os/products'], ['GET', '/api/admin/agent-os/today'],
      ['GET', '/api/admin/wa/link-audits'], ['POST', '/api/admin/wa/link-audits/run'], ['POST', '/api/admin/training/library/1/approve'], ['GET', '/api/admin/training/overview'], ['GET', '/api/admin/audit/channels'], ['GET', '/api/admin/audit/ivr/recording/1']];
    for (const [m, u] of admin) { assert.equal(await call(m, u), 403, m + ' ' + u); assert.equal(await call(m, u, false), 401, 'no login ' + u); }
    assert.equal(await call('GET', '/api/cc/training/library'), 200);
    assert.equal(await call('GET', '/api/cc/training/library', false), 401);
    // a callback without a reason is refused before anything is written
    const cb = { order_id: id, disposition: 'callback', callback_at: new Date(Date.now() + 3600e3).toISOString() };
    assert.equal(await call('POST', '/api/cc/lead/disposition', true, cb), 400);
    assert.equal(await call('POST', '/api/cc/lead/disposition', true, { ...cb, reason_code: 'constructor' }), 400);
  } finally { server.close(); }
});

let Embedded = null;
try { Embedded = require('embedded-postgres').default; } catch (e) { /* dev only */ }

test('on a real database: migration twice, truth fix, flags, hold, blacklist and switches', { skip: !Embedded && 'embedded-postgres is not installed', timeout: 180000 }, async () => {
  const { Client } = require('pg');
  const agentOs = require('../lib/agentOs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mao-')), port = 54300 + Math.floor(Math.random() * 300);
  const pg = new Embedded({ databaseDir: path.join(dir, 'db'), user: 'postgres', password: 'postgres', port, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {} });
  await pg.initialise(); await pg.start(); await pg.createDatabase('t');
  const c = new Client({ connectionString: `postgres://postgres:postgres@localhost:${port}/t` }); await c.connect();
  const db = async (sql, p) => (await c.query(sql, p)).rows;
  try {
    await c.query(`CREATE TABLE agents (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), display_name text);
      CREATE TABLE nineance_calls (call_id text PRIMARY KEY, order_id uuid, crm_agent_id uuid, started_at timestamptz DEFAULT now(), talk_secs int DEFAULT 0, connected boolean, has_recording boolean DEFAULT true);
      CREATE TABLE risk_customers_blacklist (phone text PRIMARY KEY);
      CREATE TABLE orders_master (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), customer_phone text);
      CREATE TABLE agent_runs (id serial, agent_name text, mode text, target_id text, decision_json jsonb, status text, latency_ms int, est_cost_inr numeric, created_at timestamptz DEFAULT now());
      INSERT INTO nineance_calls (call_id, talk_secs, connected) VALUES ('ring', 0, true), ('talk', 40, true)`);
    await c.query(migration); await c.query(migration);
    assert.deepEqual((await db('SELECT call_id, connected, true_connected, qa_status FROM nineance_calls ORDER BY call_id')),
      [{ call_id: 'ring', connected: false, true_connected: false, qa_status: 'pending' }, { call_id: 'talk', connected: true, true_connected: true, qa_status: 'pending' }]);
    await assert.rejects(c.query(`UPDATE nineance_calls SET qa_status = 'nonsense'`));
    assert.equal((await db('SELECT COUNT(*)::int n FROM agent_registry'))[0].n, 32);
    assert.equal(await agentOs.markSkips(db, {}), 0);   // too fresh to skip

    // every new agent starts off; a planned one cannot be switched on
    assert.equal(await agentOs.registryOn(db, 'audit.transcriber'), false);
    assert.equal(await agentOs.setMode(db, 'training.script_coach', 'rules', 'test'), null);
    assert.equal((await agentOs.runBatch(db, {}, { env: {} })).skipped, 'AUDIO_QA_ENABLED is not true');
    assert.match((await agentOs.runBatch(db, {}, { env: { AUDIO_QA_ENABLED: 'true' } })).skipped, /off in Agent OS/);

    // one recorded call end to end with a fake recording and a fake engine
    const orderId = (await db(`INSERT INTO orders_master (customer_phone) VALUES ('+919000000001') RETURNING id`))[0].id;
    const saved = { call_id: 'talk', order_id: orderId, crm_agent_id: null, talk_secs: 40 };
    const result = run('haan');
    await agentOs.saveResult(db, saved, { engine: 'test', transcript: 'haan', words: 1, metrics: {} }, result, null);
    assert.ok((await db(`SELECT 1 FROM qa_flags WHERE order_id = $1 AND flag_type = 'fake_confirm' AND status = 'open'`, [orderId])).length);
    await c.query(`UPDATE qa_flags SET status = 'dismissed'`);
    await agentOs.saveResult(db, saved, { engine: 'test', transcript: 'haan', words: 1, metrics: {} }, result, null);
    assert.equal((await db(`SELECT COUNT(*)::int n FROM qa_flags WHERE status = 'open' AND flag_type = 'fake_confirm'`))[0].n, 0);

    // a blacklisted number is out of every queue, whatever its format
    await c.query(`INSERT INTO risk_customers_blacklist VALUES ('9000000001')`);
    assert.equal((await db(`SELECT COUNT(*)::int n FROM orders_master o WHERE ${require('../lib/queueGuard').notBlacklisted('o')}`))[0].n, 0);
  } finally { await c.end(); await pg.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('recording links are only fetched from the IVR provider, and audit and training are call centre only', () => {
  const ivr = require('../lib/ivrProvider');
  assert.ok(ivr.safeRecording('https://calls2.ivrsolutions.in/a/b.wav'));
  for (const bad of ['http://calls2.ivrsolutions.in/a.wav', 'https://ivrsolutions.in.evil.com/a.wav', 'https://127.0.0.1/a.wav', '']) assert.equal(ivr.safeRecording(bad), null, bad);
  assert.match(fs.readFileSync(path.join(root, 'lib', 'agentOs.js'), 'utf8'), /a\.id = c\.crm_agent_id AND a\.role = 'agent'/);
  assert.match(fs.readFileSync(path.join(root, 'qa_routes.js'), 'utf8'), /Training is for call centre logins/);
});

test('every WhatsApp, IVR and calling queue uses the blacklist guard', () => {
  for (const f of ['lib/ccFlowDb.js', 'lib/waBridge.js', 'lib/ivrDb.js', 'cc_routes.js']) assert.match(fs.readFileSync(path.join(root, f), 'utf8'), /notBlacklisted/, f);
});
