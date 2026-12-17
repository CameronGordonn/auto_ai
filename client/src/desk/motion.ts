// Motion on the desk: a card that a link brings into view scrolls and flashes, unless the keeper's device asks for calm
// (`prefers-reduced-motion`). The flash itself is turned into a still outline by desk.css.

export const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/** How a scroll should move: smoothly, or at once for a keeper who asked for less motion. */
export const scrollBehavior = (reduced: boolean): ScrollBehavior => (reduced ? 'auto' : 'smooth');
