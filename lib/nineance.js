// 9ance cloud telephony client (call centre only). Replaces the Callyzer call-tracking sync.
// Doc: "9ance Cloud Telephony API", base https://crmapi.9ance.com, JWT bearer (access 1 hour, refresh 7 days). Click-to-call rings the agent first, then the customer.
// The CRM logs in once as a service user (NINEANCE_EMAIL / NINEANCE_PASSWORD), keeps the token in memory, refreshes it before the hour is up, and never sends it to the browser.
// Pure helpers (settings, normPhone, callFromApi, rows) have no network. createClient() takes an injectable http function so the tests need no 9ance account.
const axios = require('axios');

const plain = (v) => String(v == null ? '' : v).trim().replace(/^["']+|["']+$/g, '').trim();
const normPhone = (p) => String(p || '').replace(/\D/g, '').slice(-10);

function settings(env = process.env) {
  const email = plain(env.NINEANCE_EMAIL), password = plain(env.NINEANCE_PASSWORD);
  return {
    base: plain(env.NINEANCE_BASE_URL || 'https://crmapi.9ance.com').replace(/\/+$/, ''),
    email, password,
    serviceToken: plain(env.NINEANCE_SERVICE_TOKEN),     // sent as X-Service-Token on every request (9ance's tunnel / gateway token)
    jwt: plain(env.NINEANCE_JWT),                        // the long-lived (1 year) bearer token; when set, no login is needed
    configured: !!((email && password) || plain(env.NINEANCE_JWT)) && plain(env.NINEANCE || 'on').toLowerCase() !== 'off',
    waitSeconds: Math.max(10, Math.min(60, Number(plain(env.NINEANCE_WAIT_SECONDS)) || 30)),      // how long 9ance rings the agent before giving up
    pushDisposition: plain(env.NINEANCE_PUSH_DISPOSITION || 'on').toLowerCase() !== 'off',          // copy the CRM outcome onto the 9ance call
    sendLeadId: plain(env.NINEANCE_SEND_LEAD_ID || 'off').toLowerCase() === 'on',                    // our order id is not a 9ance lead id, so off unless 9ance says otherwise
    deviceId: plain(env.NINEANCE_DEVICE_ID || 'jaadu-crm-server'),
    // Browser phone: the call centre talks through 9ance's own page in a popup instead of a handset.
    // Off by default, so turning it on is an environment change and never a deploy.
    browserPhone: plain(env.NINEANCE_BROWSER_PHONE || 'off').toLowerCase() === 'on',
    // Optional: skip asking 9ance for the template. Lets the whole path run locally with no account,
    // and is the escape hatch if 9ance ever moves the page. Must carry the {mobile} placeholder.
    browserPhoneUrl: plain(env.NINEANCE_BROWSER_PHONE_URL),
    // 'agent'  : the plain page, each caller signs in with their own 9ance login (calls attribute to them)
    // 'shared' : the page bound to the service account, one identity for everyone
    browserPhoneIdentity: plain(env.NINEANCE_BROWSER_PHONE_IDENTITY || 'agent').toLowerCase() === 'shared' ? 'shared' : 'agent',
  };
}

// A list answer is either an array or { results: [...] } (page style).
const rows = (d) => (Array.isArray(d) ? d : d && Array.isArray(d.results) ? d.results : d && Array.isArray(d.data) ? d.data : []);

// DID numbers reach us in several shapes: 917935486403, 00917316951175, 07935486403, 7935486403.
// Internally we keep the bare 10-digit subscriber number so every shape compares equal; the raw
// string from 9ance is stored alongside it and never rewritten. Anything shorter than 10 digits
// (a short code) is kept as-is rather than padded into a wrong number.
const didLast10 = (v) => { const d = String(v == null ? '' : v).replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : d; };

// The outgoing number for one agent. The live API returns effective_did as an object
// { id, number, source }, while the documentation shows a bare string - accept both, then fall
// back to default_did / default_did_number. effective_did wins: it is the number actually used.
function didFromAgent(a) {
  const e = a && a.effective_did;
  const obj = e && typeof e === 'object' ? e : null;
  const str = typeof e === 'string' && e.trim() ? e.trim() : null;
  const id = (obj && obj.id) || (a && a.default_did) || null;
  const num = (obj && obj.number) || str || (a && a.default_did_number) || null;
  const src = (obj && obj.source) || (num ? (a && a.default_did ? 'agent' : 'tenant') : null);
  const last10 = num ? didLast10(num) : '';
  return {
    did_id: id ? String(id).slice(0, 64) : null,
    did_number: num ? String(num).slice(0, 30) : null,
    did_last10: last10 || null,
    did_source: src ? String(src).slice(0, 12) : null,
  };
}

// One 9ance call record -> one clean row of our nineance_calls table. Customer = the other party: to_number on an outbound call, from_number on an inbound one.
function callFromApi(c) {
  if (!c || typeof c !== 'object' || !c.id) return null;
  const dir = String(c.direction || '').toLowerCase() === 'inbound' ? 'inbound' : 'outbound';
  const cust = normPhone(dir === 'inbound' ? c.from_number : c.to_number);
  const t = (v) => { const d = v ? new Date(v) : null; return d && !isNaN(d) ? d.toISOString() : null; };
  const n = (v) => { const x = Number(v); return Number.isFinite(x) ? Math.max(0, Math.round(x)) : 0; };
  const talk = n(c.talk_duration_secs);
  const answeredAt = t(c.answered_at);
  const status = String(c.status || '').toLowerCase().slice(0, 40);
  return {
    call_id: String(c.id), provider_call_id: c.provider_call_id ? String(c.provider_call_id) : null, direction: dir, status,
    call_result: c.call_result ? String(c.call_result).slice(0, 60) : null,
    agent_uuid: c.agent ? String(c.agent) : null, agent_name: c.agent_name ? String(c.agent_name).slice(0, 80) : null,
    customer_number: cust || null, from_number: c.from_number ? String(c.from_number) : null, to_number: c.to_number ? String(c.to_number) : null, did_number: c.did_number ? String(c.did_number) : null,
    started_at: t(c.started_at), answered_at: answeredAt, ended_at: t(c.ended_at),
    duration_secs: n(c.duration_secs), ring_secs: n(c.ring_secs), talk_secs: talk,
    connected: talk > 0,                                                     // only talk time proves a conversation: 9ance sets answered_at on unanswered calls too (audit 2026-12-30)
    has_recording: !!(c.recording_url || c.can_download_recording),
    disposition: c.disposition ? String(c.disposition).slice(0, 60) : null,
  };
}

// The dial link for one customer. 9ance hands back a template carrying {mobile}; anything else is
// refused rather than guessed at, so a bad template can never send a caller to the wrong number.
function dialUrl(template, mobile) {
  const t = String(template || '').trim();
  const m = normPhone(mobile);
  if (!/^https:\/\//i.test(t)) throw new Error('9ance browser phone: the dial address must be https');
  if (t.indexOf('{mobile}') < 0) throw new Error('9ance browser phone: the dial address has no {mobile} placeholder');
  if (m.length !== 10) throw new Error('9ance browser phone: not a valid 10 digit number');
  return t.replace(/\{mobile\}/g, encodeURIComponent(m));
}

const svc = (s) => (s.serviceToken ? { 'X-Service-Token': s.serviceToken } : {});

function jwtExp(token) {
  try { const p = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64').toString('utf8')); return p.exp ? p.exp * 1000 : 0; } catch (e) { return 0; }
}

class NineanceError extends Error {
  constructor(status, message, providerError) { super(message); this.status = status; this.providerError = providerError || null; }
}

// http(cfg) -> { status, data, headers }; must not throw on non-2xx (validateStatus), so the client can read 401 / 503 itself.
const axiosHttp = (cfg) => axios({ ...cfg, validateStatus: () => true });

function createClient({ settings: getSettings = settings, http = axiosHttp, sleep = (ms) => new Promise(r => setTimeout(r, ms)), now = () => Date.now() } = {}) {
  let access = null, refresh = null, accessExp = 0, authBusy = null;

  const fail = (r, what) => {
    const d = r && r.data;
    const detail = d && typeof d === 'object' ? (d.detail || d.error || d.message) : (typeof d === 'string' ? d.slice(0, 120) : '');
    return new NineanceError(r ? r.status : 0, `9ance ${what} failed${r && r.status ? ' (' + r.status + ')' : ''}${detail ? ': ' + String(detail).slice(0, 200) : ''}`, d && d.provider_error ? String(d.provider_error).slice(0, 200) : null);
  };

  async function login() {
    const s = getSettings();
    if (!s.configured) throw new NineanceError(0, '9ance is not configured (NINEANCE_JWT, or NINEANCE_EMAIL / NINEANCE_PASSWORD, missing)');
    if (s.jwt) { access = s.jwt; refresh = null; accessExp = jwtExp(s.jwt) || now() + 24 * 3600e3; return; }   // fixed long-lived token: nothing to log in to
    const headers = { 'Content-Type': 'application/json', 'X-Device-Fingerprint': s.deviceId, ...svc(s) };
    const body = { email: s.email, password: s.password };
    // The token-pair endpoint first (no web captcha), then the normal login.
    let r = await http({ method: 'post', url: s.base + '/api/auth/token/', data: body, headers, timeout: 20000 });
    if (!(r.status >= 200 && r.status < 300 && r.data && r.data.access)) r = await http({ method: 'post', url: s.base + '/api/auth/login/', data: body, headers, timeout: 20000 });
    if (!(r.status >= 200 && r.status < 300 && r.data && r.data.access)) throw fail(r, 'login');
    access = r.data.access; refresh = r.data.refresh || null; accessExp = jwtExp(access) || now() + 55 * 60000;
  }
  async function refreshToken() {
    const s = getSettings();
    if (!refresh) return login();
    const r = await http({ method: 'post', url: s.base + '/api/auth/token/refresh/', data: { refresh }, headers: { 'Content-Type': 'application/json', ...svc(s) }, timeout: 20000 });
    if (r.status >= 200 && r.status < 300 && r.data && r.data.access) { access = r.data.access; accessExp = jwtExp(access) || now() + 55 * 60000; return; }
    access = refresh = null; return login();
  }
  function ensureToken(force) {
    if (!force && access && accessExp - now() > 90000) return Promise.resolve();
    if (!authBusy) authBusy = (access && refresh ? refreshToken() : login()).finally(() => { authBusy = null; });
    return authBusy;
  }

  // method, path (with trailing slash), { params, data, stream }. Retries: 401 once after a fresh token, 503 / 502 up to twice with a short wait.
  async function request(method, path, { params, data, stream, timeout = 25000 } = {}) {
    const s = getSettings();
    await ensureToken(false);
    let r, tries = 0, refreshed = false;
    for (;;) {
      r = await http({ method, url: s.base + path, params, data, responseType: stream ? 'stream' : 'json', timeout, headers: { Authorization: 'Bearer ' + access, ...svc(s), ...(data ? { 'Content-Type': 'application/json' } : {}) } });
      if (r.status === 401 && !refreshed) { refreshed = true; await ensureToken(true); continue; }
      if ((r.status === 503 || r.status === 502) && tries < 2) { tries++; await sleep(r.status === 503 ? 2500 * tries : 1500 * tries); continue; }
      break;
    }
    if (!(r.status >= 200 && r.status < 300)) throw fail(r, method.toUpperCase() + ' ' + path);
    return r;
  }

  return {
    request,
    async testConnection() { return (await request('post', '/api/telephony/config/test/')).data; },
    async listAgents() { return rows((await request('get', '/api/telephony/agents/', { params: { page_size: 200 } })).data); },
    async syncAgents() { return (await request('post', '/api/telephony/agents/sync/')).data; },
    async syncDids() { return (await request('post', '/api/telephony/dids/sync/')).data; },
    async listDids() { return rows((await request('get', '/api/telephony/dids/')).data); },
    async clickToCall({ customer_number, agent_id, lead_id, did_id, wait_seconds }) {
      const body = { customer_number: normPhone(customer_number), agent_id };
      if (lead_id) body.lead_id = lead_id;
      if (did_id) body.did_id = did_id;
      if (wait_seconds) body.wait_seconds = wait_seconds;
      return (await request('post', '/api/telephony/calls/click-to-call/', { data: body })).data;
    },
    // Calls newest first. params: since, until, agent_id, phone, status, direction, page, page_size, sync=1 (pull the latest from 9ance first).
    async listCalls(params) { const d = (await request('get', '/api/telephony/calls/', { params })).data; return { rows: rows(d), count: d && d.count != null ? d.count : null, next: !!(d && d.next) }; },
    async recording(callId, download) { return request('get', '/api/telephony/calls/' + encodeURIComponent(callId) + '/recording/', { params: download ? { download: 1 } : undefined, stream: true, timeout: 60000 }); },
    async disposition(callId, { disposition, notes, follow_up_at }) {
      const body = { disposition }; if (notes) body.notes = String(notes).slice(0, 500); if (follow_up_at) body.follow_up_at = follow_up_at;
      return (await request('post', '/api/telephony/calls/' + encodeURIComponent(callId) + '/disposition/', { data: body })).data;
    },
    async softphoneConfig() { return (await request('get', '/api/telephony/agents/me/softphone-config/')).data; },
    async listDispositions() { return rows((await request('get', '/api/telephony/dispositions/')).data); },
    async createDisposition({ label, value, color }) { return (await request('post', '/api/telephony/dispositions/', { data: { label, value, color } })).data; },
    async liveCalls() { return (await request('get', '/api/telephony/calls/live/')).data; },
    async agentAnalytics(date) { return (await request('get', '/api/telephony/analytics/agents/', { params: date ? { date } : undefined })).data; },
    async dashboard() { return (await request('get', '/api/telephony/provider-dashboard/')).data; },
    _state() { return { hasToken: !!access, expiresInSec: access ? Math.round((accessExp - now()) / 1000) : 0 }; },
  };
}

module.exports = { settings, normPhone, rows, callFromApi, didLast10, didFromAgent, dialUrl, createClient, NineanceError, plain };
