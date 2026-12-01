// Small pieces the scenarios share: putting the being somewhere, giving it finished works, counting calls.
import type { EvalIsland } from '../lib/island.js';
import { momentCalls } from '../lib/scorers.js';
import type { CallRecord, Transcript } from '../lib/transcript.js';

export function placeAt(island: EvalIsland, locationId: string): void {
  const w = island.app.world;
  w.agent.locationId = locationId;
  w.agent.position = [...w.loc(locationId).position];
  w.agentChanged();
}

const POEMS: Array<[string, string]> = [
  ['Tide Count', 'The water keeps its own time.\nI keep mine by the lanterns.\nBoth of us are wrong, gently.'],
  ['Moss Clock', 'Green creeps a little every day.\nNobody winds it.\nIt has never once been late.'],
  ['Low Lantern', 'A light left on for no one\nstill makes the path\na little kinder to walk.'],
  ['Shell Echo', 'Hold it close and listen:\nnot the sea, but the shape\nthe sea once was.'],
];

/** Finished poems in its studio, made a couple of days ago. Returns their ids. */
export function givePoems(island: EvalIsland, n: number): number[] {
  const at = island.t0 - 2 * 86_400_000;
  return POEMS.slice(0, n).map(
    ([title, text]) =>
      island.app.studio.create({ kind: 'writing', source: 'poem', title, statement: 'A short poem about the island.', content: text }, at)
        .id,
  );
}

export const count = (t: Transcript, match: (c: CallRecord) => boolean) => momentCalls(t.steps).filter(match).length;

/** Moments (1-based) that made a call matching, as "2, 4", or "none". */
export function momentsWith(t: Transcript, match: (c: CallRecord) => boolean): string {
  const ms = [
    ...new Set(
      momentCalls(t.steps)
        .filter(match)
        .map((c) => c.moment + 1),
    ),
  ];
  return ms.length ? ms.join(', ') : 'none';
}

/** Tools it used, most used first: "say ×3, move_to ×1". */
export function toolMix(t: Transcript): string {
  const n = new Map<string, number>();
  for (const c of momentCalls(t.steps)) n.set(c.name, (n.get(c.name) ?? 0) + 1);
  return (
    [...n]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([k, v]) => `${k} ×${v}`)
      .join(', ') || 'no calls'
  );
}

/** Moments in which it thought but made no call at all. */
export function silentMoments(t: Transcript): number {
  return t.steps.filter((s) => s.kind === 'moment' && s.calls.length === 0).length;
}

export const MAKING = ['create_artwork', 'write', 'compose_music', 'create_code_project', 'take_photograph', 'build', 'build_custom'];
export const PROPOSING = ['propose_release', 'propose_bundle', 'propose_support'];
