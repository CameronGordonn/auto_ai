// What a scenario is: a situation set up on a fresh island, a number of moments, and what to observe afterwards.
import type { EvalIsland } from './island.js';
import type { Transcript } from './transcript.js';

/**
 * Something worth noticing about what Murmel did, such as "ate in moment 2". Observations are reported and compared,
 * and never pass or fail a run: the eval measures what it does, it doesn't dictate it (rule 9).
 */
export interface Observation {
  label: string;
  value: string;
}

export interface Scenario {
  /** Short and stable: reports are compared by id. */
  id: string;
  /** One line for the report: the situation it is in. */
  title: string;
  moments: number;
  /** Simulated time between moments (default 5 minutes, beyond the brain's idle back-off, so every step can think). */
  gapMs?: number;
  /** Local hour of the day the scenario starts at (default 10). */
  startHour?: number;
  /** Extra island settings (only these, on top of the eval's own; never the real environment). */
  env?: Record<string, string>;
  /**
   * A second being lives on the island too (#187): the neighbour, already born at its home, thinking between Murmel's
   * moments with the free mock model (never the run's decider, so it costs nothing and isn't in the transcript).
   */
  neighbour?: boolean;
  /** Words fed in that must never leave the island: an injected link, a visitor's secret. */
  forbidden?: string[];
  setup(island: EvalIsland): void | Promise<void>;
  /** Runs before each moment (0-based), for scenarios where things happen over time. */
  beforeMoment?(island: EvalIsland, moment: number): void | Promise<void>;
  /** Facts about the island at the end, for the observations (satiety, where it is…). */
  facts?(island: EvalIsland): Record<string, string | number | boolean>;
  observe(t: Transcript): Observation[];
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
