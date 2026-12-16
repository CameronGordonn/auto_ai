// A being's needs (split from world.ts, #180): energy, fullness and mood drifting as time passes, sleep and waking,
// and walking on when it is travelling.
import type { AgentState } from '../../../shared/types.js';
import { MURMEL, type BeingId } from '../../../shared/beings.js';
import { advanceTravel } from './travel.js';
import { clamp, whose } from './world-rules.js';
import type { World } from './world.js';

// Need drift rates, per second.
const ENERGY_DRAIN_AWAKE = 1 / (10 * 3600); // empty after ~10h awake
const ENERGY_DRAIN_MOVING = 1 / (2 * 3600); // extra drain while traveling
const ENERGY_RESTORE_SLEEP = 1 / (2 * 3600); // full after ~2h sleep
/** Hours a full stomach lasts while awake (twice that asleep). */
export const SATIETY_HOURS = 16;
const SATIETY_DRAIN = 1 / (SATIETY_HOURS * 3600);
const MOOD_RELAX = 1 / (6 * 3600); // mood drifts toward its resting level
/** Where mood settles: a little higher at home or among things it built or grew. */
export const MOOD_REST = 0;
export const MOOD_REST_COMFORT = 0.2;
/** Most mood that being met (visitors, gifts, sales) can add in one day, so it can't be pumped. */
export const MET_LIFT_PER_DAY = 0.4;

/** One being's needs, sleep and travel. */
export function tickBody(w: World, being: BeingId, a: AgentState, dt: number, now: number): void {
  const n = a.needs;

  if (a.mode === 'awake') {
    n.energy -= ENERGY_DRAIN_AWAKE * dt + (a.travel ? ENERGY_DRAIN_MOVING * dt : 0);
    n.satiety -= SATIETY_DRAIN * dt;
  } else if (a.mode === 'sleeping') {
    n.energy += ENERGY_RESTORE_SLEEP * dt;
    n.satiety -= (SATIETY_DRAIN / 2) * dt;
    if (now >= a.sleepUntil) {
      a.mode = 'awake';
      w.emit({ type: 'woke', actor: 'agent', text: `${a.identity.name || 'It'} wakes up.`, ...whose(being) });
    }
  }
  const rest = comforting(w, a.locationId, being) ? MOOD_REST_COMFORT : MOOD_REST;
  n.mood += (rest - n.mood) * Math.min(1, MOOD_RELAX * dt);
  if (n.satiety < 0.15) n.mood -= 0.00002 * dt;
  if (n.energy < 0.1) n.mood -= 0.00002 * dt;
  n.energy = clamp(n.energy, 0, 1);
  n.satiety = clamp(n.satiety, 0, 1);
  n.mood = clamp(n.mood, -1, 1);

  if (a.travel && a.mode === 'awake') advanceTravel(w, being, a, dt);
}

/** Home, a place it founded, or somewhere with something it built or grew. */
export function comforting(w: World, locationId: string, being: BeingId = MURMEL): boolean {
  // Its home, and what it built or grew (#187: its own, so another being's building never moves its mood).
  if (locationId === (w.body(being).home ?? 'burrow')) return true;
  if (being === MURMEL && w.locations.get(locationId)?.foundedAt) return true;
  if (w.structuresAt(locationId, being).length) return true;
  return w.plantsAt(locationId, being).some((p) => p.growth >= 1);
}
