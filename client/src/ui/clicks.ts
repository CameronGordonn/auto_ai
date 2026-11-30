// Anonymous counting: a click, or an arrival by a tagged link, is reported per day, never who.
import { isViaSource } from '../../../shared/via';

/** This browser has signed in to the keeper's desk: its visits and clicks aren't counted. */
export const KEEPER_DEVICE = (() => {
  try {
    return localStorage.getItem('keeper') === '1';
  } catch {
    return false;
  }
})();

/** Count a click on the server (per day, never who). Never blocks the click. */
export function report(key: string) {
  if (KEEPER_DEVICE) return;
  try {
    navigator.sendBeacon?.(`/api/click?k=${encodeURIComponent(key)}`);
  } catch {
    /* counting is best-effort */
  }
}
document.addEventListener('click', (e) => {
  const a = (e.target as HTMLElement).closest<HTMLElement>('[data-click]');
  if (a?.dataset.click) report(a.dataset.click);
});

// Arrived by a tagged link (?via=bluesky, hn, launch… see shared/via.ts): count it once, then tidy the address
// so a reload or a copied link doesn't count again. Counted here, not on the server, so link-preview bots don't count.
{
  const params = new URLSearchParams(location.search);
  const via = params.get('via');
  if (via) {
    if (isViaSource(via)) report(`via:${via}`);
    params.delete('via');
    const rest = params.toString();
    history.replaceState(null, '', location.pathname + (rest ? `?${rest}` : '') + location.hash);
  }
}
