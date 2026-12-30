// Audit a few recorded calls by hand (the safe first run). Works while AUDIO_QA_ENABLED stays false. Sends nothing anywhere.
//   node scripts/qa_run.js --limit 20 --dry-run    transcribes and scores, writes nothing, prints one line per call
//   node scripts/qa_run.js --limit 20              the same, and saves the results for review on the Quality screen
require('dotenv').config({ quiet: true });
const fs = require('fs');
const { Pool } = require('pg');
const os = require('../lib/agentOs');
const stt = require('../lib/audioTranscriber');

const arg = (name, d) => { const i = process.argv.indexOf('--' + name); return i < 0 ? d : process.argv[i + 1]; };

(async () => {
  const s = stt.settings();
  for (const [what, file] of [['whisper program', s.bin], ['whisper model', s.model]]) {
    if (s.engine === 'whisper_local' && !fs.existsSync(file)) throw new Error(`The ${what} is not at ${file}. Run deploy/scripts/setup_whisper.sh first.`);
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: require('../lib/pgSsl').sslFor() });
  const db = async (sql, p) => (await pool.query(sql, p)).rows;
  try {
    const client = require('../lib/nineance').createClient({});
    const r = await os.runBatch(db, client, { limit: Math.max(1, Math.min(50, Number(arg('limit', 20)) || 20)), manual: true, dryRun: process.argv.includes('--dry-run'), log: console.log });
    console.log(JSON.stringify(r));
  } finally { await pool.end(); }
})().catch(e => { console.error(e.message); process.exit(1); });
