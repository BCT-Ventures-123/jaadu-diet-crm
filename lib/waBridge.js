// WhatsApp bridge: the CRM decides what to message and when; the WhatsApp project only sends and reports back (see the handoff pack, section 3).
//   GET  /api/wa/queue   -> messages to send now (leased 10 minutes)      GET /api/wa/check -> final go / no-go right before a send
//   POST /api/wa/result  -> sent / delivered / read / failed / skipped / clicked_* / replied_text / optout (idempotent)
// Timeline per COD order (owner 2026-11-23): message 0 at once (ANY hour), then a reminder 4 hours after the previous message was SENT, and a second reminder 4 hours after that: THREE messages a day, all with the SAME approved
// confirm template (keys confirm, reminder_1, reminder_2 all map to cod_order_confirm in the sender). Reminders are never sent at night (21:00-08:00 India time): one that falls due at night goes at 08:00.
// Never once the order is confirmed or cancelled by anybody, a person spoke to the customer in the last 3 hours (reminders only), the customer opted out, or asked for a change of address / cancel.
// (Owner 2026-11-23: no wait after an IVR call, no wait for a planned callback.)
// Mode: WA_MODE = off (queue always empty) | test (only the owner's test numbers) | on (real orders created after WA_GO_LIVE).
const crypto = require('crypto');
const num = (v, d) => { const n = Number(v); return v !== undefined && v !== '' && v !== null && Number.isFinite(n) ? n : d; };
const plain = (v) => String(v === undefined || v === null ? '' : v).trim().replace(/^["']|["']$/g, '').trim();
const last10 = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };
const waNumber = (p) => { const t = last10(p); return /^[6-9]\d{9}$/.test(t) ? '91' + t : null; };   // digits with country code, as the contract says
const KEYS = ['confirm', 'reminder_1', 'reminder_2', 'reminder_3', 'reminder_4'];   // steps 0 to 2: day 1 (at once, +4 h, +8 h). Steps 3 and 4: one more message on each of the next two mornings (owner 2026-11-25), all with the same approved confirm template
const EVENTS = ['sent', 'delivered', 'read', 'failed', 'skipped', 'clicked_confirm', 'clicked_change_address', 'clicked_cancel', 'replied_text', 'optout', 'clicked_ndr_yes', 'clicked_ndr_no', 'clicked_ofd_alt', 'ship_reply'];   // the last four: replies to the shipping messages (lib/waNotify.js); ship_reply = what the customer chose or typed (slot, date, address, alternate number)
const CONNECTED = ['confirmed', 'cancelled', 'callback', 'address_fix', 'dnc', 'escalated'];     // same as config.CONNECTED_DISPOSITIONS: a person really spoke to the customer
// Provider error codes that mean "this number cannot get WhatsApp": no more WhatsApp for the order (calls and IVR go on).
const UNREACHABLE = ['131026', '131021', '131047', '470', '1013'];

// ---- Message plan v2 (owner 2026-12-15), behind WA_V2 (off by default: nothing above or below changes while it is off) ----
// Message 1 is still the old approved template (key confirm). Messages 2 to 5 have their own templates, and wait from the PREVIOUS message: 2 = 5 min after message 1 ("we tried to call you", in the customer's regional language for half of the orders = A/B test),
// 3 = 30 min after message 2, 4 = 4 h after message 3, 5 = 24 h after message 4. Never at night. Step numbers stay 0 to 4, so the call-centre flow reports (wa2 = step 1) keep working. Only for orders of the fast flow.
const V2_KEYS = ['m2_en', 'm2_hi', 'm2_mr', 'm2_bn', 'm3_en', 'm4_en', 'm5_en'];
const V2_STEP = { m2: 1, m3: 2, m4: 3, m5: 4 };
const normState = (p) => String(p || '').toLowerCase().replace(/[^a-z]/g, '');
const SOUTH_STATES = new Set(['telangana', 'andhrapradesh', 'karnataka', 'kerala', 'tamilnadu', 'puducherry', 'pondicherry', 'ts', 'tg', 'ap', 'ka', 'kl', 'tn', 'py']);
// Marathi for Maharashtra, Bengali for West Bengal and Tripura, English for the south (no A/B test there), Hindi for everything else (also an unreadable state).
function langForState(province) {
  const n = normState(province);
  if (n === 'maharashtra' || n === 'mh') return 'mr';
  if (n === 'westbengal' || n === 'tripura' || n === 'wb' || n === 'tr') return 'bn';
  if (SOUTH_STATES.has(n)) return 'en';
  return 'hi';
}
// The same order always lands in the same group (a hash of its id), so a retry never switches the language.
function abGroup(id, pct) { const h = crypto.createHash('sha256').update(String(id || '')).digest(); return (h.readUInt16BE(0) % 100) < pct ? 'regional' : 'english'; }
function v2Key(step, f, s) {
  if (step === 0) return KEYS[0];
  if (step === 1) { const lang = langForState(f.shipping_province); return (lang === 'en' || abGroup(f.id || f.order_name || f.phone, s.v2.regionalPct) !== 'regional') ? 'm2_en' : 'm2_' + lang; }
  return ['', '', 'm3_en', 'm4_en', 'm5_en'][step];
}
const DAY_WORDS = { en: ['today', 'tomorrow'], hi: ['आज', 'कल'], mr: ['आज', 'उद्या'], bn: ['আজ', 'আগামীকাল'] };
// "today" when the message goes out before the 2 PM India cut-off, else "tomorrow", in the language of the template.
function dispatchDay(now, lang, cutoffHour) { const w = DAY_WORDS[lang] || DAY_WORDS.en; return istHour(now) < cutoffHour ? w[0] : w[1]; }

function settings(env = process.env) {
  const raw = plain(env.WA_MODE || 'off').toLowerCase();
  const mode = ['true', '1', 'yes', 'enabled', 'enable'].includes(raw) ? 'on' : raw;
  const tests = plain(env.WA_TEST_NUMBERS || env.IVR_TEST_NUMBERS || '').split(/[,\s;]+/).map(last10).filter(Boolean);
  const goLive = plain(env.WA_GO_LIVE) ? new Date(plain(env.WA_GO_LIVE)) : null;
  return {
    mode: ['off', 'test', 'on'].includes(mode) ? mode : 'off', key: plain(env.WA_SHARED_KEY),
    goLive: goLive && !isNaN(goLive) ? goLive : null, testNumbers: tests,
    quietFrom: num(plain(env.WA_QUIET_FROM), 21), quietTo: num(plain(env.WA_QUIET_TO), 8),
    reminderHours: num(plain(env.WA_REMINDER_HOURS), 4), maxReminders: Math.min(2, Math.max(0, num(plain(env.WA_MAX_REMINDERS), 2))),   // same-day reminders (steps 1 and 2)
    // Next-morning messages for orders still unconfirmed (steps 3 and 4): at most WA_DAILY_FOLLOWUPS of them, at WA_DAY_HOUR India time (empty = the best hour learned from the customers' taps, 9 to 13), only while the order is younger than WA_FOLLOWUP_MAX_AGE_DAYS, and paced so a burst never goes out at once.
    followups: Math.min(2, Math.max(0, num(plain(env.WA_DAILY_FOLLOWUPS), 2))), dayHourFixed: plain(env.WA_DAY_HOUR) === '' ? null : Math.min(20, Math.max(8, num(plain(env.WA_DAY_HOUR), 9))),
    followupMaxAgeDays: num(plain(env.WA_FOLLOWUP_MAX_AGE_DAYS), 4), followupPace: Math.max(1, num(plain(env.WA_FOLLOWUP_PACE), 20)), dayHour: 9,
    holdMinutes: Math.max(0, num(plain(env.WA_HOLD_MINUTES), 0)),            // a fixed head start for WhatsApp, whatever the callers are doing (0 = off, the default)
    busyHoldMinutes: Math.max(0, num(plain(env.WA_BUSY_HOLD_MINUTES), 30)),    // owner rule: when the team the order belongs to is busy or absent, WhatsApp gets this head start before a caller sees the order; when the callers have spare time they call in parallel
    personHours: num(plain(env.WA_PERSON_HOURS), 3), ivrGapMinutes: num(plain(env.WA_IVR_GAP_MINUTES), 60),
    // Only these messages are offered (same list as BRIDGE_ENABLED_KEYS on the WhatsApp service). Default: the first message and two reminders, all sent with the approved confirm template.
    enabledKeys: plain(env.WA_ENABLED_KEYS || 'confirm,reminder_1,reminder_2,reminder_3,reminder_4').toLowerCase().split(/[,\s;]+/).filter(k => KEYS.includes(k)),
    reminderMaxAgeH: num(plain(env.WA_REMINDER_MAX_AGE_H), 24),
    flow: require('./ccFlow').settings(env),      // call-centre fast flow: message 2 goes 5 minutes after the order (see decide)
    // Message plan v2: WA_V2=on switches it on (the sender must have the m2_*, m3_en, m4_en, m5_en keys in BRIDGE_ENABLED_KEYS first). Gaps are minutes after the PREVIOUS message was sent.
    v2: { on: ['on', 'true', '1', 'yes'].includes(plain(env.WA_V2).toLowerCase()), regionalPct: Math.min(100, Math.max(0, num(plain(env.WA_V2_REGIONAL_PCT), 50))),
      m2Min: num(plain(env.WA_V2_M2_MIN), 5), m3Min: num(plain(env.WA_V2_M3_MIN), 30), m4Min: num(plain(env.WA_V2_M4_MIN), 240), m5Min: num(plain(env.WA_V2_M5_MIN), 1440), cutoffHour: num(plain(env.WA_V2_CUTOFF_HOUR), 14) },
    minAmount: num(plain(env.WA_MIN_AMOUNT), 350), leaseMinutes: num(plain(env.WA_LEASE_MINUTES), 10), batch: Math.min(200, Math.max(1, num(plain(env.WA_BATCH), 50))),
  };
}

const istHour = (t) => new Date(new Date(t).getTime() + 5.5 * 3600e3).getUTCHours();
function inQuiet(t, s) { const h = istHour(t); return s.quietFrom > s.quietTo ? (h >= s.quietFrom || h < s.quietTo) : (h >= s.quietFrom && h < s.quietTo); }
// the next moment the quiet hours end (08:00 India time)
function quietEnds(t, s) {
  const d = new Date(new Date(t).getTime() + 5.5 * 3600e3);
  let end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), s.quietTo, 0, 0);
  if (end <= d.getTime()) end += 86400e3;
  return new Date(end - 5.5 * 3600e3);
}

// One order, its WhatsApp history and its call history -> what to do with it right now. Pure.
//   f: { created_at, last_step, last_status, last_sent_at, last_lease_until, person_spoke_at, ivr_at, callback_at, wa_stop, opted_out, last_error, phone }
// Returns { action: 'offer' | 'wait' | 'stop', step, template_key, reason, not_before }
function decide(f, now, s) {
  const t = new Date(now).getTime();
  if (f.opted_out) return { action: 'stop', reason: 'opted_out' };
  if (f.wa_stop) return { action: 'stop', reason: 'customer_asked_for_a_person' };
  if (!waNumber(f.phone)) return { action: 'stop', reason: 'bad_phone' };
  // "Not on WhatsApp" often arrives AFTER the message was marked sent (a delivery-status webhook). It still ends WhatsApp for this order.
  if (UNREACHABLE.includes(String(f.last_error || ''))) return { action: 'stop', reason: 'not_on_whatsapp' };
  if (s.v2 && s.v2.on && f.flow_cc) return decideV2(f, t, s);       // message plan v2 (fast-flow orders only)
  const hasMsg = f.last_step !== null && f.last_step !== undefined;
  let step = 0;
  if (hasMsg) {
    const st = String(f.last_status || '');
    if (st === 'failed') return { action: 'stop', reason: UNREACHABLE.includes(String(f.last_error || '')) ? 'not_on_whatsapp' : 'send_failed' };
    if (st === 'queued' || st === 'leased' || st === 'skipped') {
      if (st === 'leased' && f.last_lease_until && new Date(f.last_lease_until).getTime() > t) return { action: 'wait', reason: 'leased' };
      step = Number(f.last_step);                                   // not sent yet: offer the same message again (the sender de-duplicates by send_id)
    } else {                                                       // sent
      step = Number(f.last_step) + 1;
      if (step <= 2) {                                             // same-day reminders
        if (step === 1 && f.flow_cc && !f.person_spoke_at) {          // call 1 connected (owner 2026-12-11): the customer was reached, so message 2 is not sent; the normal reminder rules take over                             // fast flow (owner 2026-12-08): message 2 goes 5 minutes after the order, whatever the callers did, so the customer gets a second chance while call 2 is still to come
          const due = require('./ccFlow').dueTimes(f.created_at, s.flow).wa2.getTime();
          if (t < due) return { action: 'wait', reason: 'flow_wait', not_before: new Date(due) };
          if (!s.enabledKeys.includes(KEYS[1])) return { action: 'wait', reason: 'template_not_enabled' };
          return { action: 'offer', step: 1, template_key: KEYS[1], reason: 'flow_second_message' };
        }
        if (step > s.maxReminders) return { action: 'stop', reason: 'all_reminders_sent' };
        if (t - new Date(f.last_sent_at).getTime() > s.reminderMaxAgeH * 3600e3) return { action: 'stop', reason: 'too_old' };   // a day later the next-morning message takes over
        const due = new Date(f.last_sent_at).getTime() + s.reminderHours * 3600e3;
        if (t < due) return { action: 'wait', reason: 'not_yet', not_before: new Date(due) };
      } else {                                                     // next-morning messages (steps 3 and 4)
        if (Number(f.last_step) < 2 || step - 2 > s.followups) return { action: 'stop', reason: 'all_followups_sent' };
        if (f.created_at && t - new Date(f.created_at).getTime() > s.followupMaxAgeDays * 86400e3) return { action: 'stop', reason: 'too_old' };
        const due = nextMorning(new Date(f.last_sent_at).getTime(), s);
        if (t < due.getTime()) return { action: 'wait', reason: 'next_morning', not_before: due };
        if (istHour(t) >= s.dayHour + 4) return { action: 'wait', reason: 'morning_only', not_before: nextMorning(t - 16 * 3600e3 + 1, s) };   // only in the morning window (the chosen hour and the 4 hours after): later in the day it waits for tomorrow
      }
    }
  }
  if (!s.enabledKeys.includes(KEYS[step])) return { action: 'wait', reason: 'template_not_enabled' };
  if (step > 0 && !(step === 1 && f.flow_cc && !f.person_spoke_at)) {                    // reminders only (the fast flow's message 2 ignores both checks: it goes 5 minutes after the order): not right after a person really spoke to the customer, and never at night (the first message may go at any hour)
    if (f.person_spoke_at && t - new Date(f.person_spoke_at).getTime() < s.personHours * 3600e3) return { action: 'wait', reason: 'person_spoke_recently' };
    if (inQuiet(t, s)) return { action: 'wait', reason: 'quiet_hours', not_before: quietEnds(t, s) };
  }
  return { action: 'offer', step, template_key: KEYS[step], reason: step === 0 ? 'new_order' : (step >= 3 ? 'next_morning' : 'reminder') };
}

// Message plan v2 for one order of the fast flow (see the block at the top). Same return shape as decide().
function decideV2(f, t, s) {
  const v = s.v2;
  const hasMsg = f.last_step !== null && f.last_step !== undefined;
  let step = 0;
  if (hasMsg) {
    const st = String(f.last_status || '');
    if (st === 'failed') return { action: 'stop', reason: UNREACHABLE.includes(String(f.last_error || '')) ? 'not_on_whatsapp' : 'send_failed' };
    if (st === 'queued' || st === 'leased' || st === 'skipped') {
      if (st === 'leased' && f.last_lease_until && new Date(f.last_lease_until).getTime() > t) return { action: 'wait', reason: 'leased' };
      step = Number(f.last_step);                                   // not sent yet: offer the same message again (the sender de-duplicates by send_id)
    } else {                                                       // sent
      const last = Number(f.last_step);
      step = last + 1;
      if (step === 1 && f.person_spoke_at) step = 2;                // a call reached the customer: "we could not reach you" would be untrue, so message 2 is skipped
      if (step > 4) return { action: 'stop', reason: 'all_messages_sent' };
      if (f.created_at && t - new Date(f.created_at).getTime() > s.followupMaxAgeDays * 86400e3) return { action: 'stop', reason: 'too_old' };
      const gap = step === 1 ? v.m2Min : step === 2 ? (last === 0 ? s.reminderHours * 60 : v.m3Min) : step === 3 ? v.m4Min : v.m5Min;
      const due = new Date(f.last_sent_at).getTime() + gap * 60e3;
      if (t < due) return { action: 'wait', reason: 'not_yet', not_before: new Date(due) };
    }
  }
  const key = v2Key(step, f, s);
  if (step === 0 && !s.enabledKeys.includes(key)) return { action: 'wait', reason: 'template_not_enabled' };
  if (step > 0 && !(step === 1 && !f.person_spoke_at)) {           // like the old reminders: not right after a person really spoke to the customer, never at night (message 2 follows the fast flow and ignores both)
    if (f.person_spoke_at && t - new Date(f.person_spoke_at).getTime() < s.personHours * 3600e3) return { action: 'wait', reason: 'person_spoke_recently' };
    if (inQuiet(t, s)) return { action: 'wait', reason: 'quiet_hours', not_before: quietEnds(t, s) };
  }
  return { action: 'offer', step, template_key: key, reason: step === 0 ? 'new_order' : step === 1 ? 'flow_second_message' : 'v2_message_' + (step + 1) };
}

// The next-morning message goes at the first dayHour (India time) that is at least 16 hours after the previous message was sent.
function nextMorning(lastSentMs, s) {
  const d = new Date(lastSentMs + 16 * 3600e3 + 5.5 * 3600e3);
  let at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), s.dayHour, 0, 0);
  if (at < d.getTime()) at += 86400e3;
  return new Date(at - 5.5 * 3600e3);
}

// The best hour for the next-morning message, learned from the customers: among 9 to 13 India time (so a confirmation can still ship the same day), the hour whose messages got a tap or a reply
// within 3 hours most often, over the last 14 days; an hour needs at least 30 messages to count. No data yet: 9 AM. Cached for 6 hours.
let hourCache = { at: 0, v: null };
async function learnedDayHour(db, now) {
  const t = new Date(now).getTime();
  if (hourCache.v && t - hourCache.at < 6 * 3600e3) return hourCache.v;
  let table = [];
  try {
    table = await db(`SELECT EXTRACT(HOUR FROM (m.sent_at AT TIME ZONE 'Asia/Kolkata'))::int AS hour, COUNT(*)::int AS sent,
        COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM wa_events e WHERE e.send_id = m.send_id AND e.event IN ('clicked_confirm', 'clicked_cancel', 'clicked_change_address', 'replied_text')
                                       AND e.at BETWEEN m.sent_at AND m.sent_at + INTERVAL '3 hours'))::int AS tapped
      FROM wa_messages m WHERE NOT m.is_test AND m.step <= 4 AND m.status = 'sent' AND m.sent_at > $1 GROUP BY 1 ORDER BY 1`, [new Date(t - 14 * 86400e3)]);
  } catch (e) { table = []; }
  let best = null;
  for (const r of table) {
    if (r.hour < 9 || r.hour > 13 || r.sent < 30) continue;
    const rate = r.tapped / r.sent;
    if (!best || rate > best.rate + 1e-9) best = { hour: r.hour, rate };
  }
  hourCache = { at: t, v: { hour: best ? best.hour : 9, learned: !!best, table: table.map(r => ({ hour: r.hour, sent: r.sent, tapped: r.tapped, rate: r.sent ? Math.round(1000 * r.tapped / r.sent) / 10 : 0 })) } };
  return hourCache.v;
}

const sendIdOf = (orderId, step) => `${orderId}-s${step}`;

// How long WhatsApp keeps a brand-new order to itself, before a caller may call. bw = { cc: pace, aman: pace } from autopilot (uncalled, capacity, active_agents); team = the order's team ('CC' | 'InHouse').
// Busy = nobody of that team is working, or it has more uncalled leads than it can call before the 2 PM deadline. A fixed WA_HOLD_MINUTES always wins. If the workload is unknown the callers are not held back.
function holdMinutes(team, bw, s) {
  if (s.holdMinutes > 0) return s.holdMinutes;
  const b = bw && bw[team === 'InHouse' ? 'aman' : 'cc'];
  if (!b) return 0;
  const busy = Number(b.active_agents) === 0 || Number(b.uncalled) > Number(b.capacity);
  return busy ? s.busyHoldMinutes : 0;
}

let ready = false;
async function ensureTables(db) {
  if (ready) return;
  await db(`CREATE TABLE IF NOT EXISTS wa_messages (
    send_id TEXT PRIMARY KEY, order_id UUID, order_name TEXT, phone10 TEXT, step INT NOT NULL DEFAULT 0, template_key TEXT, is_test BOOLEAN NOT NULL DEFAULT FALSE,
    status TEXT NOT NULL DEFAULT 'queued', leased_at TIMESTAMPTZ, lease_until TIMESTAMPTZ, sent_at TIMESTAMPTZ, delivered_at TIMESTAMPTZ, read_at TIMESTAMPTZ,
    provider_message_id TEXT, error_code TEXT, error_text TEXT, variables JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await db(`CREATE INDEX IF NOT EXISTS wa_messages_order_idx ON wa_messages (order_id, step)`);
  await db(`CREATE INDEX IF NOT EXISTS wa_messages_provider_idx ON wa_messages (provider_message_id)`);
  await db(`CREATE TABLE IF NOT EXISTS wa_events (
    id BIGSERIAL PRIMARY KEY, dedupe_key TEXT UNIQUE NOT NULL, send_id TEXT, order_id UUID, event TEXT NOT NULL, provider_message_id TEXT, at TIMESTAMPTZ,
    error_code TEXT, error_text TEXT, text TEXT, applied TEXT, received_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await db(`CREATE INDEX IF NOT EXISTS wa_events_order_idx ON wa_events (order_id, event)`);
  await db(`CREATE TABLE IF NOT EXISTS wa_optouts (phone10 TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await db(`CREATE TABLE IF NOT EXISTS wa_flags (name TEXT PRIMARY KEY, value TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  ready = true;
}
const _reset = () => { ready = false; hourCache = { at: 0, v: null }; };

async function hasIvrTable(db) { try { const r = await db(`SELECT to_regclass('ivr_calls') AS t`); return !!(r && r[0] && r[0].t); } catch (e) { return false; } }

// Real orders that may need a message. Only pending COD orders created after the go-live time; the rules above decide the rest.
async function candidates(db, now, s, onlyId) {
  const ivr = await hasIvrTable(db);
  const since = new Date(Math.max(s.goLive ? s.goLive.getTime() : 0, new Date(now).getTime() - 5 * 86400e3));
  const rows = await db(`SELECT o.id, o.order_name, o.customer_name, o.customer_phone AS phone, o.total_price, o.created_at, o.callback_at,
      o.shipping_address1, o.shipping_address2, o.shipping_city, o.shipping_province, o.shipping_zip,
      m.step AS last_step, m.status AS last_status, m.sent_at AS last_sent_at, m.lease_until AS last_lease_until, m.error_code AS last_error,
      (SELECT MAX(l.created_at) FROM lead_call_log l WHERE l.order_id = o.id AND l.disposition = ANY($2)) AS person_spoke_at,
      ${ivr ? `(SELECT MAX(i.placed_at) FROM ivr_calls i WHERE i.order_id = o.id AND NOT i.is_test AND i.status IN ('placed', 'answered'))` : 'NULL::timestamptz'} AS ivr_at,
      EXISTS (SELECT 1 FROM wa_events e WHERE e.order_id = o.id AND e.event IN ('clicked_cancel', 'clicked_change_address', 'replied_text')) AS wa_stop,
      EXISTS (SELECT 1 FROM wa_optouts p WHERE p.phone10 = right(regexp_replace(COALESCE(o.customer_phone, ''), '[^0-9]', '', 'g'), 10)) AS opted_out, o.assigned_to,
      o.risk_score, COALESCE(o.is_repeat_customer, FALSE) AS is_repeat_customer
    FROM orders_master o
    LEFT JOIN LATERAL (SELECT w.step, w.status, w.sent_at, w.lease_until, w.error_code FROM wa_messages w WHERE w.order_id = o.id AND w.step <= 4 ORDER BY w.step DESC LIMIT 1) m ON TRUE
    WHERE o.confirmation_status = 'pending' AND UPPER(COALESCE(o.payment_method, 'COD')) = 'COD' AND COALESCE(o.total_price, 0) >= $3
      AND o.created_at >= $1 AND COALESCE(o.is_blacklisted, FALSE) = FALSE AND COALESCE(o.is_duplicate, FALSE) = FALSE
      AND COALESCE(o.dnc, FALSE) = FALSE AND ${require('./queueGuard').notBlacklisted('o')} AND o.wrong_number_at IS NULL${onlyId ? ' AND o.id = $4' : ''}
    ORDER BY o.created_at ASC LIMIT 3000`, onlyId ? [since, CONNECTED, s.minAmount, onlyId] : [since, CONNECTED, s.minAmount]);
  const flow = require('./ccFlow');
  rows.forEach(r => { r.flow_cc = flow.flowOwned(r, s.flow) && flow.flowOrder(r.created_at, s.flow); });      // an order of the fast flow (the call centre's, or Aman's duty order)
  return rows;
}

// What the sender should send now. Marks each item as leased so a second poll does not return it again.
async function queue(db, now = new Date(), env = process.env, limit) {
  const s = settings(env);
  await ensureTables(db);
  const out = { now: new Date(now).toISOString(), mode: s.mode, items: [] };
  if (s.mode === 'off') return out;
  const max = Math.min(Number(limit) || s.batch, s.batch);
  const leaseUntil = new Date(new Date(now).getTime() + s.leaseMinutes * 60e3);
  const lease = async (row) => {
    const r = await db(`INSERT INTO wa_messages (send_id, order_id, order_name, phone10, step, template_key, is_test, status, leased_at, lease_until, variables)
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'leased', $8, $9, $10)
        ON CONFLICT (send_id) DO UPDATE SET status = 'leased', leased_at = EXCLUDED.leased_at, lease_until = EXCLUDED.lease_until
        WHERE wa_messages.status IN ('queued', 'skipped') OR (wa_messages.status = 'leased' AND wa_messages.lease_until < $8) RETURNING send_id`,
      [row.send_id, row.order_id, row.order_name, row.phone10, row.step, row.template_key, !!row.is_test, new Date(now), leaseUntil, JSON.stringify(row.variables)]);
    return r.length > 0;
  };
  // 1) test messages the owner asked for (to his own numbers only)
  const tests = await db(`SELECT send_id, order_name, phone10, step, template_key, variables FROM wa_messages WHERE is_test AND (status = 'queued' OR (status = 'leased' AND lease_until < $1)) ORDER BY created_at LIMIT $2`, [new Date(now), max]);
  for (const t of tests) {
    if (out.items.length >= max) break;
    if (!s.testNumbers.includes(t.phone10)) continue;
    if (await lease({ ...t, order_id: null, is_test: true, variables: t.variables || {} })) out.items.push({ send_id: t.send_id, order_id: null, order_name: t.order_name, step: t.step, template_key: t.template_key, to: '91' + t.phone10, variables: t.variables || {}, lease_until: leaseUntil.toISOString() });
  }
  // 2) real orders
  if (s.mode === 'test' || (s.mode === 'on' && s.goLive)) {
    const rows = await candidates(db, now, s);
    s.dayHour = s.dayHourFixed !== null ? s.dayHourFixed : (await learnedDayHour(db, now)).hour;     // the hour of the next-morning messages
    let followupItems = 0;
    for (const f of rows) {
      if (out.items.length >= max) break;
      const p10 = last10(f.phone);
      if (s.mode === 'test' && !s.testNumbers.includes(p10)) continue;
      const d = decide(f, now, s);
      if (d.action !== 'offer') continue;
      if (d.step >= 3 && followupItems >= s.followupPace) continue;           // next-morning messages are paced: never a burst
      const address = [f.shipping_address1, f.shipping_address2, f.shipping_city, f.shipping_province, f.shipping_zip].map(x => String(x || '').trim()).filter(Boolean).join(', ');
      const variables = { customer_name: String(f.customer_name || '').trim().split(/\s+/)[0] || 'Customer', amount: String(Math.round(Number(f.total_price) || 0)), order_name: f.order_name || '', product: 'Arjuna Cardio Care Tea',
        delivery_address: (address || 'the address on your order').slice(0, 300) };
      if (V2_KEYS.includes(d.template_key)) variables.dispatch_day = dispatchDay(now, d.template_key.split('_').pop(), s.v2.cutoffHour);       // v2 messages promise a dispatch day, in the template's language
      const row = { send_id: sendIdOf(f.id, d.step), order_id: f.id, order_name: f.order_name, phone10: p10, step: d.step, template_key: d.template_key, variables };
      if (await lease(row)) { out.items.push({ send_id: row.send_id, order_id: f.id, order_name: f.order_name, step: d.step, template_key: d.template_key, to: waNumber(f.phone), variables, lease_until: leaseUntil.toISOString() }); if (d.step >= 3) followupItems++; }
    }
  }
  // 3) shipping messages: prepaid confirmation, out for delivery, delivery failed (lib/waNotify.js). Off until WA_NOTIFY_KEYS names them.
  try { out.items.push(...await require('./waNotify').queueItems(db, now, require('./waNotify').settings(env), max - out.items.length, lease, leaseUntil)); }
  catch (e) { console.error('[WA] shipping messages failed:', e.message); }
  return out;
}

// Final go / no-go right before a send. Looks at the order again, so a confirmation that happened a second ago still stops the message.
async function check(db, sendId, now = new Date(), env = process.env) {
  const s = settings(env);
  await ensureTables(db);
  if (s.mode === 'off') return { send: false, reason: 'mode_off' };
  const m = (await db(`SELECT * FROM wa_messages WHERE send_id = $1`, [String(sendId || '')]))[0];
  if (!m) return { send: false, reason: 'unknown_send_id' };
  if (m.status === 'sent') return { send: false, reason: 'already_sent' };
  if (m.status === 'failed') return { send: false, reason: 'failed_before' };
  if (m.is_test) return s.testNumbers.includes(m.phone10) ? { send: true } : { send: false, reason: 'not_a_test_number' };
  if (Number(m.step) >= 10) return require('./waNotify').check(db, m, now, env);        // shipping messages have their own rules
  if (s.mode === 'test' && !s.testNumbers.includes(m.phone10)) return { send: false, reason: 'test_mode' };
  const rows = await candidates(db, now, s, m.order_id);
  const f = rows[0];
  if (!f) return { send: false, reason: 'order_no_longer_pending' };
  if (f.flow_cc === undefined) f.flow_cc = false;
  if (m.step > 0 && !(Number(m.step) === 1 && f.flow_cc && !f.person_spoke_at) && inQuiet(now, s)) return { send: false, reason: 'quiet_hours' };
  const d = decide({ ...f, last_step: m.step, last_status: 'queued', last_lease_until: null, last_sent_at: null }, now, s);   // judge this message as if it were not sent yet
  if (d.action === 'stop') return { send: false, reason: d.reason };
  if (m.step > 0 && d.action === 'wait') return { send: false, reason: d.reason };
  return { send: true };
}

const CLICK_NOTE = {
  clicked_change_address: 'WhatsApp: customer tapped "Change address". Please call back and fix the address.',
  clicked_cancel: 'WhatsApp: customer tapped "Cancel". Please call and try to save the order. Cancel it only if the customer says so on the call.',
};

// Save one event from the sender. The same (provider message id, event) twice changes nothing.
async function result(db, body, now = new Date(), env = process.env) {
  const s = settings(env);
  await ensureTables(db);
  const b = body || {};
  const event = String(b.event || ''), sendId = String(b.send_id || ''), pid = b.provider_message_id ? String(b.provider_message_id) : null;
  if (!EVENTS.includes(event)) return { status: 400, body: { ok: false, error: 'unknown_event' } };
  let m = sendId ? (await db(`SELECT * FROM wa_messages WHERE send_id = $1`, [sendId]))[0] : null;
  if (!m && pid) m = (await db(`SELECT * FROM wa_messages WHERE provider_message_id = $1 ORDER BY step DESC LIMIT 1`, [pid]))[0];
  // A button tapped on an OLD message (sent by the old COD flow): there is no send_id, only the Shopify order id. Find the order and treat the tap like any other (owner 2026-11-24).
  let legacy = false;
  if (!m && b.shopify_order_id && /^\d{6,20}$/.test(String(b.shopify_order_id)) && ['clicked_confirm', 'clicked_change_address', 'clicked_cancel'].includes(event)) {
    const o = (await db(`SELECT id, order_name, right(regexp_replace(COALESCE(customer_phone, ''), '[^0-9]', '', 'g'), 10) AS phone10 FROM orders_master WHERE shopify_order_id::text = $1 LIMIT 1`, [String(b.shopify_order_id)]))[0];
    if (o) { m = { send_id: 'legacy-' + String(b.shopify_order_id), order_id: o.id, order_name: o.order_name, phone10: o.phone10, step: 0, is_test: false }; legacy = true; }
  }
  // A reply to a shipping message whose send we cannot find by id (the old OFD button): find the order by its number.
  if (!m && b.order_number && /^\d{3,12}$/.test(String(b.order_number)) && ['clicked_ofd_alt', 'clicked_ndr_yes', 'clicked_ndr_no', 'ship_reply'].includes(event)) {
    const o = (await db(`SELECT id, order_name, right(regexp_replace(COALESCE(customer_phone, ''), '[^0-9]', '', 'g'), 10) AS phone10 FROM orders_master WHERE order_name = $1 LIMIT 1`, ['#' + String(b.order_number)]))[0];
    if (o) m = { send_id: 'legacy-n-' + String(b.order_number), order_id: o.id, order_name: o.order_name, phone10: o.phone10, step: 11, is_test: false };
  }
  if (!m) return { status: 404, body: { ok: false, error: 'unknown_send_id' } };
  const at = b.at && !isNaN(new Date(b.at)) ? new Date(b.at) : new Date(now);
  const key = `${pid || m.send_id}|${event}`;
  const ins = await db(`INSERT INTO wa_events (dedupe_key, send_id, order_id, event, provider_message_id, at, error_code, error_text, text)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
    [key, m.send_id, m.order_id, event, pid, at, b.error_code == null ? null : String(b.error_code), b.error_text ? String(b.error_text).slice(0, 300) : null, b.text ? String(b.text).slice(0, 500) : null]);
  if (!ins.length) return { status: 200, body: { ok: true, duplicate: true, ...(legacy ? { order_name: m.order_name } : {}) } };
  let applied = 'recorded';
  if (event === 'sent') {
    await db(`UPDATE wa_messages SET status = 'sent', sent_at = COALESCE(sent_at, $2), provider_message_id = COALESCE($3, provider_message_id), lease_until = NULL WHERE send_id = $1 AND status <> 'sent'`, [m.send_id, at, pid]);
    if (m.order_id && m.step === 0) {                                              // WhatsApp's head start before the callers see the lead: only when that team is busy or absent (see holdMinutes)
      let hold = s.holdMinutes;
      if (!hold) { try { const o = (await db(`SELECT assigned_to FROM orders_master WHERE id = $1`, [m.order_id]))[0]; hold = holdMinutes(o && o.assigned_to, await require('./autopilotDb').bandwidth(db, new Date(now)), s); } catch (e) { hold = 0; } }
      if (hold > 0) await db(`UPDATE orders_master SET lead_locked_by = 'WHATSAPP', lead_locked_at = $2 WHERE id = $1 AND confirmation_status = 'pending' AND lead_locked_by IS NULL`,
        [m.order_id, new Date(at.getTime() + (hold - 15) * 60e3)]);                // the lock clears 15 minutes after lead_locked_at, so the hold ends "hold" minutes after the send
    }
  } else if (event === 'delivered') await db(`UPDATE wa_messages SET delivered_at = COALESCE(delivered_at, $2) WHERE send_id = $1`, [m.send_id, at]);
  else if (event === 'read') await db(`UPDATE wa_messages SET read_at = COALESCE(read_at, $2) WHERE send_id = $1`, [m.send_id, at]);
  else if (event === 'failed') await db(`UPDATE wa_messages SET status = CASE WHEN status = 'sent' THEN status ELSE 'failed' END, error_code = $2, error_text = $3 WHERE send_id = $1`, [m.send_id, b.error_code == null ? null : String(b.error_code), b.error_text ? String(b.error_text).slice(0, 300) : null]);   // a late "failed" status keeps the sent time (the 4-hour clock) but still records the code
  else if (event === 'skipped') await db(`UPDATE wa_messages SET status = 'skipped', lease_until = NULL WHERE send_id = $1 AND status = 'leased'`, [m.send_id]);
  else if (event === 'optout') { if (m.phone10) await db(`INSERT INTO wa_optouts (phone10) VALUES ($1) ON CONFLICT DO NOTHING`, [m.phone10]); applied = 'optout_saved'; }
  else if (event === 'clicked_ndr_yes' || event === 'clicked_ndr_no' || event === 'clicked_ofd_alt') { if (!m.is_test) applied = await require('./waNotify').applyReply(db, event, m.order_id); }
  else if (event === 'ship_reply') { if (!m.is_test) applied = await require('./waNotify').saveReply(db, m, b, at); }
  else if (!m.is_test && m.order_id) {
    if (event === 'clicked_confirm') {
      const upd = await db(`UPDATE orders_master SET confirmation_status = 'confirmed', confirmed_at = NOW(), lead_locked_by = NULL, lead_locked_at = NULL, updated_at = NOW()
                            WHERE id = $1 AND confirmation_status = 'pending' RETURNING id`, [m.order_id]);
      if (upd.length) { await db(`SELECT log_status_change($1, 'confirmed', 'pending', 'confirmed', 'whatsapp', $2)`, [m.order_id, 'via WhatsApp button, message ' + m.send_id]); applied = 'confirmed_order'; }
      else { applied = 'order_not_pending'; await require('./confirmSource').lateConfirm(db, m.order_id, 'whatsapp'); }
    } else if (event === 'clicked_change_address' || event === 'clicked_cancel' || event === 'replied_text') {
      const note = event === 'replied_text' ? 'WhatsApp reply from the customer: "' + String(b.text || '').slice(0, 200) + '". Please call back.' : CLICK_NOTE[event];
      const upd = await db(`UPDATE orders_master SET callback_at = NOW(), callback_note = $2, lead_locked_by = CASE WHEN lead_locked_by = 'WHATSAPP' THEN NULL ELSE lead_locked_by END,
                            lead_locked_at = CASE WHEN lead_locked_by = 'WHATSAPP' THEN NULL ELSE lead_locked_at END, updated_at = NOW() WHERE id = $1 AND confirmation_status = 'pending' RETURNING id`, [m.order_id, note]);
      if (upd.length) { await db(`SELECT log_status_change($1, 'whatsapp_followup', NULL, $2, 'whatsapp', $3)`, [m.order_id, event, note]); applied = 'followup_set'; } else applied = 'order_not_pending';
    }
  }
  await db(`UPDATE wa_events SET applied = $2 WHERE id = $1`, [ins[0].id, applied]);
  // Switched off unless WA_UNDELIVERABLE_CALL=on: an undeliverable first message puts the order in the callers' call-back list at once.
  if (event === 'failed' && String(env.WA_UNDELIVERABLE_CALL || '').toLowerCase() === 'on' && !m.is_test && m.order_id && Number(m.step) === 0) {
    await db(`UPDATE orders_master SET callback_at = NOW(), callback_note = 'WhatsApp could not be delivered. Please call.', updated_at = NOW() WHERE id = $1 AND confirmation_status = 'pending' AND callback_at IS NULL`, [m.order_id]);
  }
  // A tap on an order that is no longer pending changes nothing; the sender tells the customer where the order stands (confirmed, shipped or cancelled) instead of promising a call.
  const orderState = applied === 'order_not_pending' && m.order_id ? await stateOf(db, m.order_id) : null;
  return { status: 200, order_id: m.order_id || null, body: { ok: true, duplicate: false, applied, ...(orderState ? { order_state: orderState } : {}), ...(m.order_name ? { order_name: m.order_name } : {}) } };
}

async function stateOf(db, orderId) {
  const o = (await db(`SELECT confirmation_status, order_status FROM orders_master WHERE id = $1`, [orderId]))[0];
  if (!o) return null;
  const st = String(o.order_status || '').toLowerCase();
  if (o.confirmation_status === 'cancelled' || st === 'cancelled') return 'cancelled';
  if (['shipped', 'in_transit', 'out_for_delivery', 'delivered', 'ndr', 'rto', 'returned', 'lost'].includes(st)) return 'shipped';
  if (o.confirmation_status === 'confirmed') return 'confirmed';
  return 'closed';
}

async function health(db, body, now = new Date()) {
  await ensureTables(db);
  const q = String((body || {}).quality || '').toUpperCase();
  await db(`INSERT INTO wa_flags (name, value) VALUES ('quality', $1) ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [q.slice(0, 10)]);
  await db(`INSERT INTO wa_flags (name, value) VALUES ('tier', $1) ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [String((body || {}).tier || '').slice(0, 30)]);
  return { ok: true };
}

// A test message to one of the owner's own numbers (never an order). At most 10 an hour.
async function testMessage(db, slot, key = 'confirm', now = new Date(), env = process.env) {
  const s = settings(env);
  await ensureTables(db);
  const p10 = s.testNumbers[Number(slot)];
  if (!p10) return { ok: false, message: 'That test number is not set up (WA_TEST_NUMBERS or IVR_TEST_NUMBERS)' };
  const notify = require('./waNotify');
  const isV2 = V2_KEYS.includes(key);
  if (!KEYS.includes(key) && !isV2 && !notify.KEYS.includes(key)) return { ok: false, message: 'Unknown message' };
  const recent = await db(`SELECT COUNT(*)::int AS n FROM wa_messages WHERE is_test AND created_at > $1`, [new Date(new Date(now).getTime() - 3600e3)]);
  if (recent[0] && recent[0].n >= 10) return { ok: false, message: 'Too many test messages in the last hour. Please wait.' };
  const id = 'test-' + crypto.randomBytes(5).toString('hex');
  const vars = { customer_name: 'Test', amount: '599', order_name: 'TEST', product: 'Arjuna Cardio Care Tea', delivery_address: 'Test address, New Delhi 110001' };
  if (isV2) vars.dispatch_day = dispatchDay(now, key.split('_').pop(), s.v2.cutoffHour);
  await db(`INSERT INTO wa_messages (send_id, order_name, phone10, step, template_key, is_test, status, variables) VALUES ($1, $2, $3, $4, $5, TRUE, 'queued', $6)`,
    [id, 'TEST', p10, KEYS.includes(key) ? KEYS.indexOf(key) : isV2 ? V2_STEP[key.slice(0, 2)] : notify.STEP[key], key, JSON.stringify(vars)]);
  return { ok: true, message: s.mode === 'off' ? 'Queued, but WA_MODE is off: it will not go out until the mode is test or on' : 'Queued: the WhatsApp service sends it within a minute', send_id: id };
}

// The A/B test of message 2 (regional language vs English). Only orders from states that HAVE a regional template count (the south always gets English, so it is shown on its own). Same population in both groups, because the
// group is picked by a hash of the order id, so the comparison is fair. Main measure: the customer tapped Confirm on message 2; second: the order was confirmed by anybody within 24 h. Watch Cancel too.
function abSummary(rows) {
  const blank = () => ({ sent: 0, delivered: 0, read: 0, tap_confirm: 0, tap_change: 0, tap_cancel: 0, confirmed_24h: 0 });
  const add = (b, r) => { b.sent++; if (r.delivered) b.delivered++; if (r.read) b.read++; if (r.tap_confirm) b.tap_confirm++; if (r.tap_change) b.tap_change++; if (r.tap_cancel) b.tap_cancel++;
    if (r.confirmation_status === 'confirmed' && r.confirmed_at && r.sent_at && new Date(r.confirmed_at) >= new Date(r.sent_at) && new Date(r.confirmed_at) - new Date(r.sent_at) <= 24 * 3600e3) b.confirmed_24h++; };
  const pct = (a, n) => n ? Math.round(1000 * a / n) / 10 : 0;
  const fin = (b) => ({ ...b, confirm_tap_pct: pct(b.tap_confirm, b.sent), cancel_tap_pct: pct(b.tap_cancel, b.sent), confirmed_24h_pct: pct(b.confirmed_24h, b.sent) });
  const z = (x1, n1, x2, n2) => { if (!n1 || !n2) return 0; const p = (x1 + x2) / (n1 + n2), se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2)); return se ? (x1 / n1 - x2 / n2) / se : 0; };
  const regional = blank(), english = blank(), south = blank(), byLang = {};
  for (const r of rows) {
    const lang = langForState(r.shipping_province);
    if (lang === 'en') { add(south, r); continue; }
    const g = r.template_key === 'm2_en' ? 'english' : 'regional';
    add(g === 'regional' ? regional : english, r);
    byLang[lang] = byLang[lang] || { regional: blank(), english: blank() };
    add(byLang[lang][g], r);
  }
  const verdict = (a, b, key) => {
    if (a.sent < 100 || b.sent < 100) return 'too early (needs about 100 orders in each group)';
    const zz = z(a[key], a.sent, b[key], b.sent);
    return zz >= 1.96 ? 'regional is better (95% sure)' : zz <= -1.96 ? 'English is better (95% sure)' : 'no clear difference yet';
  };
  const out = { regional: fin(regional), english: fin(english), south_english_only: fin(south),
    verdict_confirm_tap: verdict(regional, english, 'tap_confirm'), verdict_confirmed_24h: verdict(regional, english, 'confirmed_24h'),
    confirm_tap_difference_points: Math.round(10 * (pct(regional.tap_confirm, regional.sent) - pct(english.tap_confirm, english.sent))) / 10, by_language: {} };
  for (const [l, g] of Object.entries(byLang)) out.by_language[l] = { regional: fin(g.regional), english: fin(g.english) };
  return out;
}
async function abReport(db, now = new Date(), days = 14) {
  await ensureTables(db);
  const since = new Date(new Date(now).getTime() - Math.max(1, Math.min(60, Number(days) || 14)) * 86400e3);
  const ev = (e) => `EXISTS (SELECT 1 FROM wa_events e WHERE e.send_id = m.send_id AND e.event = '${e}')`;
  const rows = await db(`SELECT m.template_key, m.sent_at, o.shipping_province, o.confirmation_status, o.confirmed_at,
      (m.delivered_at IS NOT NULL OR m.read_at IS NOT NULL) AS delivered, (m.read_at IS NOT NULL) AS read,
      ${ev('clicked_confirm')} AS tap_confirm, ${ev('clicked_change_address')} AS tap_change, ${ev('clicked_cancel')} AS tap_cancel
    FROM wa_messages m JOIN orders_master o ON o.id = m.order_id
    WHERE NOT m.is_test AND m.step = 1 AND m.status = 'sent' AND m.template_key IN ('m2_en', 'm2_hi', 'm2_mr', 'm2_bn') AND m.sent_at > $1`, [since]);
  return { days: Math.round((new Date(now) - since) / 86400e3), messages: rows.length, ...abSummary(rows) };
}

function safeEqual(a, b) { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y); }

// For the admin screens
async function status(db, now = new Date(), env = process.env) {
  const s = settings(env);
  await ensureTables(db);
  const day = new Date(new Date(now).getTime() - 24 * 3600e3);
  const msgs = await db(`SELECT template_key, status, COUNT(*)::int AS n FROM wa_messages WHERE NOT is_test AND created_at > $1 GROUP BY 1, 2`, [day]);
  const ev = await db(`SELECT event, COUNT(*)::int AS n FROM wa_events WHERE received_at > $1 GROUP BY 1`, [day]);
  const flags = await db(`SELECT name, value FROM wa_flags`);
  const recent = await db(`SELECT m.send_id, m.order_name, m.template_key, m.status, m.sent_at, m.error_code, m.is_test, m.created_at FROM wa_messages m ORDER BY m.created_at DESC LIMIT 25`);
  const dh = await learnedDayHour(db, now);
  return { mode: s.mode, key_set: !!s.key, go_live: s.goLive, test_numbers: s.testNumbers.length, hold_minutes: s.holdMinutes, busy_hold_minutes: s.busyHoldMinutes, enabled_keys: s.enabledKeys.concat(s.v2.on ? V2_KEYS : []), plan_v2: { on: s.v2.on, regional_pct: s.v2.regionalPct },
    shipping_messages: (() => { const n = require('./waNotify').settings(env); return { keys: n.notifyKeys, go_live: n.notifyGoLive }; })(),
    next_morning: { messages: s.followups, hour: s.dayHourFixed !== null ? s.dayHourFixed : dh.hour, learned: s.dayHourFixed === null && dh.learned, hours: dh.table }, last_24h: { messages: msgs, events: ev }, flags: Object.fromEntries(flags.map(f => [f.name, f.value])), recent };
}

module.exports = { V2_KEYS, langForState, abGroup, v2Key, dispatchDay, abSummary, abReport, decideV2, settings, decide, nextMorning, learnedDayHour, holdMinutes, queue, check, result, health, testMessage, status, safeEqual, waNumber, last10, inQuiet, quietEnds, sendIdOf, ensureTables, candidates, _reset, KEYS, EVENTS, UNREACHABLE };


