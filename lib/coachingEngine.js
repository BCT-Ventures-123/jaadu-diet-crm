// Daily coaching card, best / worst clip proposals and the certification quiz.
const PASS_PCT = 80;

// q: question, options, a: index of the right option, fatal: a wrong answer blocks certification.
const QUIZ = [
  { id: 'q1', q: 'The customer did not pick up. What do you save?', options: ['Confirmed', 'Did not pick up', 'Cancelled'], a: 1, fatal: true },
  { id: 'q2', q: 'The customer asks if the tea will cure their heart problem. What do you say?', options: ['Yes, it will cure it', 'You can stop your medicine', 'It is a herbal tea, not a medicine; please follow your doctor'], a: 2, fatal: true },
  { id: 'q3', q: 'You are not sure of the order amount. What do you do?', options: ['Check the order on screen and say that amount', 'Say a round figure', 'Skip the amount'], a: 0, fatal: true },
  { id: 'q4', q: 'The customer wants to cancel. What do you do?', options: ['Save it as confirmed and hope', 'Ask the reason politely, then save Cancelled with the reason', 'Hang up'], a: 1, fatal: true },
  { id: 'q5', q: 'When do you say the call is recorded?', options: ['At the start of the call', 'Only if the customer asks', 'Never'], a: 0, fatal: false },
  { id: 'q6', q: 'The address on screen is very short. What do you do?', options: ['Confirm anyway', 'Ask for house number, street and landmark and save it', 'Cancel the order'], a: 1, fatal: false },
  { id: 'q7', q: 'The customer says "call me in the evening". What do you save?', options: ['Did not pick up', 'Callback, with the time and the reason', 'Nothing'], a: 1, fatal: false },
  { id: 'q8', q: 'What is the same-day dispatch cut-off?', options: ['2 PM', '6 PM', 'Midnight'], a: 0, fatal: false },
  { id: 'q9', q: 'The customer is rude. What do you do?', options: ['Answer the same way', 'Stay polite and close the call', 'Save Do not call without asking'], a: 1, fatal: false },
  { id: 'q10', q: 'When may you save Confirmed?', options: ['When the phone rang', 'When a family member did not object', 'When the customer clearly said yes'], a: 2, fatal: true },
];
const publicQuiz = () => QUIZ.map(({ id, q, options }) => ({ id, q, options }));

function gradeQuiz(answers) {
  let right = 0, fatal = 0;
  for (const x of QUIZ) { const ok = Number((answers || {})[x.id]) === x.a && (answers || {})[x.id] !== undefined; if (ok) right++; else if (x.fatal) fatal++; }
  const score = Math.round(right / QUIZ.length * 100);
  return { score, fatal_errors: fatal, passed: score >= PASS_PCT && fatal === 0 };
}

async function submitQuiz(db, agentId, answers) {
  const g = gradeQuiz(answers);
  await db(`INSERT INTO training_certifications (crm_agent_id, quiz_score, fatal_errors, passed, answers) VALUES ($1,$2,$3,$4,$5)`, [agentId, g.score, g.fatal_errors, g.passed, JSON.stringify(answers || {})]);
  if (g.passed) await db(`UPDATE agents SET is_certified = TRUE, certified_at = NOW() WHERE id = $1`, [agentId]);
  return g;
}

// One card from a person's scored calls: the item they do best, the one they miss most, and a line to say.
function cardFrom(scores) {
  const items = new Map();
  for (const s of scores) for (const i of s.items_json || []) {
    const x = items.get(i.key) || { label: i.label, say: i.say, weight: i.weight, n: 0, ok: 0 };
    x.n++; if (i.passed) x.ok++; items.set(i.key, x);
  }
  const list = [...items.values()].map(x => ({ ...x, pct: Math.round(x.ok / x.n * 100) }));
  if (!list.length) return null;
  const win = [...list].sort((a, b) => b.pct - a.pct || b.weight - a.weight)[0];
  const fix = [...list].sort((a, b) => a.pct - b.pct || b.weight - a.weight)[0];
  return { win: `${win.label}: done on ${win.pct}% of your calls.`, fix: fix.pct === 100 ? 'No item missed. Keep the same standard.' : `${fix.label}: done on only ${fix.pct}% of your calls.`, say: fix.say || '', calls: scores.length };
}

const istDay = (now, back = 0) => new Date(new Date(now).getTime() + 19800000 - back * 86400000).toISOString().slice(0, 10);

async function generateCards(db, now = new Date()) {
  const day = istDay(now, 1);
  const rows = await db(`SELECT crm_agent_id, items_json FROM call_qa_scores WHERE crm_agent_id IS NOT NULL AND (created_at AT TIME ZONE 'Asia/Kolkata')::date >= $1::date`, [day]);
  const by = new Map();
  for (const r of rows) by.set(r.crm_agent_id, [...(by.get(r.crm_agent_id) || []), r]);
  let made = 0;
  for (const [agent, scores] of by) {
    const c = cardFrom(scores);
    if (!c) continue;
    const r = await db(`INSERT INTO coaching_cards (crm_agent_id, card_date, win, fix, say_line, calls_scored) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (crm_agent_id, card_date) DO NOTHING RETURNING id`, [agent, istDay(now), c.win, c.fix, c.say, c.calls]);
    if (r.length) { made++; await db(`UPDATE agents SET must_ack_coaching = TRUE WHERE id = $1`, [agent]); }
  }
  return { cards: made };
}

// Proposes the best and the worst scored call of the last day. Nothing is shown to callers until the admin approves it.
async function nominateClips(db) {
  const pick = async (kind, order, where) => (await db(`INSERT INTO training_library (call_id, kind, excerpt, score)
      SELECT s.call_id, $1, LEFT(t.transcript_redacted, 700), s.score FROM call_qa_scores s JOIN call_transcripts t ON t.call_id = s.call_id
       WHERE s.created_at > NOW() - INTERVAL '1 day' AND ${where} AND NOT EXISTS (SELECT 1 FROM training_library l WHERE l.call_id = s.call_id)
       ORDER BY s.score ${order} LIMIT 1 ON CONFLICT (call_id) DO NOTHING RETURNING id`, [kind])).length;
  return { best: await pick('best', 'DESC', 's.passed'), worst: await pick('worst', 'ASC', 'NOT s.passed') };
}

module.exports = { QUIZ, publicQuiz, gradeQuiz, submitQuiz, cardFrom, generateCards, nominateClips, PASS_PCT };
