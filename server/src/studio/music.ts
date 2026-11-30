// Music as data: a small score the browser plays with WebAudio. Validated strictly.

export const INSTRUMENTS = ['sine', 'triangle', 'square', 'sawtooth', 'bell', 'pluck'] as const;
export type Instrument = (typeof INSTRUMENTS)[number];

export interface Note {
  pitch: string; // scientific pitch, e.g. "C4", "F#3", "Bb5"
  beat: number; // start, in beats from 0
  length: number; // in beats
  velocity?: number; // 0..1
}

export interface Score {
  instrument: Instrument;
  tempo: number; // beats per minute
  notes: Note[];
}

export const MAX_NOTES = 600;
export const MAX_SECONDS = 180;
const PITCH = /^[A-G](#|b)?[0-8]$/;

export const SCORE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['instrument', 'tempo', 'notes'],
  properties: {
    instrument: { type: 'string', enum: [...INSTRUMENTS] },
    tempo: { type: 'number', description: 'beats per minute, 40 to 200' },
    notes: {
      type: 'array',
      description: `up to ${MAX_NOTES} notes; the piece may last at most ${MAX_SECONDS} seconds`,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['pitch', 'beat', 'length'],
        properties: {
          pitch: { type: 'string', description: 'e.g. C4, F#3, Bb5' },
          beat: { type: 'number', description: 'start time in beats from 0' },
          length: { type: 'number', description: 'duration in beats' },
          velocity: { type: 'number', description: '0 to 1, optional' },
        },
      },
    },
  },
} as const;

export type ScoreResult = { ok: true; score: Score; seconds: number } | { ok: false; error: string };

export function validateScore(input: unknown): ScoreResult {
  const s = input as Partial<Score> | null;
  if (!s || typeof s !== 'object') return { ok: false, error: 'score must be an object' };
  if (!(INSTRUMENTS as readonly string[]).includes(s.instrument as string))
    return { ok: false, error: `instrument must be one of ${INSTRUMENTS.join(', ')}` };
  if (typeof s.tempo !== 'number' || !(s.tempo >= 40 && s.tempo <= 200)) return { ok: false, error: 'tempo must be 40 to 200' };
  if (!Array.isArray(s.notes) || !s.notes.length) return { ok: false, error: 'notes must be a non-empty array' };
  if (s.notes.length > MAX_NOTES) return { ok: false, error: `at most ${MAX_NOTES} notes` };
  const notes: Note[] = [];
  let endBeat = 0;
  for (const [i, n] of s.notes.entries()) {
    if (!n || typeof n !== 'object') return { ok: false, error: `notes[${i}] must be an object` };
    if (typeof n.pitch !== 'string' || !PITCH.test(n.pitch)) return { ok: false, error: `notes[${i}].pitch must look like C4, F#3 or Bb5` };
    if (typeof n.beat !== 'number' || !(n.beat >= 0)) return { ok: false, error: `notes[${i}].beat must be >= 0` };
    if (typeof n.length !== 'number' || !(n.length > 0 && n.length <= 16))
      return { ok: false, error: `notes[${i}].length must be > 0 and <= 16` };
    const velocity = n.velocity === undefined ? 0.7 : Number(n.velocity);
    if (!(velocity >= 0 && velocity <= 1)) return { ok: false, error: `notes[${i}].velocity must be 0 to 1` };
    notes.push({ pitch: n.pitch, beat: n.beat, length: n.length, velocity });
    endBeat = Math.max(endBeat, n.beat + n.length);
  }
  const seconds = (endBeat * 60) / s.tempo;
  if (seconds > MAX_SECONDS) return { ok: false, error: `the piece is ${Math.round(seconds)}s; the limit is ${MAX_SECONDS}s` };
  notes.sort((a, b) => a.beat - b.beat);
  return { ok: true, score: { instrument: s.instrument as Instrument, tempo: s.tempo, notes }, seconds };
}
