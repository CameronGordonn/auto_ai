// The wallet and its runway in words, for the island page. Pure, so it can be tested. The numbers come from the
// server (`/api/wallet`), so the page says the same as the being's own week in numbers.
import type { PublicRunway } from '../../shared/runway';

export interface WalletView {
  balance: number;
  spentToday: number;
  incomeLast7d: number;
  hibernating: boolean;
}

const usd = (n: number) => `$${n.toFixed(2)}`;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "April 8" from "2027-04-08". */
export function dayWords(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}` : day;
}

/** "about 4 days", "about 3 weeks", "about 2 months". */
export function spanWords(days: number): string {
  const n = (k: number, one: string) => `about ${k} ${one}${k === 1 ? '' : 's'}`;
  if (days < 14) return n(Math.max(1, days), 'day');
  if (days < 60) return n(Math.round(days / 7), 'week');
  return n(Math.round(days / 30), 'month');
}

/**
 * The wallet, then one line on how long its thinking lasts and what a gift would do. `name` is the being's name;
 * `supportUrl` must already be a safe https link (or null). Support clicks are counted as `donate` (counts only).
 */
export function walletHtml(w: WalletView, r: PublicRunway | undefined, name: string): string {
  const who = `<span class="being-name">${esc(name)}</span>`;
  const support = r?.supportUrl
    ? ` <a href="${esc(r.supportUrl)}" target="_blank" rel="noopener" data-click="donate">Support ${who} →</a>`
    : '';
  const held =
    `<p title="Real money. Every thought costs a little.">Its wallet holds ${usd(w.balance)}${w.hibernating ? ', not enough to think, so it is hibernating' : ''}. ` +
    `It spent ${usd(w.spentToday)} today and earned ${usd(w.incomeLast7d)} this week.` +
    (w.incomeLast7d <= 0 && !r?.selfSufficient ? ' Nothing has sold this week; for now the keeper tops it up.' : '') +
    `</p>`;
  let line = '';
  if (w.hibernating) {
    line = support ? `A gift of $3 would let ${who} think again.${support}` : '';
  } else if (r?.selfSufficient) {
    line = `${who}'s earnings cover its thinking right now. Thank you to everyone who bought something or chipped in.${support}`;
  } else if (r?.days != null && r.untilDay) {
    const gift = r.gift && support ? ` A $${r.gift.usd} gift keeps ${who} thinking for ${spanWords(r.gift.days)} more.` : '';
    line = `<strong>About ${r.days} day${r.days === 1 ? '' : 's'} of thought left</strong> (until around ${esc(dayWords(r.untilDay))}).${gift}${support}`;
  }
  return held + (line ? `<p class="runway">${line}</p>` : '');
}
