// The offline synth (server/src/studio/synth.ts) that renders Murmel's music to WAV for buyers: right pitches, every
// instrument sounding and in range, sustained notes held for their length, bells and plucks dying away.
import { describe, expect, it } from 'vitest';
import { INSTRUMENTS, type Score } from '../server/src/studio/music';
import { frequency, renderScore, SAMPLE_RATE } from '../server/src/studio/synth';

const RATE = 8000; // low, to keep the tests quick
const score = (instrument: Score['instrument'], notes: Score['notes'], tempo = 60): Score => ({ instrument, tempo, notes });

/** Root mean square of a slice, in seconds. */
const rms = (s: Float32Array, from: number, to: number) => {
  const a = s.subarray(Math.floor(from * RATE), Math.floor(to * RATE));
  return Math.sqrt(a.reduce((t, x) => t + x * x, 0) / Math.max(1, a.length));
};
/** Upward zero crossings in a slice: about the fundamental frequency, per second. */
const crossings = (s: Float32Array, from: number, to: number) => {
  let n = 0;
  for (let i = Math.floor(from * RATE) + 1; i < Math.floor(to * RATE); i++) if (s[i - 1]! < 0 && s[i]! >= 0) n++;
  return n / (to - from);
};

describe('the synth', () => {
  it('tunes to A440, with sharps and flats, and plays an unknown pitch as A', () => {
    expect(frequency('A4')).toBeCloseTo(440);
    expect(frequency('C4')).toBeCloseTo(261.63, 1);
    expect(frequency('A#4')).toBeCloseTo(frequency('Bb4'));
    expect(frequency('C5') / frequency('C4')).toBeCloseTo(2);
    expect(frequency('H9')).toBe(440);
    expect(SAMPLE_RATE).toBe(44100);
  });

  it('sounds every instrument at the right pitch, normalised to the same peak', () => {
    for (const inst of INSTRUMENTS) {
      const s = renderScore(score(inst, [{ pitch: 'A3', beat: 0, length: 1 }]), RATE);
      expect(s.length, inst).toBeGreaterThan(RATE); // the note and its tail
      let peak = 0;
      for (const x of s) {
        expect(Number.isFinite(x)).toBe(true);
        peak = Math.max(peak, Math.abs(x));
      }
      expect(peak, inst).toBeCloseTo(0.89, 3); // normalised, with a little headroom
      // Its fundamental is A3 (220 Hz), whatever the overtones.
      if (inst !== 'bell') expect(crossings(s, 0.05, 0.45), inst).toBeCloseTo(220, -1.5);
    }
  });

  it('holds a sustained note for its length, then lets it go; a bell or pluck dies away on its own', () => {
    for (const inst of ['sine', 'square', 'sawtooth'] as const) {
      const s = renderScore(score(inst, [{ pitch: 'A3', beat: 0, length: 2 }]), RATE);
      expect(rms(s, 1.5, 1.9), inst).toBeGreaterThan(0.5 * rms(s, 0.2, 0.6)); // still sounding near the end
      expect(rms(s, 2.5, 2.7), inst).toBeLessThan(0.01); // released
    }
    for (const inst of ['bell', 'pluck'] as const) {
      const s = renderScore(score(inst, [{ pitch: 'A3', beat: 0, length: 2 }]), RATE);
      expect(rms(s, 1.0, 1.2), inst).toBeLessThan(0.5 * rms(s, 0.02, 0.2));
    }
  });

  it('places notes on their beats at the tempo, louder with more velocity', () => {
    const s = renderScore(
      score(
        'sine',
        [
          { pitch: 'A3', beat: 0, length: 0.5, velocity: 0.3 },
          { pitch: 'A3', beat: 2, length: 0.5, velocity: 0.9 },
        ],
        120,
      ),
      RATE,
    );
    // At 120 bpm, beat 2 is at 1 s; nothing sounds between the two notes.
    expect(rms(s, 0.65, 0.95)).toBeLessThan(0.01);
    expect(rms(s, 1.05, 1.2)).toBeGreaterThan(2 * rms(s, 0.05, 0.2));
  });

  it('keeps high square and saw notes clean (no runaway values from aliasing)', () => {
    for (const inst of ['square', 'sawtooth'] as const) {
      const s = renderScore(score(inst, [{ pitch: 'C8', beat: 0, length: 0.5 }]), RATE);
      expect(
        s.every((x) => Number.isFinite(x) && Math.abs(x) <= 0.8901),
        inst,
      ).toBe(true);
    }
  });
});
