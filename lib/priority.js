// Queue tiers of an unconfirmed order, and the order of work inside them. Pure rules, no database.
const MIN = 60000, HOUR = 36e5, CUTOFF_HOUR = 14, CALLBACK_SLA_MIN = 15, AGED_HOURS = 48;
const TIERS = {
  P1: { rank: 0, label: 'P1 Callback' }, P2: { rank: 1, label: 'P2 Pre-Cutoff' }, NEW: { rank: 2, label: 'New: 1st call' },
  P3: { rank: 3, label: 'P3 Active Retry' }, DONE: { rank: 4, label: 'Attempts done' }, AGED: { rank: 5, label: 'Aged Unconfirmed' }, LATER: { rank: 6, label: 'Callback later' },
};
const istHour = (t) => new Date(t + 19800000).getUTCHours();

// o: { created_at, attempts, callback_at }
function tierOf(o, now, maxCalls = 4) {
  const t = new Date(now).getTime(), placed = new Date(o.created_at).getTime(), attempts = Number(o.attempts || 0);
  const cb = o.callback_at ? new Date(o.callback_at).getTime() : null;
  const out = (tier, extra = {}) => ({ tier, ...TIERS[tier], attempts, placed, ...extra });
  if (cb !== null) return cb <= t ? out('P1', { waiting_min: Math.round((t - cb) / MIN), red: t - cb > CALLBACK_SLA_MIN * MIN }) : out('LATER');
  if (t - placed > AGED_HOURS * HOUR) return out('AGED');
  if (attempts >= maxCalls) return out('DONE');
  if (istHour(t) < CUTOFF_HOUR) return out('P2');
  return attempts === 0 ? out('NEW') : out('P3');
}

// a, b: results of tierOf. Longest-waiting callback first; then fewer attempts, then the newest order.
function compareTiers(a, b) {
  return a.rank - b.rank || (a.tier === 'P1' ? b.waiting_min - a.waiting_min : 0) || a.attempts - b.attempts || b.placed - a.placed;
}

module.exports = { tierOf, compareTiers, TIERS, CALLBACK_SLA_MIN, CUTOFF_HOUR, AGED_HOURS };