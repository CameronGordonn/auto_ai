// "While you were away" (GET /api/replay): the shape of the public timeline the island page replays.
// Every field is listed here, and the server sends nothing else (server/src/world/replay.ts, rule 6).
import type { PlantKind, StructureKind, Weather } from './types.js';

export const REPLAY_WORK_KINDS = ['art', 'writing', 'music', 'code'] as const;
export type ReplayWorkKind = (typeof REPLAY_WORK_KINDS)[number];

/** One moment of the replay. */
export type ReplayEvent =
  | { at: number; type: 'travel'; path: string[] }
  | { at: number; type: 'arrived'; place: string }
  | { at: number; type: 'work'; id: number; kind: ReplayWorkKind; title: string; place: string }
  | { at: number; type: 'built'; what: StructureKind | 'custom'; place: string }
  | { at: number; type: 'founded'; place: string }
  | { at: number; type: 'centerpiece'; place: string }
  | { at: number; type: 'path'; place: string; to: string }
  | { at: number; type: 'planted'; plant: PlantKind; place: string }
  | { at: number; type: 'named'; place: string }
  | { at: number; type: 'slept'; minutes: number }
  | { at: number; type: 'woke' };

export interface ReplayPlace {
  id: string;
  name: string;
  x: number;
  z: number;
}

export interface Replay {
  from: number;
  to: number;
  hours: number;
  /** The island's time of day at `from` (0 midnight, 0.5 noon), so the sky can move with the replay. */
  phase: number;
  name: string;
  /** Where it was, and whether it slept, when the stretch began. */
  start: { place: string; asleep: boolean };
  places: ReplayPlace[];
  /** The island's weather at `from` and at each hour after it, so the sky can follow the replay (not today's). */
  weather: Weather[];
  events: ReplayEvent[];
}
