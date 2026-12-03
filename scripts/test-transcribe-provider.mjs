/**
 * Provider test for the OpenSTARS cloud transcribe endpoint.
 *
 * Sends clips whose exact spoken text is known (the pre-rendered tutorial
 * MP3s — see scripts/generate-tutorial-audio.mjs for the script) to the
 * live /api/transcribe endpoint and scores the result on ONE thing first:
 * did the callsign survive? That is the failure William reported on
 * Dec 3 2026 ("it messes up callsigns all the time"), so callsign accuracy
 * is the metric that decides which provider stays.
 *
 * Usage:
 *   node scripts/test-transcribe-provider.mjs
 *   node scripts/test-transcribe-provider.mjs --url https://openstars-emulator.vercel.app/api/transcribe --timeout 45
 *
 * Note (Dec 3 2026): Node's fetch does not use HTTP(S)_PROXY env vars by
 * default. Behind a proxy, run with NODE_USE_ENV_PROXY=1 or every POST
 * looks like a 45s "provider timeout" that is really the network path —
 * that artifact, not Groq, caused the first all-timeout run of this test.
 *
 * Requires ffmpeg on PATH (used to convert the MP3s to webm/opus, the
 * format the browser Push-to-Talk actually sends).
 * Exit code 1 if any callsign clip fails, errors, or times out.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
function argValue(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const ENDPOINT = argValue('--url', 'https://openstars-emulator.vercel.app/api/transcribe');
const TIMEOUT_S = Number(argValue('--timeout', '45'));
const FORCE_PROVIDER = argValue('--provider', '');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const AUDIO_DIR = path.join(ROOT, 'public', 'audio', 'tutorial');

// Clips with a known callsign in the known spoken text, plus one negative.
const CLIPS = [
  { file: 'datablock.mp3', callsign: 'AAL421', telephony: 'american', numberForms: ['421', 'four twenty one'] },
  { file: 'heading-demo.mp3', callsign: 'AAL421', telephony: 'american', numberForms: ['421', 'four twenty one'] },
  { file: 'altitude-demo.mp3', callsign: 'AAL421', telephony: 'american', numberForms: ['421', 'four twenty one'] },
  { file: 'welcome.mp3', callsign: null, telephony: null, numberForms: [] },
];
const ACTIVE_CALLSIGNS = ['AAL421', 'UAL123', 'DAL456', 'SWA890'];

function normalize(text) {
  return String(text || '').toLowerCase().replace(/-/g, ' ').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function callsignHit(transcript, clip) {
  const t = normalize(transcript);
  if (!t.includes(clip.telephony)) return false;
  return clip.numberForms.some((f) => t.includes(f));
}

async function fetchWithTimeout(url, options, timeoutS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutS * 1000);
  const t0 = Date.now();
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body, ms: Date.now() - t0 };
  } finally {
    clearTimeout(timer);
  }
}

console.log(`[provider-test] Endpoint: ${ENDPOINT}`);
console.log(`[provider-test] Timeout per request: ${TIMEOUT_S}s`);
if (FORCE_PROVIDER) console.log(`[provider-test] Forcing provider: ${FORCE_PROVIDER} (must be configured on the server)`);

let provider = null;
try {
  const probe = await fetchWithTimeout(ENDPOINT, { method: 'GET' }, TIMEOUT_S);
  provider = probe.body?.provider ?? null;
  console.log(`[provider-test] GET probe: HTTP ${probe.status} available=${probe.body?.available} provider=${provider} (${probe.ms} ms)`);
  if (!probe.body?.available) {
    console.log('[provider-test] FAIL: endpoint reports no provider configured.');
    process.exit(1);
  }
} catch (err) {
  console.log(`[provider-test] FAIL: GET probe errored/timed out: ${err.name === 'AbortError' ? `timeout after ${TIMEOUT_S}s` : err.message}`);
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'openstars-provider-test-'));
let failures = 0; // callsign clips only — the negative clip is info-only

for (const clip of CLIPS) {
  const src = path.join(AUDIO_DIR, clip.file);
  const webm = path.join(tmp, clip.file.replace(/\.mp3$/, '.webm'));
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', src, '-ac', '1', '-ar', '16000', '-c:a', 'libopus', webm]);
  const audioBase64 = fs.readFileSync(webm).toString('base64');
  try {
    const r = await fetchWithTimeout(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioBase64, mimeType: 'audio/webm', callsigns: ACTIVE_CALLSIGNS, ...(FORCE_PROVIDER ? { provider: FORCE_PROVIDER } : {}) }),
    }, TIMEOUT_S);
    const transcript = r.body?.transcript ?? '';
    if (clip.callsign) {
      const hit = r.status === 200 && callsignHit(transcript, clip);
      if (!hit) failures += 1;
      console.log(`\n[${hit ? 'PASS' : 'FAIL'}] ${clip.file} — expected callsign ${clip.callsign}`);
      console.log(`  HTTP ${r.status} · client ${r.ms} ms · server latencyMs=${r.body?.latencyMs ?? '?'} · provider=${r.body?.provider ?? provider}`);
      console.log(`  transcript: "${transcript}"`);
      if (r.body?.error) console.log(`  error: ${r.body.error}`);
    } else {
      const falseCallsign = r.status === 200 && ACTIVE_CALLSIGNS.some((cs) => normalize(transcript).includes(cs.toLowerCase()));
      console.log(`\n[INFO] ${clip.file} — negative clip (no callsign in the spoken text)`);
      console.log(`  HTTP ${r.status} · client ${r.ms} ms · transcript: "${transcript}"${falseCallsign ? ' · WARNING: a callsign appeared that was never said' : ''}`);
      if (r.body?.error) console.log(`  error: ${r.body.error}`);
    }
  } catch (err) {
    if (clip.callsign) failures += 1;
    console.log(`\n[FAIL] ${clip.file} — ${err.name === 'AbortError' ? `TIMED OUT after ${TIMEOUT_S}s` : err.message}`);
  }
}

fs.rmSync(tmp, { recursive: true, force: true });
const callsignClips = CLIPS.filter((c) => c.callsign).length;
console.log(`\n[provider-test] Provider "${FORCE_PROVIDER || provider}": ${callsignClips - failures}/${callsignClips} callsign clips passed.`);
process.exit(failures ? 1 : 0);
