// 9ance client: no network, no account. A fake http function stands in for the API.
const test = require('node:test');
const assert = require('node:assert');
const nin = require('../lib/nineance');

const S = { base: 'https://x.test', email: 'a@b.c', password: 'pw', configured: true, deviceId: 'dev' };
const mk = (script) => {
  const calls = [];
  const http = async (cfg) => { calls.push(cfg); const r = script(cfg, calls); return r; };
  const client = nin.createClient({ settings: () => S, http, sleep: async () => {}, now: () => 1e12 });
  return { client, calls };
};
const ok = (data, status = 200) => ({ status, data });

test('fixed JWT + service token: no login, both headers on every request', async () => {
  const jwt = 'h.' + Buffer.from(JSON.stringify({ exp: 2e9 })).toString('base64') + '.s';
  assert.equal(nin.settings({ NINEANCE_JWT: jwt }).configured, true);
  assert.equal(nin.settings({ NINEANCE_JWT: jwt, NINEANCE: 'off' }).configured, false);
  const calls = [];
  const client = nin.createClient({ settings: () => ({ base: 'https://x.test', configured: true, deviceId: 'd', jwt, serviceToken: 'svc-fake' }), http: async (c) => { calls.push(c); return ok({ ok: true }); }, sleep: async () => {}, now: () => 1e12 });
  await client.testConnection();
  assert.equal(calls.length, 1, 'no login call');
  assert.equal(calls[0].headers.Authorization, 'Bearer ' + jwt);
  assert.equal(calls[0].headers['X-Service-Token'], 'svc-fake');
});

test('login with email and password also carries the service token', async () => {
  const calls = [];
  const client = nin.createClient({ settings: () => ({ ...S, serviceToken: 'svc-fake' }), http: async (c) => { calls.push(c); return /auth\/token\/$/.test(c.url) ? ok({ access: 'a.' + Buffer.from('{"exp":2000000000}').toString('base64') + '.c', refresh: 'r' }) : ok({}); }, sleep: async () => {}, now: () => 1e12 });
  await client.testConnection();
  assert.ok(calls.every(c => c.headers['X-Service-Token'] === 'svc-fake'));
});

test('callFromApi: outbound call uses to_number, connected needs talk time or answer', () => {
  const r = nin.callFromApi({ id: 'c1', direction: 'outbound', from_number: '9000000000', to_number: '+91 98111 00001', talk_duration_secs: 42, status: 'completed', can_download_recording: true });
  assert.equal(r.customer_number, '9811100001');
  assert.equal(r.connected, true);
  assert.equal(r.has_recording, true);
  const n = nin.callFromApi({ id: 'c2', direction: 'outbound', to_number: '9811100002', talk_duration_secs: 0 });
  assert.equal(n.connected, false);
});

test('callFromApi: inbound call uses from_number; junk returns null', () => {
  assert.equal(nin.callFromApi({ id: 'c3', direction: 'inbound', from_number: '09811100003', to_number: '1800' }).customer_number, '9811100003');
  assert.equal(nin.callFromApi(null), null);
  assert.equal(nin.callFromApi({}), null);
});

test('settings: needs both login values, can be switched off', () => {
  assert.equal(nin.settings({}).configured, false);
  assert.equal(nin.settings({ NINEANCE_EMAIL: 'a', NINEANCE_PASSWORD: 'b' }).configured, true);
  assert.equal(nin.settings({ NINEANCE_EMAIL: 'a', NINEANCE_PASSWORD: 'b', NINEANCE: 'off' }).configured, false);
  assert.equal(nin.settings({ NINEANCE_EMAIL: '"a"', NINEANCE_PASSWORD: ' b ' }).email, 'a');
});

test('login once, token reused', async () => {
  const { client, calls } = mk((cfg) => cfg.url.endsWith('/api/auth/token/') ? ok({ access: 'A', refresh: 'R' }) : ok([]));
  await client.listAgents(); await client.listAgents();
  assert.equal(calls.filter(c => c.url.endsWith('/api/auth/token/')).length, 1);
  assert.equal(calls.filter(c => c.url.includes('/agents/')).length, 2);
  assert.equal(calls.find(c => c.url.includes('/agents/')).headers.Authorization, 'Bearer A');
});

test('falls back to /api/auth/login/ when the token endpoint refuses', async () => {
  const { client, calls } = mk((cfg) => cfg.url.endsWith('/api/auth/token/') ? ok({}, 400) : cfg.url.endsWith('/api/auth/login/') ? ok({ access: 'A2' }) : ok([]));
  await client.listAgents();
  assert.ok(calls.some(c => c.url.endsWith('/api/auth/login/')));
});

test('401 refreshes the token and retries once', async () => {
  let first = true;
  const { client, calls } = mk((cfg) => {
    if (cfg.url.endsWith('/api/auth/token/')) return ok({ access: 'A', refresh: 'R' });
    if (cfg.url.endsWith('/token/refresh/')) return ok({ access: 'A-new' });
    if (first) { first = false; return ok({}, 401); }
    return ok({ results: [{ id: 1 }] });
  });
  const rows = await client.listAgents();
  assert.equal(rows.length, 1);
  assert.ok(calls.some(c => c.url.endsWith('/token/refresh/')));
});

test('503 is retried, 400 is not', async () => {
  let n = 0;
  const a = mk((cfg) => cfg.url.endsWith('/api/auth/token/') ? ok({ access: 'A' }) : (++n < 3 ? ok({}, 503) : ok([])));
  await a.client.listAgents();
  assert.equal(n, 3);
  let m = 0;
  const b = mk((cfg) => cfg.url.endsWith('/api/auth/token/') ? ok({ access: 'A' }) : (m++, ok({ detail: 'bad number' }, 400)));
  await assert.rejects(() => b.client.clickToCall({ customer_number: '9811100001', agent_id: 'u' }), /400/);
  assert.equal(m, 1);
});

test('clickToCall sends 10-digit number, agent, wait; lead_id only when given', async () => {
  const { client, calls } = mk((cfg) => cfg.url.endsWith('/api/auth/token/') ? ok({ access: 'A' }) : ok({ success: true, call_id: 'x' }));
  await client.clickToCall({ customer_number: '+91 98111 00001', agent_id: 'ag1', wait_seconds: 30 });
  const body = calls.find(c => c.url.includes('click-to-call')).data;
  assert.deepEqual(body, { customer_number: '9811100001', agent_id: 'ag1', wait_seconds: 30 });
});

test('not configured: clear error, no network call', async () => {
  const calls = [];
  const client = nin.createClient({ settings: () => ({ ...S, configured: false }), http: async (c) => { calls.push(c); return ok({}); } });
  await assert.rejects(() => client.listAgents(), /not configured/);
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------- DIDs (outgoing numbers)
test('didLast10: every shape 9ance uses collapses to the same 10 digits', () => {
  assert.equal(nin.didLast10('917935486403'), '7935486403');      // country code, as the doc shows
  assert.equal(nin.didLast10('00917316951175'), '7316951175');    // 00 international prefix (live data)
  assert.equal(nin.didLast10('07935486403'), '7935486403');       // leading 0, the agent-phone style
  assert.equal(nin.didLast10('7935486403'), '7935486403');        // already bare
  assert.equal(nin.didLast10('+91 79354 86403'), '7935486403');   // punctuation and spaces
  // the two live DIDs are stored differently but must not be confused with each other
  assert.notEqual(nin.didLast10('00917316951175'), nin.didLast10('917935486403'));
});

test('didLast10: short codes and empties are never padded into a wrong number', () => {
  assert.equal(nin.didLast10('1234'), '1234');
  assert.equal(nin.didLast10(''), '');
  assert.equal(nin.didLast10(null), '');
  assert.equal(nin.didLast10(undefined), '');
});

test('didFromAgent: effective_did as an object (what the live API returns)', () => {
  const d = nin.didFromAgent({
    default_did: 'ae341c2d', default_did_number: '917935486403',
    effective_did: { id: 'ae341c2d', number: '917935486403', source: 'agent' },
  });
  assert.deepEqual(d, { did_id: 'ae341c2d', did_number: '917935486403', did_last10: '7935486403', did_source: 'agent' });
});

test('didFromAgent: effective_did as a bare string (what the document shows)', () => {
  const d = nin.didFromAgent({ default_did: 'abc', default_did_number: '917935486050', effective_did: '917935486050' });
  assert.equal(d.did_number, '917935486050');
  assert.equal(d.did_last10, '7935486050');
  assert.equal(d.did_id, 'abc');
  assert.equal(d.did_source, 'agent');
});

test('didFromAgent: falls back to default_did_number when effective_did is absent', () => {
  const d = nin.didFromAgent({ default_did: 'x1', default_did_number: '00917316951175' });
  assert.equal(d.did_number, '00917316951175');   // raw value kept exactly as 9ance holds it
  assert.equal(d.did_last10, '7316951175');
  assert.equal(d.did_source, 'agent');
});

test('didFromAgent: tenant fallback is labelled, not pretended to be the agent default', () => {
  const d = nin.didFromAgent({ default_did: null, default_did_number: null, effective_did: { number: '917935486403', source: 'tenant' } });
  assert.equal(d.did_source, 'tenant');
  assert.equal(d.did_id, null);
  assert.equal(d.did_last10, '7935486403');
});

test('didFromAgent: an agent with no DID at all yields nulls, never empty strings', () => {
  for (const a of [{}, { effective_did: null, default_did: null }, { effective_did: '' }, null, undefined]) {
    assert.deepEqual(nin.didFromAgent(a), { did_id: null, did_number: null, did_last10: null, did_source: null });
  }
});

test('didFromAgent: effective_did wins over default_did (it is the number actually used)', () => {
  const d = nin.didFromAgent({
    default_did: 'old-id', default_did_number: '00917316951175',
    effective_did: { id: 'new-id', number: '917935486403', source: 'agent' },
  });
  assert.equal(d.did_id, 'new-id');
  assert.equal(d.did_last10, '7935486403');
});

// ---------------------------------------------------------------- browser phone (call centre)
test('browser phone: off unless switched on, and the identity choice', () => {
  assert.equal(nin.settings({}).browserPhone, false);
  assert.equal(nin.settings({ NINEANCE_BROWSER_PHONE: 'on' }).browserPhone, true);
  assert.equal(nin.settings({ NINEANCE_BROWSER_PHONE: 'ON' }).browserPhone, true);
  assert.equal(nin.settings({ NINEANCE_BROWSER_PHONE: 'yes' }).browserPhone, false);   // only "on" turns it on
  assert.equal(nin.settings({}).browserPhoneIdentity, 'agent');
  assert.equal(nin.settings({ NINEANCE_BROWSER_PHONE_IDENTITY: 'shared' }).browserPhoneIdentity, 'shared');
  assert.equal(nin.settings({ NINEANCE_BROWSER_PHONE_URL: ' https://x/p?mobile={mobile} ' }).browserPhoneUrl, 'https://x/p?mobile={mobile}');
});

test('dialUrl: builds the link, and normalises whatever shape the number is stored in', () => {
  const t = 'https://sip.example.com/Phone/indexNew.php?mobile={mobile}';
  assert.equal(nin.dialUrl(t, '9876543210'), 'https://sip.example.com/Phone/indexNew.php?mobile=9876543210');
  assert.equal(nin.dialUrl(t, '09876543210'), 'https://sip.example.com/Phone/indexNew.php?mobile=9876543210');
  assert.equal(nin.dialUrl(t, '+91 98765 43210'), 'https://sip.example.com/Phone/indexNew.php?mobile=9876543210');
  assert.equal(nin.dialUrl(t, '919876543210'), 'https://sip.example.com/Phone/indexNew.php?mobile=9876543210');
  // the shared-identity template carries the client id before the number and must survive untouched
  const w = 'https://sip.example.com/Phone/indexNew.php?mobile=abc-123*{mobile}';
  assert.equal(nin.dialUrl(w, '9876543210'), 'https://sip.example.com/Phone/indexNew.php?mobile=abc-123*9876543210');
});

test('dialUrl: refuses anything it cannot send a caller to safely', () => {
  const t = 'https://x.test/p?mobile={mobile}';
  assert.throws(() => nin.dialUrl('http://x.test/p?mobile={mobile}', '9876543210'), /must be https/);
  assert.throws(() => nin.dialUrl('javascript:alert(1){mobile}', '9876543210'), /must be https/);
  assert.throws(() => nin.dialUrl('https://x.test/p', '9876543210'), /placeholder/);
  assert.throws(() => nin.dialUrl('', '9876543210'), /https/);
  for (const bad of ['', null, undefined, '123', 'abcd']) assert.throws(() => nin.dialUrl(t, bad), /10 digit/);
  // a longer string is not refused: normPhone keeps the last ten, as it does everywhere else
  assert.equal(nin.dialUrl(t, '0091 98765 43210'), 'https://x.test/p?mobile=9876543210');
});

test('softphoneConfig: asks 9ance for the agent-scoped page', async () => {
  const { client, calls } = mk((cfg) => cfg.url.endsWith('/api/auth/token/') ? ok({ access: 'A' })
    : ok({ browser_phone: { enabled: true, dial_url_template: 'https://x/p?mobile={mobile}' } }));
  const d = await client.softphoneConfig();
  assert.equal(calls[calls.length - 1].url, 'https://x.test/api/telephony/agents/me/softphone-config/');
  assert.equal(d.browser_phone.enabled, true);
});
