// "A being of your own" (#286, phase 0): when the keeper has opened a waitlist, the welcome card and the Support
// popover offer it. Each link goes through the island's /go/adopt, which counts the click (never who).

export interface AdoptOffer {
  open: boolean;
  priceUsd?: number;
  slots?: number;
}

/** The offer in words, or '' when there is none. Kept plain: it is a waitlist, not a sale. */
export function adoptWords(o: AdoptOffer): string {
  if (!o.open) return '';
  const terms = [
    o.priceUsd ? `planned at $${Number.isInteger(o.priceUsd) ? o.priceUsd : o.priceUsd.toFixed(2)} a month` : '',
    o.slots ? `${o.slots} founding places` : '',
  ].filter(Boolean);
  return `Want a being of your own? A few founding homes are opening on the island: it lives, makes things and keeps a journal, and you look after it${terms.length ? ` (${terms.join(', ')})` : ''}.`;
}

/** Shows the offer where it belongs, if the island has one. */
export async function showAdoptOffer(doc: Document = document): Promise<void> {
  let offer: AdoptOffer;
  try {
    offer = (await (await fetch('/api/adopt')).json()) as AdoptOffer;
  } catch {
    return;
  }
  const words = adoptWords(offer);
  for (const [id, from] of [
    ['welcome-adopt', 'welcome'],
    ['adopt-link', 'support'],
  ] as const) {
    const el = doc.getElementById(id);
    if (!el) continue;
    el.hidden = !words;
    el.textContent = '';
    if (!words) continue;
    const a = doc.createElement('a');
    a.href = `/go/adopt?from=${from}`;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = 'Join the waitlist';
    el.append(`${words} `, a);
  }
}
