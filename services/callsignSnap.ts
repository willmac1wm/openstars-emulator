/**
 * Callsign snap-to: last-resort correction for speech transcripts whose
 * callsign almost — but not exactly — matches an active aircraft.
 *
 * Why this exists (William, Dec 3 2026): the cloud voice agent "messes up
 * callsigns all the time." A free-form transcript will drop a digit
 * ("American four twenty" for AAL421), split a telephony name
 * ("speed bird" for Speedbird / BAW), or garble one letter. The active
 * traffic list is a closed set, so instead of accepting the garble or
 * failing outright, score every active callsign against what was heard
 * and snap to the one clear winner. Never snap across a big distance,
 * and never guess when two aircraft are equally close — that returns
 * "ambiguous" so the pilot can be asked to say again.
 *
 * This runs ONLY after the exact / loose matching in speechCommand.ts
 * has failed, so exact matches keep their high confidence untouched.
 */
import { Aircraft } from '../types';
import { repairAtcTranscript } from './atcSpeechNormalize';
import { AIRLINE_TELEPHONY } from './phraseology';

export type CallsignSnap =
  | { kind: 'match'; callsign: string; confidence: number }
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'none' };

const WORD_DIGITS: Record<string, string> = {
  zero: '0', oh: '0', o: '0',
  one: '1', won: '1',
  two: '2', to: '2', too: '2',
  three: '3', tree: '3',
  four: '4', for: '4',
  five: '5', fife: '5',
  six: '6',
  seven: '7',
  eight: '8', ate: '8',
  nine: '9', niner: '9',
};

const TEENS: Record<string, number> = {
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14,
  fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};

const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

function isNumberWord(w: string): boolean {
  return WORD_DIGITS[w] !== undefined
    || TEENS[w] !== undefined
    || TENS[w] !== undefined
    || /^\d+$/.test(w);
}

/** "four two one" → "421"; "four twenty-one" (already split) → "421". */
export function parseHeardFlightNumber(words: string[]): string | null {
  if (words.length === 0) return null;

  // Pure digit sequence: "four two one" / "4 2 1" / "421"
  if (words.every((w) => WORD_DIGITS[w] !== undefined || /^\d$/.test(w))) {
    return words.map((w) => WORD_DIGITS[w] ?? w).join('');
  }
  if (words.length === 1 && /^\d{1,4}$/.test(words[0])) return words[0];

  // Group form: [hundreds digit] (teen | tens [ones]) | ones
  let i = 0;
  let value = 0;
  const firstDigit = WORD_DIGITS[words[0]] ?? (/^\d$/.test(words[0]) ? words[0] : null);
  if (firstDigit !== null && words.length > 1 && (TENS[words[1]] !== undefined || TEENS[words[1]] !== undefined || words[1] === 'hundred')) {
    value = Number(firstDigit) * 100;
    i = 1;
    if (words[i] === 'hundred') i += 1;
  }
  if (i < words.length && TEENS[words[i]] !== undefined) {
    value += TEENS[words[i]];
    i += 1;
  } else if (i < words.length && TENS[words[i]] !== undefined) {
    value += TENS[words[i]];
    i += 1;
    if (i < words.length && WORD_DIGITS[words[i]] !== undefined) {
      value += Number(WORD_DIGITS[words[i]]);
      i += 1;
    } else if (i < words.length && /^\d$/.test(words[i])) {
      value += Number(words[i]);
      i += 1;
    }
  } else if (i < words.length && (WORD_DIGITS[words[i]] !== undefined || /^\d$/.test(words[i]))) {
    value += Number(WORD_DIGITS[words[i]] ?? words[i]);
    i += 1;
  } else if (i === 0) {
    return null;
  }
  if (i !== words.length) return null;
  return String(value);
}

/** Classic Levenshtein edit distance — inputs here are short (names / digit strings). */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length];
}

function similarity(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  if (max === 0) return 1;
  return 1 - editDistance(a, b) / max;
}

interface ActiveCallsign {
  callsign: string;
  icao: string | null;
  telephony: string | null; // lowercase, spaces kept
  number: string | null;
  isNNumber: boolean;
}

function describeCallsign(callsign: string): ActiveCallsign {
  const airline = callsign.match(/^([A-Z]{2,3})(\d{1,4})$/);
  if (airline && AIRLINE_TELEPHONY[airline[1]]) {
    return {
      callsign,
      icao: airline[1],
      telephony: AIRLINE_TELEPHONY[airline[1]].toLowerCase(),
      number: airline[2],
      isNNumber: false,
    };
  }
  if (/^N\d/.test(callsign)) {
    return { callsign, icao: null, telephony: 'november', number: callsign.slice(1), isNNumber: true };
  }
  return { callsign, icao: null, telephony: null, number: null, isNNumber: false };
}

/**
 * Score one active callsign against the heard telephony phrase + number.
 * Telephony weighs a little more than the number: getting the airline
 * right and one digit wrong is the classic booth error.
 */
function scoreCandidate(
  heardTelephonyKey: string,
  heardNumber: string | null,
  candidate: ActiveCallsign,
): number {
  if (!candidate.telephony) return 0;
  const telephonyScore = similarity(heardTelephonyKey, candidate.telephony.replace(/\s+/g, ''));
  let numberScore: number;
  if (heardNumber === null || candidate.number === null) {
    numberScore = 0.3; // telephony only — weak evidence
  } else if (heardNumber === candidate.number) {
    numberScore = 1;
  } else {
    const d = editDistance(heardNumber, candidate.number);
    numberScore = d === 1 ? 0.75 : d === 2 ? 0.4 : 0;
  }
  return 0.55 * telephonyScore + 0.45 * numberScore;
}

const SNAP_THRESHOLD = 0.8;
const SNAP_MARGIN = 0.08;

/**
 * Snap a garbled spoken callsign to the active traffic list.
 * `raw` is the full transcript (callsign is at the head, as spoken).
 */
export function snapCallsign(raw: string, aircraft: Aircraft[]): CallsignSnap {
  const normalized = repairAtcTranscript(raw);
  if (!normalized || aircraft.length === 0) return { kind: 'none' };
  const tokens = normalized.split(/\s+/).filter(Boolean);
  const candidates = aircraft.map((ac) => describeCallsign(ac.callsign)).filter((c) => c.telephony);

  // Try telephony phrases of 1–3 words at the head of the transcript,
  // each with the number words that follow it. Keep the best overall snap.
  let bestOverall: { callsign: string; score: number; second: number; tied: string[] } | null = null;

  for (let len = 1; len <= Math.min(3, tokens.length); len++) {
    const heardPhrase = tokens.slice(0, len).join(' ');
    const heardKey = heardPhrase.replace(/\s+/g, '');

    // The phrase must at least resemble some airline telephony, otherwise
    // this window length is wrong (e.g. it ate a number word).
    const bestTelephonySim = Math.max(
      ...candidates.map((c) => similarity(heardKey, (c.telephony as string).replace(/\s+/g, ''))),
    );
    if (bestTelephonySim < 0.6) continue;

    const numWords: string[] = [];
    let j = len;
    while (j < tokens.length && isNumberWord(tokens[j])) {
      numWords.push(tokens[j]);
      j += 1;
    }
    const heardNumber = numWords.length ? parseHeardFlightNumber(numWords) : null;

    const scored = candidates
      .map((c) => ({ callsign: c.callsign, score: scoreCandidate(heardKey, heardNumber, c) }))
      .sort((a, b) => b.score - a.score);
    if (!scored.length) continue;
    const top = scored[0];
    const second = scored.length > 1 ? scored[1].score : 0;
    if (!bestOverall || top.score > bestOverall.score) {
      bestOverall = {
        callsign: top.callsign,
        score: top.score,
        second,
        tied: scored.filter((s) => top.score - s.score < SNAP_MARGIN).map((s) => s.callsign),
      };
    }
  }

  if (!bestOverall || bestOverall.score < SNAP_THRESHOLD) return { kind: 'none' };
  if (bestOverall.tied.length > 1) {
    return { kind: 'ambiguous', candidates: bestOverall.tied };
  }
  return {
    kind: 'match',
    callsign: bestOverall.callsign,
    // Snapped matches are never as trustworthy as exact ones.
    confidence: Math.min(0.9, Math.max(0.7, bestOverall.score)),
  };
}
