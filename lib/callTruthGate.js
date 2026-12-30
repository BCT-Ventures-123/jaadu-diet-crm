// What counts as a real call. Pure functions.
// Audit 2026-12-30: 9ance sets answered_at on calls the customer never picked up, and records the ringing, so neither "answered" nor the file size proves a conversation. Talk time does.
const num = (v, d) => (v !== undefined && v !== '' && !isNaN(Number(v)) ? Number(v) : d);
const limits = (env = process.env) => ({ minTalkSecs: num(env.AUDIO_MIN_TALK_SECS, 10), minBytes: num(env.AUDIO_MIN_BYTES, 16384) });

const trueConnected = (call) => Number(call && call.talk_secs) > 0;

// Header check of a WAV file held in memory. valid = a real WAV bigger than the minimum size.
function inspectWav(buf, env) {
  const { minBytes } = limits(env);
  const bytes = buf ? buf.length : 0;
  if (!buf || bytes < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return { valid: false, bytes };
  return { valid: bytes > minBytes, bytes, format: buf.readUInt16LE(20), channels: buf.readUInt16LE(22), rate: buf.readUInt32LE(24), bits: buf.readUInt16LE(34) };
}

// 'queued' = may be transcribed; a skip status otherwise. Zero-talk calls never pass, whatever the file size.
function qaEligibility(call, env) {
  const { minTalkSecs } = limits(env);
  if (!trueConnected(call) || Number(call.talk_secs) < minTalkSecs) return 'skipped_short';
  if (!call.has_recording || call.audio_valid === false) return 'skipped_no_audio';
  return 'queued';
}

module.exports = { limits, trueConnected, inspectWav, qaEligibility };
