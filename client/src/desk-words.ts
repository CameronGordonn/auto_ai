// The keeper's desk in words: plain sentences instead of dotted strings. Pure, so it can be tested.

/** What a proposal offers, as much as a sentence about it needs. */
export interface Offer {
  kind: 'work' | 'bundle' | 'membership' | 'tip_jar';
  channel: 'github' | 'shop';
  artifactId: number;
  artifactIds: number[];
  priceUsd: number;
  payWhatYouWant: boolean;
}

export const usd = (n: number) => `$${n.toFixed(2)}`;
/** Thinking costs are fractions of a cent: $0.004 rather than $0.00. */
export const smallUsd = (n: number) => `$${n.toFixed(n < 1 ? 3 : 2)}`;
const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
export const count = (n: number, one: string, many: string) => `${NUMBER_WORDS[n] ?? n} ${n === 1 ? one : many}`;
/** "a, b and c" */
export const listing = (parts: string[]) => (parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

/** The desk's opening line: what is waiting for the keeper. */
export function waitingLine(w: { review: number; descriptions?: number; listings: number; abilities: number; topUpDue: boolean }): string {
  const parts = [
    w.review ? count(w.review, 'release to review', 'releases to review') : '',
    w.descriptions ? count(w.descriptions, 'new shop description', 'new shop descriptions') : '',
    w.listings ? count(w.listings, 'listing to finish', 'listings to finish') : '',
    w.abilities ? count(w.abilities, 'thing it asked for', 'things it asked for') : '',
    w.topUpDue ? 'a monthly top-up' : '',
  ].filter(Boolean);
  return parts.length ? `Waiting for you: ${listing(parts)}.` : 'Nothing is waiting for you.';
}

/** What is being offered, in a sentence. The work's number is not in it: see `refLine`. */
export function offerLine(p: Offer): string {
  const what =
    p.kind === 'work'
      ? 'A work'
      : p.kind === 'bundle'
        ? `A collection of ${count(p.artifactIds.length, 'work', 'works')}`
        : p.kind === 'membership'
          ? 'A monthly membership'
          : 'A tip jar';
  if (p.channel !== 'shop') return `${what} for GitHub.`;
  const price =
    p.kind === 'membership'
      ? `${usd(p.priceUsd)} a month`
      : p.kind === 'tip_jar'
        ? `from ${usd(p.priceUsd)}`
        : `${usd(p.priceUsd)}${p.payWhatYouWant ? ' or more' : ''}`;
  return `${what} for the shop, ${price}.`;
}

/** The numbers behind a release, for the small print under it: "Work 7, release 41". */
export function refLine(p: Offer & { id: number }): string {
  const release = `release ${p.id}`;
  return p.kind === 'work'
    ? `Work ${p.artifactId}, ${release}`
    : p.kind === 'bundle'
      ? `Works ${p.artifactIds.join(', ')}, ${release}`
      : `Release ${p.id}`;
}

/** What the keeper is told once an action went through. */
export function doneLine(what: 'release' | 'description' | 'ability', act: string): string {
  const words: Record<string, string> = {
    approve: 'Approved.',
    reject: what === 'description' ? 'Kept the old words.' : 'Declined.',
    decline: 'Declined.',
    listed: 'Marked as listed.',
    built: 'Marked as built.',
    retire: 'Switched off.',
  };
  return words[act] ?? 'Done.';
}

/** What went wrong, for the message bar. */
export const failureLine = (err: unknown) => `That didn't work: ${err instanceof Error ? err.message : String(err)}`;

/** A platform's proper name: bluesky → Bluesky. */
export const platformName = (p: string) =>
  ({ bluesky: 'Bluesky', mastodon: 'Mastodon', pinterest: 'Pinterest', github: 'GitHub', gumroad: 'Gumroad' })[p.toLowerCase()] ??
  p.charAt(0).toUpperCase() + p.slice(1);

/** A stored note as a sentence of its own: "listed on Gumroad" → "Listed on Gumroad." */
export const asSentence = (s: string) => {
  const t = s.trim();
  return t ? `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}` : '';
};

/** The last 24 hours of what it did, for the top of the desk's "What it has been doing" section. */
export function momentsLine(s: {
  moments: number;
  calls: number;
  failedCalls: number;
  topFailing: { name: string; failures: number } | null;
  costUsd: number;
}): string {
  if (!s.moments) return 'It did nothing in the last 24 hours.';
  const failed = s.failedCalls
    ? `${s.failedCalls} failed (${Math.round((100 * s.failedCalls) / Math.max(1, s.calls))}%)` +
      (s.topFailing ? `, most often ${s.topFailing.name} (${s.topFailing.failures === 1 ? 'once' : `${s.topFailing.failures} times`})` : '')
    : 'none failed';
  return `In the last 24 hours it woke ${count(s.moments, 'time', 'times')} and took ${count(s.calls, 'action', 'actions')}, ${failed}. Thinking cost ${smallUsd(s.costUsd)}.`;
}
