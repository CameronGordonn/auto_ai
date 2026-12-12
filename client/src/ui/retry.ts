// When the island turns a page away (server/src/net/ws.ts): it is full (MAX_WS_CLIENTS), or the visitor's network
// already has its share of windows open. Before, the page sat on "Waking the island…" for good and asked again every
// 2 s; at a busy moment hundreds of turned-away pages asking that fast only add to the crowd. Now it says why, and
// waits longer each time (up to half a minute), with a little randomness so the pages don't all come back together.

/** Close codes the server turns a page away with. */
export const ISLAND_FULL = 1013;
export const TOO_MANY_HERE = 1008;

/** What the loading screen says while it waits to be let in, or null for any other close (keep "Waking the island…"). */
export function waitingNote(code: number): string | null {
  if (code === ISLAND_FULL) return 'The island is full right now. You’ll be let in as soon as there’s room…';
  if (code === TOO_MANY_HERE) return 'The island is already open in a few windows on your network. Trying again in a moment…';
  return null;
}

/** How long to wait before asking again, after `attempt` tries that didn't get in: 1–2 s, then doubling, up to 15–30 s. */
export function retryDelay(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(30_000, 2_000 * 2 ** Math.max(0, attempt));
  return ceiling / 2 + random() * (ceiling / 2);
}
