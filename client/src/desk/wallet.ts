// The wallet, the tip jar and the phone-alerts line. Pure: data in, HTML out.
import { usd } from '../desk-words';
import { SETUP_LINK } from './setup';
import { esc, status } from './format';
import type { Proposal, WalletInfo } from './types';

/** Whole days since the last top-up, or null if there has never been one. */
export const daysSinceSupport = (w: WalletInfo, now: number) => (w.lastSupport ? Math.floor((now - w.lastSupport.at) / 86400_000) : null);
/** A monthly top-up is due after 30 days, or if none was ever recorded. */
export const topUpDue = (w: WalletInfo, now: number) => {
  const days = daysSinceSupport(w, now);
  return days === null || days >= 30;
};

export function walletLine(w: WalletInfo, now: number): string {
  const days = daysSinceSupport(w, now);
  return (
    `Its wallet holds ${usd(w.balance)}. It spends about ${usd(w.status.burnPerDay)} a day, with a limit of ${usd(w.status.dailyCap)}, and earned ${usd(w.status.incomeLast7d)} this week. ` +
    `${w.lastSupport ? `Your last top-up was ${usd(w.lastSupport.amount)}, ${days === 0 ? 'today' : `${days} day${days === 1 ? '' : 's'} ago`}.` : 'No top-up is recorded yet.'}` +
    `${topUpDue(w, now) ? ' <span class="warn">A monthly top-up is due.</span>' : ''}`
  );
}

/** The tip jar that is open or on its way, if there is one. */
export const openTipJar = (all: Proposal[]) =>
  all.find((p) => p.kind === 'tip_jar' && ['pending', 'awaiting_listing', 'published', 'publishing'].includes(p.status));

export const tipJarLine = (open: Proposal | undefined): string =>
  open
    ? `Its tip jar, “${esc(open.title)}”, is ${esc(status(open.status))}.${open.url ? ` <a href="${esc(open.url)}" target="_blank" rel="noopener">Open it</a>.` : ''} Visitors see a Leave a tip button.`
    : 'No tip jar yet. Opening one creates a pay-what-you-want product on Gumroad, with a thank-you card from the island, and shows visitors a Leave a tip button.';

export const alertsLine = (enabled: boolean) => (enabled ? 'Phone alerts are on.' : `Phone alerts are off. ${SETUP_LINK}`);
