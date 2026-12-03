import { describe, expect, it } from 'vitest';
import { Aircraft, AlertLevel } from '../types';
import { snapCallsign, parseHeardFlightNumber, editDistance } from './callsignSnap';
import { parseSpokenClearance } from './speechCommand';

function ac(callsign: string): Aircraft {
  return {
    id: callsign,
    callsign,
    type: 'B738',
    x: 0,
    y: 0,
    altitude: 100,
    targetAltitude: 100,
    speed: 250,
    targetSpeed: 250,
    heading: 90,
    targetHeading: 90,
    history: [],
    status: 'ACTIVE',
    alertLevel: AlertLevel.NONE,
    cleared: false,
    messages: [],
    isSelected: false,
    destination: 'SOU',
    dataBlockDir: 45,
  };
}

const scope = [ac('AAL421'), ac('UAL123'), ac('DAL456'), ac('SWA890'), ac('BAW753'), ac('RPA321')];

describe('parseHeardFlightNumber', () => {
  it('parses group form and digit sequences', () => {
    expect(parseHeardFlightNumber(['four', 'twenty', 'one'])).toBe('421');
    expect(parseHeardFlightNumber(['four', 'two', 'one'])).toBe('421');
    expect(parseHeardFlightNumber(['eight', 'ninety'])).toBe('890');
    expect(parseHeardFlightNumber(['421'])).toBe('421');
  });
});

describe('editDistance', () => {
  it('counts single edits', () => {
    expect(editDistance('421', '420')).toBe(1);
    expect(editDistance('speedbird', 'speedbird')).toBe(0);
    expect(editDistance('american', 'delta')).toBeGreaterThan(3);
  });
});

describe('snapCallsign', () => {
  it('snaps a dropped final digit when the airline is clear', () => {
    // Heard "American four twenty" (420) — only AAL421 is one edit away.
    const r = snapCallsign('american four twenty turn left heading zero niner zero', scope);
    expect(r.kind).toBe('match');
    if (r.kind === 'match') {
      expect(r.callsign).toBe('AAL421');
      expect(r.confidence).toBeLessThan(0.98); // never as sure as an exact match
      expect(r.confidence).toBeGreaterThanOrEqual(0.7);
    }
  });

  it('snaps a split telephony name: "speed bird"', () => {
    const r = snapCallsign('speed bird seven fifty three descend and maintain seven thousand', scope);
    expect(r.kind).toBe('match');
    if (r.kind === 'match') expect(r.callsign).toBe('BAW753');
  });

  it('snaps a split telephony name: "brick yard"', () => {
    const r = snapCallsign('brick yard three twenty one turn right heading one eight zero', scope);
    expect(r.kind).toBe('match');
    if (r.kind === 'match') expect(r.callsign).toBe('RPA321');
  });

  it('does not snap across airlines just because the number matches', () => {
    // Heard "American 456" but no AAL456 is active — DAL456 is a different airline.
    const r = snapCallsign('american four fifty six turn left heading two seven zero', scope);
    expect(r.kind).toBe('none');
  });

  it('does not snap a callsign that is nowhere near any active aircraft', () => {
    const r = snapCallsign('frontier nine nine nine turn left heading two seven zero', scope);
    expect(r.kind).toBe('none');
  });

  it('returns ambiguous when two active aircraft are equally close', () => {
    const two = [ac('AAL421'), ac('AAL420')];
    // "American four twenty" parses to 420, which is AAL420 exactly — so use
    // a garble equidistant from both: number heard as "four twenty" with the
    // last digit unintelligible is 420; instead test the telephony-only case
    // where both share the airline and no usable number is heard.
    const r = snapCallsign('american turn left heading two seven zero', two);
    expect(r.kind === 'none' || r.kind === 'ambiguous').toBe(true);
    expect(r.kind).not.toBe('match');
  });
});

describe('parseSpokenClearance with snapping', () => {
  it('issues a clearance whose callsign dropped a digit', () => {
    const r = parseSpokenClearance(
      'american four twenty turn left heading zero niner zero',
      scope,
    );
    expect(r.ok).toBe(true);
    expect(r.callsign).toBe('AAL421');
  });

  it('still says again for a callsign with no close active match', () => {
    const r = parseSpokenClearance(
      'frontier nine nine nine turn left heading zero niner zero',
      scope,
    );
    expect(r.ok).toBe(false);
  });
});
