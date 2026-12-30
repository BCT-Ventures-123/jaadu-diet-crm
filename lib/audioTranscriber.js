// Speech to text on our own server (whisper.cpp), with PII redaction. No audio leaves the machine and none is kept:
// the WAV lives in the temp folder only while it is processed and is deleted in "finally", even when the engine crashes.
// Audio measurements (silence, volume, spikes) and silence trimming are done here in plain JavaScript on the PCM samples.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { inspectWav } = require('./callTruthGate');

const DOMAIN_PROMPT = 'Jaadu Diet, Arjuna Tea, COD, Cash on Delivery, pincode, landmark, 2 PM dispatch, Rs 707, prepaid, UPI, Razorpay, WhatsApp';

function settings(env = process.env) {
  return {
    engine: String(env.STT_ENGINE || 'whisper_local').trim().toLowerCase(),
    bin: env.WHISPER_BIN || '/opt/whisper.cpp/main',
    model: env.WHISPER_MODEL || '/opt/whisper.cpp/models/ggml-small.bin',
    threads: Math.max(1, Math.min(2, Number(env.WHISPER_THREADS) || 2)),
    language: env.WHISPER_LANGUAGE || 'hi',
    timeoutMs: (Number(env.WHISPER_TIMEOUT_SECS) || 900) * 1000,
  };
}

// ---------------------------------------------------------------- audio
function pcmOf(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Not a WAV file');
  let p = 12, fmt = null;
  while (p + 8 <= buf.length) {
    const id = buf.toString('ascii', p, p + 4), size = buf.readUInt32LE(p + 4);
    if (id === 'fmt ') fmt = { format: buf.readUInt16LE(p + 8), channels: buf.readUInt16LE(p + 10), rate: buf.readUInt32LE(p + 12), bits: buf.readUInt16LE(p + 22) };
    if (id === 'data') {
      if (!fmt || fmt.format !== 1 || fmt.bits !== 16) throw new Error('Only 16-bit PCM WAV is supported');
      const ch = fmt.channels || 1, n = Math.floor(Math.min(size, buf.length - p - 8) / (2 * ch)), out = new Int16Array(n);
      for (let i = 0; i < n; i++) { let s = 0; for (let c = 0; c < ch; c++) s += buf.readInt16LE(p + 8 + (i * ch + c) * 2); out[i] = Math.round(s / ch); }
      return { samples: out, rate: fmt.rate };
    }
    p += 8 + size + (size % 2);
  }
  throw new Error('WAV has no audio data');
}

const FRAME = 0.1;   // seconds
const toDb = (rms) => (rms > 0 ? 20 * Math.log10(rms / 32768) : -90);
function frameDb(samples, rate) {
  const n = Math.max(1, Math.round(rate * FRAME)), out = [];
  for (let i = 0; i < samples.length; i += n) {
    let sum = 0; const end = Math.min(i + n, samples.length);
    for (let j = i; j < end; j++) sum += samples[j] * samples[j];
    out.push(toDb(Math.sqrt(sum / (end - i))));
  }
  return out;
}

function audioMetrics(samples, rate, silenceDb = -40) {
  const f = frameDb(samples, rate);
  let silent = 0, run = 0, longest = 0;
  for (const d of f) { if (d < silenceDb) { silent++; run++; longest = Math.max(longest, run); } else run = 0; }
  const loud = f.filter(d => d >= silenceDb);
  const avg = loud.length ? loud.reduce((a, b) => a + b, 0) / loud.length : -90;
  const spikes = f.filter((d, i) => d > avg + 12 && d > -12 && !(i && f[i - 1] > avg + 12 && f[i - 1] > -12)).length;
  return {
    duration_secs: Math.round(samples.length / rate * 10) / 10,
    silence_pct: f.length ? Math.round(silent / f.length * 1000) / 10 : 0,
    longest_silence_secs: Math.round(longest * FRAME * 10) / 10,
    avg_volume_db: Math.round(avg * 10) / 10,
    peak_spike_count: spikes,
    abrupt_end: f.length > 3 && f.slice(-3).every(d => d >= silenceDb + 10),
  };
}

// Cuts silences longer than a second (keeps 0.3 s on each side) and resamples to the 16 kHz mono that whisper.cpp needs.
function trimAndResample(samples, rate, silenceDb = -40) {
  const f = frameDb(samples, rate), keep = f.map(d => d >= silenceDb), n = Math.round(rate * FRAME);
  for (let i = 0; i < f.length; i++) if (f[i] >= silenceDb) for (let j = Math.max(0, i - 3); j <= Math.min(f.length - 1, i + 3); j++) keep[j] = true;
  let quiet = 0;
  for (let i = 0; i <= f.length; i++) {
    if (i < f.length && !keep[i]) { quiet++; continue; }
    if (quiet > 0 && quiet <= 4) for (let j = i - quiet; j < i; j++) keep[j] = true;   // a short pause is speech rhythm, not silence
    quiet = 0;
  }
  const parts = [];
  for (let i = 0; i < f.length; i++) if (keep[i]) parts.push(samples.subarray(i * n, Math.min((i + 1) * n, samples.length)));
  const total = parts.reduce((a, b) => a + b.length, 0), joined = new Int16Array(total);
  let p = 0; for (const s of parts) { joined.set(s, p); p += s.length; }
  if (rate === 16000) return joined;
  const out = new Int16Array(Math.floor(total * 16000 / rate));
  for (let i = 0; i < out.length; i++) {
    const x = i * rate / 16000, a = Math.floor(x), b = Math.min(a + 1, total - 1);
    out[i] = Math.round(joined[a] + (joined[b] - joined[a]) * (x - a));
  }
  return out;
}

function wavOf(samples, rate) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(samples[i], 44 + i * 2);
  return b;
}

// ---------------------------------------------------------------- redaction
const DIGIT_WORD = '(?:zero|one|two|three|four|five|six|seven|eight|nine|shunya|ek|do|teen|char|chaar|paanch|panch|chhe|chah|saat|aath|nau|शून्य|एक|दो|तीन|चार|पांच|पाँच|छह|छः|सात|आठ|नौ)';
function redact(text, { names = [] } = {}) {
  let t = String(text || '').replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966));
  t = t.replace(/[\w.+-]+@[\w-]+\.[a-z]{2,}/gi, '[EMAIL]');
  t = t.replace(/(?:\+?91[\s-]*)?(?:\d[\s\-.,]*){10,}/g, '[PHONE] ');
  t = t.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:${DIGIT_WORD}[\\s,.-]+){5,}${DIGIT_WORD}(?![\\p{L}\\p{N}])`, 'giu'), '[NUMBER]');
  t = t.replace(/#\s*\d{3,}|\border\s*(?:no\.?|number|id)\s*[:#-]?\s*\d{3,}/gi, '[ORDER]');
  t = t.replace(/(?<!\d)\d{3}\s?\d{3}(?!\d)/g, '[PIN]');
  t = t.replace(/((?:house|flat|plot|h\.?\s?no\.?|makaan|makan|मकान|फ्लैट|प्लॉट)\s*(?:no\.?|number|नंबर)?\s*[:#-]?\s*)[\w/-]*\d[\w/-]*/giu, '$1[HOUSE]');
  for (const n of names) for (const w of String(n || '').split(/\s+/)) if (w.length >= 3) t = t.replace(new RegExp(`(?<![\\p{L}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'giu'), '[NAME]');
  return t.replace(/[ \t]{2,}/g, ' ').trim();
}

// ---------------------------------------------------------------- engines
function whisperLocal(file, s) {
  return new Promise((resolve, reject) => {
    const args = ['-m', s.model, '-f', file, '-l', s.language, '-t', String(s.threads), '--prompt', DOMAIN_PROMPT, '-nt', '-np'];
    const nice = process.platform === 'linux';
    const p = spawn(nice ? 'nice' : s.bin, nice ? ['-n', '19', s.bin, ...args] : args, { windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), s.timeoutMs);
    p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err = (err + d).slice(-400); });
    p.on('error', e => { clearTimeout(timer); reject(new Error('whisper could not start: ' + e.message)); });
    p.on('close', code => { clearTimeout(timer); code === 0 ? resolve(out.trim()) : reject(new Error('whisper exited ' + code + ': ' + err)); });
  });
}
// Cloud engines are deliberately not wired up: customer audio stays on our server until the owner asks for one.
const cloudOff = (name) => async () => { throw new Error(`STT engine ${name} is not built: call audio is not sent to any outside service. Use STT_ENGINE=whisper_local.`); };
const ENGINES = { whisper_local: whisperLocal, sarvam: cloudOff('sarvam'), groq_zdr: cloudOff('groq_zdr') };

const tmpRoot = () => path.join(os.tmpdir(), 'qa_audio');
function memAvailableGb() {
  try { const m = /MemAvailable:\s+(\d+) kB/.exec(fs.readFileSync('/proc/meminfo', 'utf8')); if (m) return Number(m[1]) / 1048576; } catch (e) { /* not Linux */ }
  return os.freemem() / 1073741824;
}

// wav: Buffer. Returns { transcript (redacted), words, metrics, audio }. `run` can replace the engine in tests.
async function transcribe(wav, { env = process.env, names = [], run, dir = tmpRoot() } = {}) {
  const s = settings(env);
  const audio = inspectWav(wav, env);
  if (!audio.valid) throw new Error('Audio is missing or too small');
  const pcm = pcmOf(wav);
  const metrics = audioMetrics(pcm.samples, pcm.rate);
  const engine = run || ENGINES[s.engine];
  if (!engine) throw new Error('Unknown STT_ENGINE ' + s.engine);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, crypto.randomUUID() + '.wav');
  try {
    fs.writeFileSync(file, wavOf(trimAndResample(pcm.samples, pcm.rate), 16000), { mode: 0o600 });
    const transcript = redact(await engine(file, s), { names });
    return { engine: s.engine, transcript, words: transcript ? transcript.split(/\s+/).length : 0, metrics, audio };
  } finally {
    try { fs.unlinkSync(file); } catch (e) { if (e.code !== 'ENOENT') console.error('[QA] temp audio not deleted:', e.message); }
  }
}

module.exports = { settings, pcmOf, audioMetrics, trimAndResample, wavOf, redact, transcribe, memAvailableGb, tmpRoot, DOMAIN_PROMPT, ENGINES };
