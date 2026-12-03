import { describe, expect, it } from 'vitest';
import { Aircraft, AlertLevel } from '../types';
import {
  parseSpokenClearance,
  spokenAltitudeToHundreds,
  spokenDigitsSequence,
  spokenGroupNumber,
} from './speechCommand';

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

const scope = [ac('AAL421'), ac('UAL123'), ac('DAL456'), ac('SWA890')];

describe('spoken number helpers', () => {
  it('parses digit sequences with niner', () => {
    expect(spokenDigitsSequence(['two', 'seven', 'zero'])).toBe('270');
    expect(spokenDigitsSequence(['zero', 'niner', 'zero'])).toBe('090');
    expect(spokenDigitsSequence(['two', 'one', 'zero'])).toBe('210');
  });

  it('parses group-form flight numbers', () => {
    expect(spokenGroupNumber(['four', 'twenty', 'one'])).toBe('421');
    expect(spokenGroupNumber(['one', 'twenty', 'three'])).toBe('123');
    expect(spokenGroupNumber(['four', 'zero', 'four'])).toBe('404');
    expect(spokenGroupNumber(['eight', 'ninety'])).toBe('890');
  });

  it('parses altitudes to hundreds of feet', () => {
    expect(spokenAltitudeToHundreds(['six', 'thousand'])).toBe('60');
    expect(spokenAltitudeToHundreds(['seven', 'thousand'])).toBe('70');
    expect(spokenAltitudeToHundreds(['one', 'zero', 'thousand'])).toBe('100');
    expect(spokenAltitudeToHundreds(['niner', 'thousand', 'five', 'hundred'])).toBe('95');
    expect(spokenAltitudeToHundreds(['flight', 'level', 'one', 'eight', 'zero'])).toBe('180');
  });
});

describe('parseSpokenClearance', () => {
  it('parses a left turn clearance', () => {
    const parsed = parseSpokenClearance(
      'American four twenty-one, turn left heading two seven zero',
      scope,
    );
    expect(parsed.ok).toBe(true);
    expect(parsed.command).toBe('AAL421 TL270');
  });

  it('parses descend and maintain with thousand', () => {
    const parsed = parseSpokenClearance(
      'United one twenty three descend and maintain six thousand',
      scope,
    );
    expect(parsed.ok).toBe(true);
    expect(parsed.command).toBe('UAL123 A060');
  });

  it('parses reduce speed with niner-free digits', () => {
    const parsed = parseSpokenClearance(
      'Southwest eight ninety reduce speed to two one zero knots',
      scope,
    );
    expect(parsed.ok).toBe(true);
    expect(parsed.command).toBe('SWA890 S210');
  });

  it('parses multi-instruction clearances', () => {
    const parsed = parseSpokenClearance(
      'American four twenty one turn left heading two seven zero descend and maintain six thousand reduce speed to two one zero',
      scope,
    );
    expect(parsed.ok).toBe(true);
    expect(parsed.command).toBe('AAL421 TL270 A060 S210');
  });

  it('asks station calling when instructions have no callsign match', () => {
    const parsed = parseSpokenClearance('turn left heading two seven zero', scope);
    expect(parsed.ok).toBe(false);
    expect(parsed.reason).toBe('station_calling');
    expect(parsed.message).toBe('Station calling, say again');
  });

  it('says again when callsign is known but instruction is missing', () => {
    const parsed = parseSpokenClearance('Delta four fifty six', scope);
    expect(parsed.ok).toBe(false);
    expect(parsed.reason).toBe('say_again');
  });

  it('handles niner in heading zero niner zero', () => {
    const parsed = parseSpokenClearance(
      'United one two three turn right heading zero niner zero',
      scope,
    );
    expect(parsed.command).toBe('UAL123 TR090');
  });

  it('parses fly heading 360 in digit and group form', () => {
    expect(parseSpokenClearance('American 421 fly heading 360', scope).command).toBe('AAL421 H360');
    expect(parseSpokenClearance('American 421 fly heading three sixty', scope).command).toBe('AAL421 H360');
    expect(parseSpokenClearance('American 421 fly heading three hundred sixty', scope).command).toBe('AAL421 H360');
    expect(parseSpokenClearance('American four twenty one fly heading three six zero', scope).command).toBe('AAL421 H360');
  });

  it('parses headings spoken digit-by-digit: zero two zero and three three zero', () => {
    expect(parseSpokenClearance('American four twenty one turn left heading zero two zero', scope).command).toBe('AAL421 TL020');
    expect(parseSpokenClearance('American four twenty one turn right heading three three zero', scope).command).toBe('AAL421 TR330');
    expect(parseSpokenClearance('United one two three fly heading three three zero', scope).command).toBe('UAL123 H330');
    expect(parseSpokenClearance('United one two three fly heading zero two zero', scope).command).toBe('UAL123 H020');
  });

  it('parses headings in group form and in the numeric form Groq returns', () => {
    expect(parseSpokenClearance('American 421 turn left heading three thirty', scope).command).toBe('AAL421 TL330');
    expect(parseSpokenClearance('American 421 turn left heading zero twenty', scope).command).toBe('AAL421 TL020');
    expect(parseSpokenClearance('American 421 turn left heading 330', scope).command).toBe('AAL421 TL330');
    expect(parseSpokenClearance('American 421 turn left heading 020', scope).command).toBe('AAL421 TL020');
  });

  it('parses altitudes in FAA digit form: one one / one zero / niner thousand', () => {
    expect(parseSpokenClearance('American four twenty one climb and maintain one one thousand', scope).command).toBe('AAL421 A110');
    expect(parseSpokenClearance('American four twenty one climb and maintain one zero thousand', scope).command).toBe('AAL421 A100');
    expect(parseSpokenClearance('American four twenty one descend and maintain niner thousand', scope).command).toBe('AAL421 A090');
  });

  it('repairs "ninety thousand" to niner thousand (9,000), never 90,000', () => {
    // A lone tens word before "thousand" is a garbled/sloppy digit:
    // thousands are always spoken digit-by-digit in this airspace, and
    // 20,000+ would be a flight level, not "twenty thousand".
    expect(parseSpokenClearance('American four twenty one descend and maintain ninety thousand', scope).command).toBe('AAL421 A090');
    expect(spokenAltitudeToHundreds(['ninety', 'thousand'])).toBe('90');
    expect(spokenAltitudeToHundreds(['one', 'one', 'thousand'])).toBe('110');
    expect(spokenAltitudeToHundreds(['one', 'zero', 'thousand'])).toBe('100');
    expect(spokenAltitudeToHundreds(['niner', 'thousand'])).toBe('90');
  });

  it('parses speeds spoken digit-by-digit', () => {
    expect(parseSpokenClearance('Southwest eight ninety increase speed to three three zero knots', scope).command).toBe('SWA890 S330');
    expect(parseSpokenClearance('Southwest eight ninety reduce speed to two five zero knots', scope).command).toBe('SWA890 S250');
  });

  it('parses natural ATC commands: proceed direct gate, relative turns, and present heading', () => {
    expect(parseSpokenClearance('American 421 proceed direct south', scope).command).toBe('AAL421 DIRECT SOU');
    expect(parseSpokenClearance('United 123 direct west', scope).command).toBe('UAL123 DIRECT WES');
    expect(parseSpokenClearance('American 421 turn 20 degrees left', scope).command).toBe('AAL421 REL_L20');
    expect(parseSpokenClearance('Delta 456 turn right 30 degrees', scope).command).toBe('DAL456 REL_R30');
    expect(parseSpokenClearance('Southwest 890 fly present heading', scope).command).toBe('SWA890 PRESENT');
  });
});
