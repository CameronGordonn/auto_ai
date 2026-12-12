// What goes out to visitors when a being changes (bandwidth). Moving and the slow drift of its needs change a being
// several times a second; everything else (its name, body, words, plans, mode) rarely does. Sending the whole of both
// beings on every step cost each visitor about 1.2 MB a minute, 75 MB an hour on a phone's data, and at a launch's few
// hundred visitors several MB a second out of the server. So the whole state goes out only when something besides
// movement changed, and every KEYFRAME_MS as a keyframe; between those, just how each being moved.
import type { BeingBody, BeingMove } from '../../../shared/types.js';

/** A full update at least this often while beings change, so a visitor's picture never drifts for long. */
export const KEYFRAME_MS = 10_000;

const round = (x: number, places: number) => Math.round(x * 10 ** places) / 10 ** places;

/** How a being moved: where it is, which way it faces, its needs and how far along its leg, rounded to what the page
 * can show. */
export function moveOf(b: BeingBody): BeingMove {
  return {
    id: b.id,
    position: [round(b.position[0], 2), round(b.position[1], 2), round(b.position[2], 2)],
    heading: round(b.heading, 3),
    needs: { energy: round(b.needs.energy, 3), satiety: round(b.needs.satiety, 3), mood: round(b.needs.mood, 3) },
    ...(b.travel ? { legProgress: round(b.travel.legProgress, 3) } : {}),
  };
}

/** Everything about the beings except how they moved (and how far along a leg), to tell when a full update is due. */
const restOf = (bodies: BeingBody[]) =>
  JSON.stringify(
    bodies.map(({ position: _p, heading: _h, needs: _n, travel, ...rest }) => ({
      ...rest,
      travel: travel && { ...travel, legProgress: 0 },
    })),
  );

export class AgentUpdates {
  private lastRest = '';
  private lastFull = -Infinity;

  /** 'full' when anything besides movement changed or a keyframe is due; otherwise just the moves. */
  next(bodies: BeingBody[], now: number): 'full' | BeingMove[] {
    const rest = restOf(bodies);
    if (rest !== this.lastRest || now - this.lastFull >= KEYFRAME_MS) {
      this.lastRest = rest;
      this.lastFull = now;
      return 'full';
    }
    return bodies.map(moveOf);
  }
}
