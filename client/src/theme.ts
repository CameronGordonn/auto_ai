/** The island's panel follows the island's own day and night, not the visitor's device. */
export type IslandTheme = 'day' | 'night';

/** Night falls above this much darkness, and day returns below the lower mark, so dusk doesn't flicker. */
export const NIGHT_ABOVE = 0.6;
export const DAY_BELOW = 0.4;

/**
 * Which theme the panel should show.
 * @param night how dark the island's sky is, 0 in full day to 1 at night (from the scene).
 * @param current the theme shown now, or null before the island has been seen.
 * @param prefersDark the device's own preference, used only until the island's sky is known.
 */
export function islandTheme(night: number | null, current: IslandTheme | null, prefersDark = false): IslandTheme {
  if (night === null || !Number.isFinite(night)) return current ?? (prefersDark ? 'night' : 'day');
  if (current === null) return night >= 0.5 ? 'night' : 'day';
  if (current === 'day' && night > NIGHT_ABOVE) return 'night';
  if (current === 'night' && night < DAY_BELOW) return 'day';
  return current;
}
