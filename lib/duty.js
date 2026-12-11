// Duty from the CRM login (owner 2026-12-11). Pure rules; the database part is at the bottom.
//
// A team is ON DUTY while at least one of its people has the CRM open: a heartbeat from any page in the last DUTY_IDLE_MINUTES (15),
// and no "Log out" pressed after that heartbeat. Planned hours are 9 AM to 7 PM, but the clock does not decide: logging in at 7:55
// starts the day, working late stretches it, Log out (or 15 quiet minutes) ends it.
//
// Who gets a NEW order:
//   1. The team that normally works today, if it is on duty: the call centre Sunday to Friday, Aman on Saturday
//      (a team marked off for the day in the CRM, see lib/teamLeave.js, hands its day to the other team).
//   2. Otherwise the other team, if it is on duty.
//   3. Nobody on duty (night, early morning): the team that works the next morning. The order waits in that team's
//      "Call now" list as part of the first list at its next login (a new order, not backlog).
// DUTY_ROUTING=off switches this off (the older routing runs unchanged).
const IST = 19800000;
const plain = (v) => String(v == null ? '' : v).trim().replace(/^["']+|["']+$/g, '').trim().toLowerCase();
const num = (v, d) => { const n = Number(plain(v)); return plain(v) !== '' && Number.isFinite(n) ? n : d; };

function settings(env = process.env) {
  return { on: plain(env.DUTY_ROUTING || 'on') !== 'off', idleMinutes: Math.max(1, num(env.DUTY_IDLE_MINUTES, 15)) };
}

const TEAM_OF_ASSIGN = { cc: 'CC', aman: 'InHouse' };
const other = (t) => (t === 'cc' ? 'aman' : 'cc');
const dayKey = (t) => new Date(new Date(t).getTime() + IST).toISOString().slice(0, 10);
const istHour = (t) => { const d = new Date(new Date(t).getTime() + IST); return d.getUTCHours() + d.getUTCMinutes() / 60; };
const weekday = (key) => new Date(key + 'T00:00:00Z').getUTCDay();
const nextKey = (key) => new Date(new Date(key + 'T00:00:00Z').getTime() + 86400e3).toISOString().slice(0, 10);

// agents: [{ team: 'cc' | 'aman', last_seen_at, logged_out_at }] -> { cc: bool, aman: bool, since: { cc, aman } }
function onDuty(agents, now, s = settings()) {
  const t = new Date(now).getTime(), out = { cc: false, aman: false };
  for (const a of agents || []) {
    if (a.team !== 'cc' && a.team !== 'aman') continue;
    const seen = a.last_seen_at ? new Date(a.last_seen_at).getTime() : NaN;
    if (!Number.isFinite(seen) || t - seen > s.idleMinutes * 60000 || seen > t + 60000) continue;
    const out2 = a.logged_out_at ? new Date(a.logged_out_at).getTime() : NaN;
    if (Number.isFinite(out2) && out2 >= seen) continue;                          // pressed Log out after the last heartbeat
    out[a.team] = true;
  }
  return out;
}

// The team that normally works on this India date. off: the team marked off that day ('cc' | 'aman' | 'none').
function normalTeam(key, off) {
  const t = weekday(key) === 6 ? 'aman' : 'cc';
  return off === t ? other(t) : t;
}

// duty: from onDuty. offToday / offTomorrow: from lib/teamLeave.js ('cc' | 'aman' | 'none').
// -> { team, assigned_to: 'CC' | 'InHouse', reason, waiting: true when nobody is on duty }
function route(now, duty, offToday = 'none', offTomorrow = 'none') {
  const today = dayKey(now), first = normalTeam(today, offToday);
  if (duty && duty[first]) return { team: first, assigned_to: TEAM_OF_ASSIGN[first], reason: 'On duty now: ' + (first === 'cc' ? 'the call centre' : 'Aman') };
  if (duty && duty[other(first)]) return { team: other(first), assigned_to: TEAM_OF_ASSIGN[other(first)], reason: 'On duty now: ' + (first === 'cc' ? 'Aman (the call centre is not logged in)' : 'the call centre (Aman is not logged in)') };
  // Nobody logged in: the order belongs to the team that starts the next working morning (after noon that is tomorrow).
  const key = istHour(now) >= 12 ? nextKey(today) : today, off = key === today ? offToday : offTomorrow;
  const t = normalTeam(key, off);
  return { team: t, assigned_to: TEAM_OF_ASSIGN[t], waiting: true, reason: 'Nobody logged in: first list for ' + (t === 'cc' ? 'the call centre' : 'Aman') + ' at the next login' };
}

// ---- database part
let ready = false;
async function ensureTables(db) {
  if (ready) return;
  await db(`CREATE TABLE IF NOT EXISTS agent_presence (agent_id UUID PRIMARY KEY, last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await db(`ALTER TABLE agent_presence ADD COLUMN IF NOT EXISTS logged_out_at TIMESTAMPTZ`);
  ready = true;
}
const _reset = () => { ready = false; };

async function loadAgents(db) {
  await ensureTables(db);
  return db(`SELECT a.id, CASE WHEN a.role = 'agent' THEN 'cc' WHEN a.role = 'aman' THEN 'aman' END AS team, p.last_seen_at, p.logged_out_at
             FROM agents a JOIN agent_presence p ON p.agent_id = a.id WHERE a.is_active = TRUE AND a.role IN ('agent', 'aman')`);
}
async function dutyNow(db, now = new Date(), env = process.env) {
  return onDuty(await loadAgents(db), now, settings(env));
}
// Log out pressed: this person is off duty at once (the next heartbeat, after a new login, puts them back on).
async function markLoggedOut(db, agentId) {
  await ensureTables(db);
  await db(`INSERT INTO agent_presence (agent_id, last_seen_at, logged_out_at) VALUES ($1, NOW() - INTERVAL '1 second', NOW())
            ON CONFLICT (agent_id) DO UPDATE SET logged_out_at = NOW()`, [agentId]);
}

module.exports = { settings, onDuty, normalTeam, route, dayKey, nextKey, ensureTables, loadAgents, dutyNow, markLoggedOut, _reset, TEAM_OF_ASSIGN };
