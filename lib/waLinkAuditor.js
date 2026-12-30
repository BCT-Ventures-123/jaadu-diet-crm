// Checks payment and message links. Read-only: HEAD requests (GET with no body kept when HEAD is refused). No message is ever sent.
const crypto = require('crypto');
const num = (v, d) => (v !== undefined && v !== '' && !isNaN(Number(v)) ? Number(v) : d);
const PRIVATE = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1|metadata)/i;

function safeUrl(u) {
  try { const x = new URL(String(u)); return x.protocol === 'https:' && !PRIVATE.test(x.hostname) && x.hostname.includes('.') ? x : null; } catch (e) { return null; }
}

async function checkUrl(url, http = fetch) {
  const x = safeUrl(url);
  if (!x) return { status: null, problem: 'invalid_url' };
  try {
    let r = await http(x.href, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(10000) });
    if (r.status === 405 || r.status === 501) r = await http(x.href, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(10000) });
    return { status: r.status, problem: r.status >= 400 ? 'broken' : null };
  } catch (e) { return { status: null, problem: 'unreachable' }; }
}

// A payment link older than the expiry that was never paid.
const isExpired = (link, hours, now = new Date()) => link.status !== 'paid' && now - new Date(link.sent_at) > hours * 3600000;

async function run(db, { env = process.env, http = fetch, now = new Date() } = {}) {
  const runId = crypto.randomUUID(), found = [];
  const add = (kind, source, url, http_status, problem, detail) => found.push({ kind, source, url: url ? String(url).split('?')[0].slice(0, 300) : null, http_status, problem, detail: detail || null });

  // 1. Links written into settings or the product profiles (WhatsApp template links live in the sender service, so list them in WA_TEMPLATE_URLS).
  const urls = new Set(String(env.WA_TEMPLATE_URLS || '').split(/[\s,;]+/).filter(Boolean));
  for (const p of await db(`SELECT links FROM product_profiles WHERE active`)) for (const u of p.links || []) urls.add(u);
  for (const u of urls) {
    const r = await checkUrl(u, http);
    if (r.problem) add('template_url', 'settings', u, r.status, r.problem);
    else if (/\/(products|collections|pages)\//.test(u) && !/[?&]utm_source=[^&]+/.test(u)) add('template_url', 'settings', u, r.status, 'missing_utm', 'No utm_source on a shop link');
  }
  // 2. Prepaid links of the last 14 days.
  const hours = num(env.PREPAID_LINK_EXPIRY_HOURS, 24);
  const links = await db(`SELECT id, short_url, status, sent_at, agent_name, order_id FROM prepaid_links WHERE sent_at > NOW() - INTERVAL '14 days' ORDER BY sent_at DESC LIMIT 200`);
  for (const l of links) {
    if (l.status === 'paid') continue;
    if (isExpired(l, hours, now)) { add('prepaid_link', 'link ' + l.id, l.short_url, null, 'expired', `Unpaid after ${hours} hours`); continue; }
    const r = await checkUrl(l.short_url, http);
    if (r.problem) add('prepaid_link', 'link ' + l.id, l.short_url, r.status, r.problem);
  }
  // 3. Affiliate / promo orders without campaign tags.
  const tags = await db(`SELECT COUNT(*)::int AS n FROM orders_master WHERE created_at > NOW() - INTERVAL '7 days'
      AND (utm_medium ILIKE '%affil%' OR utm_medium ILIKE '%promo%' OR landing_page ~* '[?&](ref|aff|affiliate|coupon)=') AND (utm_source IS NULL OR utm_campaign IS NULL)`);
  if (tags[0] && tags[0].n) add('affiliate', 'orders, last 7 days', null, null, 'missing_utm', `${tags[0].n} affiliate or promo orders without utm_source / utm_campaign`);
  // 4. Incentives: paid links with no incentive, or an incentive with no paid link.
  const bad = await db(`SELECT
      (SELECT COUNT(*)::int FROM prepaid_links l WHERE l.status = 'paid' AND l.paid_at > NOW() - INTERVAL '30 days' AND NOT EXISTS (SELECT 1 FROM agent_incentives i WHERE i.order_id = l.order_id)) AS no_incentive,
      (SELECT COUNT(*)::int FROM agent_incentives i LEFT JOIN prepaid_links l ON l.id = i.link_id WHERE i.credited_at > NOW() - INTERVAL '30 days' AND (l.id IS NULL OR l.status <> 'paid')) AS no_payment`);
  if (bad[0] && bad[0].no_incentive) add('incentive', 'last 30 days', null, null, 'incentive_mismatch', `${bad[0].no_incentive} paid prepaid orders with no incentive recorded`);
  if (bad[0] && bad[0].no_payment) add('incentive', 'last 30 days', null, null, 'incentive_mismatch', `${bad[0].no_payment} incentives with no paid link behind them`);

  for (const f of found) await db(`INSERT INTO wa_link_audits (run_id, kind, source, url, http_status, problem, detail) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [runId, f.kind, f.source, f.url, f.http_status, f.problem, f.detail]);
  return { run_id: runId, checked: urls.size + links.length, problems: found.length, found };
}

module.exports = { run, checkUrl, safeUrl, isExpired };
