// Aman's new role (owner 2026-12-17). He is on the inbound team and on mail / WhatsApp checking, so he no longer shares the calling split.
//   - Every new order goes to the call centre (9 AM to 7 PM, the whole confirmation load). Night orders wait in its first list.
//   - Saturday the call centre is off (lib/teamLeave.js), so on Saturday Aman takes every new order himself, with the 3 / 5 / 10 minute fast flow.
//     Sunday Aman is off and the call centre has everything again.
//   - On the other days Aman gets only AMAN_DAILY_QUOTA (30) leads a day: the ones the call centre is NOT working, that is
//     yesterday's (D-1) still-open orders. He is not given more, even when he finishes early.
//     They leave the call centre's list the moment they are moved, so the two teams never call the same lead.
//   - Whatever he has not finished goes back to the call centre the next morning (a callback he promised stays with him).
//   - The autopilot, the load balance and "pull from the call centre" no longer move leads between the teams.
// AMAN_ROLE=off switches all of this off (the older routing runs unchanged). Pure rules here; the database part is at the bottom.
const IST = 19800000;
const plain = (v) => String(v == null ? '' : v).trim().replace(/^["']+|["']+$/g, '').trim().toLowerCase();
const num = (v, d) => { const n = Number(plain(v)); return plain(v) !== '' && Number.isFinite(n) ? n : d; };
const hhmm = (v, d) => { const m = /^(\d{1,2}):(\d{2})$/.exec(plain(v)); return m ? Number(m[1]) * 60 + Number(m[2]) : d; };

function settings(env = process.env) {
  return {
    on: plain(env.AMAN_ROLE || 'on') !== 'off',
    quota: Math.max(0, num(env.AMAN_DAILY_QUOTA, 30)),
    // How many days back his 30 are drawn from. Owner 2026-12-18: "kal aur parson ke" - yesterday and the day before.
    quotaDays: Math.max(1, num(env.AMAN_QUOTA_DAYS, 2)),
    fromMin: hhmm(env.AMAN_ALLOT_FROM, 8 * 60),        // the day's 30 are handed over from this time (before the call centre opens)
    toMin: hhmm(env.AMAN_ALLOT_TO, 20 * 60),
    // The daily 30 start on this India date (owner 2026-12-17: "from tomorrow"). Before it Aman holds nothing: everything he has goes to the call centre.
    from: /^\d{4}-\d{2}-\d{2}$/.test(plain(env.AMAN_QUOTA_FROM)) ? plain(env.AMAN_QUOTA_FROM) : '2026-12-18',
  };
}

const istDayStart = (now) => { const d = new Date(new Date(now).getTime() + IST); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - IST); };

// How many days back the sweep has to look. Aman's page lists every open lead back to CALLING_STARTED_ON, so a
// shorter window leaves the leads older than it with him for ever: they are never seen, so never handed back
// (owner 2026-12-18: "Aman should get only 30 fresh leads, all the others go to the call centre"). On 2026-12-18
// the default 10 days of autopilotDb.loadLeads covered 10 of 54 callable days, stranding six weeks of backlog.
function sweepDays(now = new Date(), env = process.env) {
  const key = String(env.CALLING_STARTED_ON || require('./config').CALLING_STARTED_ON || '').trim();
  const start = new Date((/^\d{4}-\d{2}-\d{2}$/.test(key) ? key : '2026-10-26') + 'T00:00:00+05:30').getTime();
  const days = Math.ceil((new Date(now).getTime() - start) / 86400e3) + 1;
  return Number.isFinite(days) ? Math.max(10, Math.min(3650, days)) : 3650;
}
const istMinutes = (now) => { const d = new Date(new Date(now).getTime() + IST); return d.getUTCHours() * 60 + d.getUTCMinutes(); };

// A new order. off: 'cc' | 'aman' | 'none' from lib/teamLeave.js (Saturday: the call centre is off, Sunday: Aman is off).
function routeNew(off) {
  if (off === 'cc') return { assigned_to: 'InHouse', reason: 'Call centre is off today: Aman takes every order' };
  return { assigned_to: 'CC', reason: off === 'aman' ? 'Aman is off today: the call centre takes every order' : 'The call centre takes every new order' };
}

// Does Aman get his D-1 quota today? Only on a normal day: not Saturday (he has every order) and not on his own day off.
const allotToday = (off) => off === 'none';
// Does Aman's leftover go back to the call centre today? Not on Saturday, when the call centre is off and he works alone.
const sweepToday = (off) => off !== 'cc';

// leads: from autopilotDb.loadLeads { id, team: 'CC' | 'InHouse', placed_at, callback_at, attempts, dnp_attempts, dnp_days, spoke, today_attempts }
// The call centre's open leads placed in the `days` days before today (India dates) that nobody has spoken to and no
// callback is waiting on; never called first, then the fewest tries, then the oldest. Today's orders are never taken:
// those are the call centre's live flow. days = 2 (owner 2026-12-18): yesterday and the day before.
function pickD1({ leads, now = new Date(), need = 0, isReview = () => false, days = 2 }) {
  const end = istDayStart(now).getTime(), start = end - Math.max(1, days) * 86400e3;
  const pool = leads.filter(l => l.team === 'CC' && !l.spoke && !l.callback_at && !(l.today_attempts > 0) && !isReview(l)
    && new Date(l.placed_at).getTime() >= start && new Date(l.placed_at).getTime() < end);
  pool.sort((a, b) => ((a.attempts === 0 ? 0 : 1) - (b.attempts === 0 ? 0 : 1)) || ((a.dnp_attempts || 0) - (b.dnp_attempts || 0)) || (new Date(a.placed_at) - new Date(b.placed_at)));
  return pool.slice(0, Math.max(0, need)).map(l => ({ id: l.id, from: 'CC', to: 'InHouse', reason: 'aman_d1' }));
}

// Aman's open leads placed before today, except the ones handed to him this morning and a callback that is still to come, go back to the call centre.
// everything: true before the daily 30 start: all of his leads go back, today's too, and a callback with them.
function leftoverMoves({ leads, now = new Date(), keep = new Set(), everything = false }) {
  const start = istDayStart(now).getTime(), t = new Date(now).getTime();
  if (everything) return leads.filter(l => l.team === 'InHouse').map(l => ({ id: l.id, from: 'InHouse', to: 'CC', reason: 'aman_leftover' }));
  return leads.filter(l => l.team === 'InHouse' && !keep.has(l.id) && new Date(l.placed_at).getTime() < start && !(l.callback_at && new Date(l.callback_at).getTime() > t))
    .map(l => ({ id: l.id, from: 'InHouse', to: 'CC', reason: 'aman_leftover' }));
}

// ---- database part
// One cycle (the cron runs it every 5 minutes). Idempotent: how many he was given today is counted from the move history, so a repeat run never gives him more than the quota.
async function tick(db, now = new Date(), env = process.env) {
  const s = settings(env);
  if (!s.on) return { on: false };
  const m = istMinutes(now);
  if (m < s.fromMin || m >= s.toMin) return { on: true, idle: 'outside the allot hours' };
  const off = (await require('./teamLeave').today(db, now, env)).off;
  const apDb = require('./autopilotDb'), lp = require('./loadPlan');
  const dayStart = istDayStart(now);
  const given = await db(`SELECT order_id FROM order_status_events WHERE event_type = 'autopilot_move' AND new_value = 'InHouse' AND notes = 'aman_d1' AND created_at >= $1`, [dayStart]);
  const keep = new Set(given.map(r => r.order_id));
  const started = require('./teamLeave').istDateKey(now) >= s.from;
  const wantAllot = started && allotToday(off);
  const sweep = sweepToday(off);
  if (!wantAllot && !sweep) return { on: true, off, given: keep.size, planned: 0 };
  // loadLeads returns the oldest first, so a window wide enough to overflow the default 3000 cap would cut off
  // exactly the D-1 leads the quota is picked from. The limit rises with the window.
  const leads = await apDb.loadLeads(db, { days: sweepDays(now, env), limit: 10000 });
  const ls = lp.settings(env);
  // What goes back first, because what stays decides how many he still has room for.
  const back = sweep ? leftoverMoves({ leads, now, keep, everything: !started }) : [];
  const moving = new Set(back.map(m => m.id));
  // The quota is everything he holds, not 30 on top of it: a callback he promised yesterday stays with him
  // and takes one of today's 30 (owner 2026-12-18: "only 30, not more than that"). Counted after the sweep,
  // so the leads about to go back do not eat the quota.
  const staying = leads.filter(l => l.team === 'InHouse' && !keep.has(l.id) && !moving.has(l.id)).length;
  const need = wantAllot ? Math.max(0, s.quota - keep.size - staying) : 0;
  const d1 = need > 0 ? pickD1({ leads, now, need, isReview: (l) => lp.isReview(l, ls), days: s.quotaDays }) : [];
  const moves = d1.concat(back);
  const r = moves.length ? await apDb.applyMoves(db, moves) : { moved: 0, byReason: {} };
  // What today's quota has been spent on: what he kept through the sweep, plus every lead handed to him today
  // (whether or not he has already closed it). This is the number that must never pass the quota.
  return { on: true, off, given: keep.size, holding: staying + keep.size + d1.length, planned: moves.length, moved: r.moved, byReason: r.byReason };
}

module.exports = { settings, routeNew, allotToday, sweepToday, pickD1, leftoverMoves, istDayStart, istMinutes, sweepDays, tick };
