// IVR self-check (owner 2026-12-11): every IVR call costs money, so each kind of call must earn its place.
// Calls are grouped into SLOTS:
//   backup       the 6-minute backup call on a new order a person did not call (never switched off: it protects the 3-minute promise)
//   new          first calls on new orders in the evening window (6:30 PM to 9 PM)
//   retry_HH     no-answer retries and old backlog, by India hour HH
// Per slot, over its last IVR_VALUE_LAST_CALLS (50) real calls: calls, money spent (calls x IVR_COST_PER_CALL), key-1 confirmations, cost per confirmation.
// A slot whose cost per confirmation is above IVR_MAX_COST_PER_CONFIRM (Rs 50) switches itself OFF; while off it still gets
// IVR_VALUE_RETEST_CALLS (10) calls a week as a re-test, so it switches itself back on when customers start answering again.
// Nothing is switched off while IVR_COST_PER_CALL is not set (0): the report still shows calls and confirmations.
// Pure rules; the database part is at the bottom.
const plain = (v) => String(v == null ? '' : v).trim().replace(/^["']+|["']+$/g, '').trim();
const num = (v, d) => { const x = plain(v); return x !== '' && Number.isFinite(Number(x)) ? Number(x) : d; };

function settings(env = process.env) {
  return {
    costPerCall: Math.max(0, num(env.IVR_COST_PER_CALL, 0)),
    maxCostPerConfirm: Math.max(1, num(env.IVR_MAX_COST_PER_CONFIRM, 50)),
    lastCalls: Math.max(10, num(env.IVR_VALUE_LAST_CALLS, 50)),
    retestCalls: Math.max(0, num(env.IVR_VALUE_RETEST_CALLS, 10)),
    on: plain(env.IVR_SELF_CHECK || 'on').toLowerCase() !== 'off',
  };
}

const istHourInt = (t) => new Date(new Date(t).getTime() + 19800000).getUTCHours();
function slotOf(kind, at) {
  const k = String(kind || '');
  if (k === 'backup') return 'backup';
  if (k === 'fresh' || k === 'first') return 'new';
  return 'retry_' + String(istHourInt(at)).padStart(2, '0');
}
function slotLabel(slot) {
  if (slot === 'backup') return 'Backup call (nobody called in 6 min)';
  if (slot === 'new') return 'Evening first call on a new order';
  const h = Number(String(slot).slice(6)), f = (x) => { const hh = ((x + 11) % 12) + 1; return hh + (x < 12 ? ' AM' : ' PM'); };
  return 'Retry ' + f(h) + '–' + f((h + 1) % 24);
}

// calls: [{ kind, placed_at, result }] (real calls only, any order). -> { slots: [...], off: Set of slot names }
function summarize(calls, now = new Date(), s = settings()) {
  const by = new Map();
  for (const c of calls || []) {
    const slot = slotOf(c.kind, c.placed_at);
    if (!by.has(slot)) by.set(slot, []);
    by.get(slot).push(c);
  }
  const weekAgo = new Date(now).getTime() - 7 * 86400e3, slots = [], off = new Set();
  for (const [slot, list] of by) {
    list.sort((a, b) => new Date(b.placed_at) - new Date(a.placed_at));
    const last = list.slice(0, s.lastCalls), n = last.length, conf = last.filter(c => c.result === 'confirmed').length;
    const spent = Math.round(n * s.costPerCall * 100) / 100, cpc = conf > 0 ? Math.round(spent / conf * 100) / 100 : null;
    const judged = s.on && s.costPerCall > 0 && slot !== 'backup' && n >= s.lastCalls;      // only a slot with enough calls is judged, and never the backup
    const tooDear = judged && (conf === 0 || cpc > s.maxCostPerConfirm);
    const lastWeek = list.filter(c => new Date(c.placed_at).getTime() >= weekAgo).length;
    if (tooDear) off.add(slot);
    slots.push({ slot, label: slotLabel(slot), calls: n, confirmed: conf, confirm_pct: n ? Math.round(conf * 1000 / n) / 10 : 0, spent, cost_per_confirm: cpc,
      status: slot === 'backup' ? 'always_on' : !judged ? 'learning' : tooDear ? 'off' : 'on', calls_last_7_days: lastWeek, retest_left: tooDear ? Math.max(0, s.retestCalls - lastWeek) : null });
  }
  const order = (x) => (x.slot === 'backup' ? '0' : x.slot === 'new' ? '1' : '2' + x.slot);
  slots.sort((a, b) => order(a).localeCompare(order(b)));
  return { slots, off, settings: { cost_per_call: s.costPerCall, max_cost_per_confirm: s.maxCostPerConfirm, last_calls: s.lastCalls, retest_calls: s.retestCalls, judging: s.on && s.costPerCall > 0 } };
}

// May a call of this kind go out now? A switched-off slot still gets its weekly re-test calls.
function allowed(summary, kind, now = new Date()) {
  const slot = slotOf(kind, now);
  if (slot === 'backup' || !summary || !summary.off.has(slot)) return true;
  const row = summary.slots.find(x => x.slot === slot);
  return !!row && row.retest_left > 0;
}

// ---- database part
async function load(db, now = new Date(), env = process.env) {
  const s = settings(env);
  const rows = await db(`SELECT kind, placed_at, result FROM ivr_calls WHERE NOT is_test AND order_id IS NOT NULL AND status NOT IN ('failed', 'skipped', 'failed_system')
                         AND placed_at > $1::timestamptz - INTERVAL '60 days' ORDER BY placed_at DESC LIMIT 20000`, [new Date(now)]);
  return summarize(rows, now, s);
}

module.exports = { settings, slotOf, slotLabel, summarize, allowed, load };
