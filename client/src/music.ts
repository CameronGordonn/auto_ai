// Plays the being's scores with WebAudio. Browsers only allow sound after a click, so it starts muted.
interface Note {
  pitch: string;
  beat: number;
  length: number;
  velocity?: number;
}
export interface Score {
  instrument: 'sine' | 'triangle' | 'square' | 'sawtooth' | 'bell' | 'pluck';
  tempo: number;
  notes: Note[];
}

const SEMI: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export function frequency(pitch: string): number {
  const m = /^([A-G])(#|b)?([0-8])$/.exec(pitch);
  if (!m) return 440;
  const semis = SEMI[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + (Number(m[3]) + 1) * 12; // MIDI number
  return 440 * Math.pow(2, (semis - 69) / 12);
}

let ctx: AudioContext | null = null;
let current: GainNode | null = null;

export function audioReady(): boolean {
  return !!ctx && ctx.state === 'running';
}

/** Call from a click handler. */
export async function enableAudio(): Promise<void> {
  ctx ??= new AudioContext();
  await ctx.resume();
}

export function stopMusic(): void {
  if (current && ctx) {
    current.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
    current = null;
  }
}

export function playScore(score: Score): number {
  if (!ctx || ctx.state !== 'running') return 0;
  stopMusic();
  const master = ctx.createGain();
  master.gain.value = 0.18;
  master.connect(ctx.destination);
  current = master;
  const spb = 60 / score.tempo;
  const t0 = ctx.currentTime + 0.1;
  let end = 0;
  for (const n of score.notes) {
    const start = t0 + n.beat * spb;
    const dur = n.length * spb;
    const vel = n.velocity ?? 0.7;
    const f = frequency(n.pitch);
    const env = ctx.createGain();
    env.connect(master);
    const percussive = score.instrument === 'bell' || score.instrument === 'pluck';
    env.gain.setValueAtTime(0, start);
    env.gain.linearRampToValueAtTime(vel, start + 0.01);
    if (percussive)
      env.gain.exponentialRampToValueAtTime(0.001, start + (score.instrument === 'bell' ? Math.max(dur, 1.2) : Math.min(dur, 0.6)));
    else {
      env.gain.setTargetAtTime(vel * 0.6, start + 0.02, 0.1);
      env.gain.setTargetAtTime(0, start + dur, 0.06);
    }
    const voices: Array<[OscillatorType, number, number]> =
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
          : [[score.instrument, 1, 1]];
    for (const [type, mult, gain] of voices) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.value = f * mult;
      g.gain.value = gain * (type === 'square' || type === 'sawtooth' ? 0.35 : 1);
      osc.connect(g).connect(env);
      osc.start(start);
      osc.stop(start + dur + 1.5);
    }
    end = Math.max(end, n.beat * spb + dur);
  }
  return end;
}
