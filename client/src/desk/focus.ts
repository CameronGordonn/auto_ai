// Where the keyboard focus goes after an action. A card that was acted on usually leaves its list, and a focused
// element that disappears drops focus to the page body, so a keyboard user would start again from the top.
// Pure: the keys of a list's cards before and after, in order, and the key that was acted on.

export type FocusTarget = { kind: 'card'; key: string } | { kind: 'heading' };

/**
 * The card to focus: the acted one if it is still there, else the next one in the list, else the one before it,
 * and the section's heading if the list is now empty (or none of the old cards is left).
 */
export function focusAfter(before: readonly string[], after: readonly string[], acted: string): FocusTarget {
  if (after.includes(acted)) return { kind: 'card', key: acted };
  const at = before.indexOf(acted);
  const later = at < 0 ? [] : before.slice(at + 1);
  const earlier = at < 0 ? [] : before.slice(0, at).reverse();
  const key = [...later, ...earlier].find((k) => after.includes(k));
  return key !== undefined ? { kind: 'card', key } : { kind: 'heading' };
}

/** Focus is lost when nothing, or the page body, or an element that has left the page holds it. */
export const focusLost = (active: { isConnected: boolean; tagName: string } | null) =>
  !active || !active.isConnected || active.tagName === 'BODY';
