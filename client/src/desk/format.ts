// Small pure helpers every part of the keeper's desk shares: escaping, dates and status words.

/** Escape text for HTML. Everything the being or a visitor wrote goes through this before it reaches the page. */
export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** A date the way a person writes it: 18 Nov, 6:51 pm. */
export const when = (at: number) => new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

const STATUS_WORDS: Record<string, string> = {
  pending: 'waiting for you',
  accepted: 'accepted, to be built',
  awaiting_listing: 'approved, to be listed',
  applied: 'live in the store',
  rejected: 'declined',
  declined: 'declined',
  active: 'in use',
  retired: 'switched off',
};
/** A stored status in plain words. */
export const status = (s: string) => STATUS_WORDS[s] ?? s.replace(/_/g, ' ');

type Being = { being?: string; beingName?: string };
/** "Ilo: " before another being's proposal or ability; Murmel's read as before. */
export const whoseName = (r: Being) => (r.being && r.being !== 'murmel' ? `${esc(r.beingName ?? r.being)}: ` : '');
/** "Ilo:" in bold before another being's post or mention (#266); Murmel's read as before. */
export const whoseLine = (r: Being) => (r.being && r.being !== 'murmel' ? `<strong>${esc(r.beingName ?? r.being)}:</strong> ` : '');
