// Renders a score to a WAV file, offline, with the same voices and envelopes as the browser player
// (client/src/music.ts), so a buyer hears what visitors hear on the island.
import { type Score, validateScore } from './music.js';

export const SAMPLE_RATE = 44100;

const SEMI: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export function frequency(pitch: string): number {
  const m = /^([A-G])(#|b)?([0-8])$/.exec(pitch);
  if (!m) return 440;
  const midi = SEMI[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + (Number(m[3]) + 1) * 12;
  return 440 * Math.pow(2, (midi - 69) / 12);
}

type Wave = 'sine' | 'triangle' | 'square' | 'sawtooth';

/** PolyBLEP smooths the jumps in square and saw waves so high notes don't alias harshly. */
function blep(t: number, dt: number): number {
  if (t < dt) {
    t /= dt;
    return t + t - t * t - 1;
  }
  if (t > 1 - dt) {
    t = (t - 1) / dt;
    return t * t + t + t + 1;
  }
  return 0;
}

function osc(type: Wave, phase: number, dt: number): number {
  switch (type) {
    case 'sine':
      return Math.sin(2 * Math.PI * phase);
    case 'triangle':
      return 1 - 4 * Math.abs(phase - 0.5);
    case 'sawtooth':
      return 2 * phase - 1 - blep(phase, dt);
    case 'square': {
      let v = phase < 0.5 ? 1 : -1;
      v += blep(phase, dt);
      v -= blep((phase + 0.5) % 1, dt);
      return v;
    }
  }
}

/** Mono samples in -1..1, normalised. */
export function renderScore(score: Score, sampleRate = SAMPLE_RATE): Float32Array {
  const spb = 60 / score.tempo;
  const tail = score.instrument === 'bell' ? 1.6 : 0.8;
  const endSec = Math.max(...score.notes.map((n) => (n.beat + n.length) * spb)) + tail;
  const out = new Float32Array(Math.ceil(endSec * sampleRate));
  const percussive = score.instrument === 'bell' || score.instrument === 'pluck';
  const voices: Array<[Wave, number, number]> =
    score.instrument === 'bell'
      ? [
          ['sine', 1, 1],
          ['sine', 2.76, 0.4],
          ['sine', 5.4, 0.15],
        ]
      : score.instrument === 'pluck'
        ? [
            ['triangle', 1, 1],
            ['sine', 2, 0.3],
          ]
        : [[score.instrument as Wave, 1, score.instrument === 'square' || score.instrument === 'sawtooth' ? 0.35 : 1]];

  for (const n of score.notes) {
    const start = n.beat * spb;
    const dur = n.length * spb;
    const vel = n.velocity ?? 0.7;
    const f = frequency(n.pitch);
    // Envelope, as in the browser: a 10 ms attack, then either an exponential decay (bell, pluck)
    // or a settle to 60% that is released at the note's end.
    const decayEnd = score.instrument === 'bell' ? Math.max(dur, 1.2) : Math.min(dur, 0.6);
    const life = percussive ? decayEnd : dur + 0.4; // after this the note is inaudible
    const i0 = Math.floor(start * sampleRate);
    const i1 = Math.min(out.length, Math.ceil((start + life) * sampleRate));
    const phases = voices.map(() => 0);
    const dts = voices.map(([, mult]) => (f * mult) / sampleRate);
    for (let i = i0; i < i1; i++) {
      const t = i / sampleRate - start;
      let env: number;
      if (t < 0.01) env = (t / 0.01) * vel;
      else if (percussive) env = vel * Math.pow(0.001 / vel, Math.min(1, (t - 0.01) / Math.max(0.01, decayEnd - 0.01)));
      else {
        const settle = t < 0.02 ? vel : vel * 0.6 + (vel - vel * 0.6) * Math.exp(-(t - 0.02) / 0.1);
        env = t < dur ? settle : settle * Math.exp(-(t - dur) / 0.06);
      }
      let s = 0;
      for (let v = 0; v < voices.length; v++) {
        s += osc(voices[v][0], phases[v], dts[v]) * voices[v][2];
        phases[v] += dts[v];
        if (phases[v] >= 1) phases[v] -= 1;
      }
      out[i] += s * env;
    }
  }
  let peak = 0;
  for (const x of out) peak = Math.max(peak, Math.abs(x));
  if (peak > 0) {
    const g = 0.89 / peak;
    for (let i = 0; i < out.length; i++) out[i] *= g;
  }
  // 5 ms fade in and out so the file never clicks.
  const fade = Math.floor(0.005 * sampleRate);
  for (let i = 0; i < fade && i < out.length; i++) {
    out[i] *= i / fade;
    out[out.length - 1 - i] *= i / fade;
  }
  return out;
}

/** 16-bit mono PCM WAV. */
export function toWav(samples: Float32Array, sampleRate = SAMPLE_RATE): Buffer {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** The work's score as a WAV, or null if the stored score is somehow invalid. */
export function scoreToWav(content: string): Buffer | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  const v = validateScore(parsed);
  return v.ok ? toWav(renderScore(v.score)) : null;
}
