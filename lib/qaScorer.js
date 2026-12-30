// Scores a redacted COD confirmation transcript against the product rubric. Plain rules: the same call always gets the same score.
// A flag is a suspicion for a person to check, never a verdict. The recording is one mixed channel, so agent and customer words cannot be told apart.
const { tokens } = require('./hindiNumbers');

const FATAL = ['fake_confirm', 'medical_claim', 'wrong_price', 'rudeness'];
const low = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ');
// Whole-word start match, so "ok" does not hit inside another word. Works for Devanagari too.
function findPhrase(text, phrase) {
  const p = low(phrase).trim();
  if (!p) return -1;
  const short = p.length <= 3;
  const re = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${short ? '(?![\\p{L}\\p{M}\\p{N}])' : ''}`, 'u');
  const m = re.exec(text);
  return m ? m.index : -1;
}
const hasAny = (text, list) => (list || []).find(p => findPhrase(text, p) >= 0) || null;
const around = (text, at, len) => text.slice(Math.max(0, at - 40), at + len + 40).trim();

// Amounts said next to a money word.
function saidPrices(transcript, cues) {
  const t = tokens(transcript), cue = new Set((cues || []).map(c => c.toLowerCase())), out = [];
  t.forEach((w, i) => {
    const m = /^(?:₹|rs\.?)?(\d{2,5})(?:rs|₹)?$/.exec(w);
    if (!m) return;
    const n = Number(m[1]);
    const near = w !== m[1] || t.slice(Math.max(0, i - 3), i + 4).some(x => cue.has(x));
    if (near && n >= 100 && n <= 20000) out.push(n);
  });
  return out;
}

// input: { transcript, talk_secs, disposition, order: { total_price, address_is_short }, metrics }
// profile: product_profiles row. rules: active qa_lexicon_rules.
function score(input, profile, rules = [], env = process.env) {
  const text = low(input.transcript);
  const words = text ? text.split(' ').length : 0;
  const lex = profile.lexicon || {};
  const extra = (type) => rules.filter(r => r.action === 'add' && r.flag_type === type).map(r => r.phrase);
  const suppressed = (type, evidence) => rules.some(r => r.action === 'suppress' && r.flag_type === type && evidence && low(evidence).includes(low(r.phrase)));
  const items = (profile.rubric || []).map(i => ({ key: i.key, label: i.label, weight: i.weight, passed: !!hasAny(text, i.any), say: i.say }));
  const total = items.reduce((s, i) => s + (i.passed ? i.weight : 0), 0);
  const flags = [];
  const flag = (type, phrase, evidence) => { if (!suppressed(type, evidence)) flags.push({ type, severity: FATAL.includes(type) ? 'fatal' : 'warning', phrase: phrase || null, evidence: evidence || null }); };

  if (input.disposition === 'confirmed') {
    const reasons = [];
    if (Number(input.talk_secs) < 10) reasons.push(`talk time ${Number(input.talk_secs) || 0}s`);
    if (words < 15) reasons.push(`only ${words} words`);
    if (!hasAny(text, lex.affirmative)) reasons.push('no yes heard');
    if (reasons.length) flag('fake_confirm', null, 'Saved as confirmed: ' + reasons.join(', '));
  }
  for (const type of ['medical_claim', 'rudeness']) {
    for (const p of [...(lex[type] || []), ...extra(type)]) {
      const at = findPhrase(text, p);
      if (at < 0) continue;
      const ev = around(text, at, p.length);
      if (!suppressed(type, ev)) { flag(type, p, ev); break; }
    }
  }
  const price = Number(input.order && input.order.total_price);
  if (price > 0) {
    const said = saidPrices(text, lex.price_cue), tol = Number(profile.price_tolerance ?? 5);
    const prepaid = Number(env.PREPAID_AMOUNT) || 599;     // the prepaid offer is a second correct amount
    if (said.length && !said.some(n => Math.abs(n - price) <= tol)) {
      const wrong = said.filter(n => Math.abs(n - prepaid) > tol);
      if (wrong.length) flag('wrong_price', String(wrong[0]), `Said ${wrong.join(', ')}; order total is ${price}`);
    }
  }
  const item = (k) => items.find(i => i.key === k);
  if (input.order && input.order.address_is_short && input.disposition === 'confirmed' && !(item('address') && item('address').passed)) flag('short_addr_missed', null, 'Short address on the order and no address question heard');
  if (item('recording_notice') && !item('recording_notice').passed) flag('recording_notice_missed', null, 'No recording notice heard');

  const passed = total >= Number(profile.pass_score || 80) && !flags.some(f => f.severity === 'fatal');
  return { score: total, passed, words, items, flags };
}

// ---------------------------------------------------------------- optional local language model (off by default)
// Only for a handful of doubtful or high-value calls. It talks to a llama.cpp server on this machine only and its answer is advisory.
const llmOn = (env = process.env) => String(env.LOCAL_LLM_JUDGE_ENABLED || '').toLowerCase() === 'true';
const llmEligible = (result, order) => (result.score >= 65 && result.score < 85) || Number(order && order.total_price) >= 1000;
async function llmReview(transcript, result, { env = process.env, http = fetch } = {}) {
  const url = env.LOCAL_LLM_URL || 'http://127.0.0.1:8089/completion';
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)) throw new Error('LOCAL_LLM_URL must be on this machine');
  const prompt = `You review a Hindi/Hinglish COD order confirmation call. Reply with one short JSON object {"clear_consent":true|false,"concern":"..."}.\nRule score: ${result.score}\nTranscript:\n${transcript.slice(0, 4000)}\nJSON:`;
  const r = await http(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, n_predict: 120, temperature: 0 }), signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error('Local model returned ' + r.status);
  return { model: env.LOCAL_LLM_MODEL || 'Qwen2.5-3B-Instruct', text: String((await r.json()).content || '').slice(0, 500), advisory: true };
}

module.exports = { score, saidPrices, findPhrase, llmOn, llmEligible, llmReview, FATAL };
