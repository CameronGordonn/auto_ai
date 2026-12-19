// The Studio: its works, what's for sale (also shown in the Support popover), and a shared work shown whole.
import { enableAudio, playScore } from '../music';
import { report } from '../ui/clicks';
import { $, esc, safeUrl, toast } from '../ui/dom';
import { host } from './host';
import { loadFollowLinks } from './pages';
import { forShown, forThisBeing, shownBeing } from './whose';
import { GALLERY_WALLS, MURMEL } from '../../../shared/beings';

interface WorkSummary {
  id: number;
  kind: 'art' | 'code' | 'writing' | 'music';
  source?: string;
  title: string;
  statement: string;
  status: string;
  exhibitSlot: number | null;
}

interface Listing {
  id: number;
  kind: 'work' | 'bundle' | 'membership' | 'tip_jar';
  channel: string;
  title: string;
  priceUsd: number | null;
  payWhatYouWant?: boolean;
  url: string | null;
  artifactId: number | null;
  artifactIds?: number[] | null;
}
let listings: Listing[] = [];
const priceText = (l: Listing) =>
  l.kind === 'tip_jar'
    ? 'any amount'
    : l.kind === 'membership'
      ? `$${l.priceUsd ?? '?'} a month`
      : l.payWhatYouWant
        ? `$${l.priceUsd ?? 0} or more`
        : `$${l.priceUsd ?? '?'}`;

/** What the shown being has for sale (#266: each its own), for the Support popover and the Studio's Buy links. */
export async function loadListings() {
  try {
    const got = await forThisBeing(async (id) => (await (await fetch(forShown('/api/releases', id))).json()) as Listing[]);
    if (!got) return;
    listings = got.value.filter((l) => l.channel === 'shop' && safeUrl(l.url));
  } catch {
    return;
  }
  const mine = shownBeing() === MURMEL;
  // Whose shop it is, in a class of its own: Murmel's updates rewrite every .being-name to Murmel's name.
  document.querySelectorAll('.shop-name').forEach((el) => (el.textContent = host.beingName()));
  // Murmel's Support is always there; another being's once it has something in its shop.
  $('support').hidden = !mine && !listings.length;
  const tip = listings.find((l) => l.kind === 'tip_jar');
  const support = listings.filter((l) => l.kind === 'membership');
  const things = listings.filter((l) => l.kind === 'work' || l.kind === 'bundle');
  const row = (l: Listing) =>
    `<li><a href="${esc(safeUrl(l.url)!)}" target="_blank" rel="noopener" data-click="buy:${l.id}">${esc(l.title)}</a><span class="price">${esc(priceText(l))}</span></li>`;
  const donate = $('donate') as HTMLAnchorElement;
  donate.hidden = !tip;
  if (tip) {
    donate.href = safeUrl(tip.url)!;
    donate.textContent = `Leave a tip${(tip.priceUsd ?? 0) > 1 ? ` of $${tip.priceUsd} or more` : ''}`;
  }
  $('support-list').innerHTML = [...support, ...things.slice(-8).reverse()].map(row).join('');
  const first = safeUrl(listings[0]?.url ?? null);
  $('shop-link').hidden = !first;
  if (first) ($('shop-link') as HTMLAnchorElement).href = new URL(first).origin;
  // Its own accounts, if it has any, and its own feed (#266).
  await loadFollowLinks();
  if (host.activeTab() === 'studio') refreshStudio();
}
const listingFor = (artifactId: number) => listings.find((l) => l.artifactId === artifactId || l.artifactIds?.includes(artifactId));
const buyLink = (id: number) => {
  const l = listingFor(id);
  return l
    ? ` <a class="buy" href="${esc(safeUrl(l.url)!)}" target="_blank" rel="noopener" data-click="buy:${l.id}">Buy it for ${esc(priceText(l))}</a>`
    : '';
};

/** Frames on each wall of The Gallery. */
const WALL_FRAMES = 3;

/**
 * Hang The Gallery (#266): every public being's works, each on its own wall (Murmel's the back wall), whichever page
 * is shown.
 */
export async function loadGallery() {
  let hung: Array<{ wall: number; slot: number; id: number }>;
  try {
    hung = await (await fetch('/api/gallery')).json();
  } catch {
    return;
  }
  const slots: Array<string | null> = Array(GALLERY_WALLS * WALL_FRAMES).fill(null);
  for (const h of hung)
    if (h.wall < GALLERY_WALLS && h.slot < WALL_FRAMES) slots[h.wall * WALL_FRAMES + h.slot] = `/api/artifacts/${h.id}/art.svg`;
  host.setExhibits(slots);
}

export async function loadStudio() {
  let works: WorkSummary[];
  try {
    // The studio of the being whose page is shown (#266); an answer for a being the visitor has left is dropped.
    const got = await forThisBeing(async (id) => (await (await fetch(forShown('/api/artifacts', id))).json()) as WorkSummary[]);
    if (!got) return;
    works = got.value;
  } catch {
    showToday([]);
    return;
  }
  if (shownBeing() === MURMEL) showToday(works);
  shownWorks = works;
  renderStudio(works);
}

/** The works last loaded, so opening a drawing redraws the list without asking the server again. */
let shownWorks: WorkSummary[] = [];
/** Drawings the visitor has opened (#381): shown full width with their statement, kept across studio refreshes. */
const openArt = new Set<number>();

function renderStudio(works: WorkSummary[]) {
  const featured = highlighted === null ? undefined : works.find((w) => w.id === highlighted);
  const rest = featured ? works.filter((w) => w !== featured) : works;
  if (featured?.kind === 'writing' && !openWriting.has(featured.id)) void openText(featured.id).then(() => refreshStudio()); // shared writing opens straight away
  const name = esc(host.beingName());
  $('studio').innerHTML = works.length
    ? (featured ? plate(featured) : '') +
      (featured && rest.length ? `<p class="rest-head">Everything else <span class="maker-name">${name}</span> has made</p>` : '') +
      `<div class="works">${rest
        .map((w) =>
          w.kind === 'art'
            ? artFigure(w)
            : `<div class="code-work ev" data-id="${w.id}" data-kind="${w.kind}" data-title="${esc(w.title)}"><b>${esc(w.title)}</b> <span class="status">${w.kind === 'writing' ? esc((w.source ?? 'writing').replace('_', ' ')) + ', ' : ''}${workStatus(w)}</span>${buyLink(w.id)}${shareButton()}<br>${esc(w.statement)}${w.kind === 'music' ? '<br><button class="play">Play</button>' : w.kind === 'writing' ? (openWriting.has(w.id) ? `<blockquote>${esc(openWriting.get(w.id)!)}</blockquote>` : '<br><button class="read">Read</button>') : ''}</div>`,
        )
        .join('')}</div>`
    : '<p class="ev">It has not made anything yet. Its drawings, writing and music appear here as soon as it makes them.</p>';
}

/** A drawing in the Studio grid. The picture is a button (#381): tapping it opens the drawing full width with its
 * statement as text, which phones can't otherwise see, and counts a look, as Play and Read do. */
export function artFigure(w: WorkSummary): string {
  const open = openArt.has(w.id);
  const statement = open && w.statement ? `<p class="statement">${esc(w.statement)}</p>` : '';
  return (
    `<figure data-id="${w.id}" data-title="${esc(w.title)}"${open ? ' class="open"' : ''}>` +
    `<button class="look" type="button" aria-expanded="${open}" title="${open ? 'Show it small again' : esc(w.statement || 'Look closer')}">` +
    `<img loading="lazy" alt="${esc(w.title)}" src="/api/artifacts/${w.id}/art.svg" /></button>` +
    `<figcaption>${esc(w.title)}<div class="status">${workStatus(w)}</div>${statement}${buyLink(w.id)}${shareButton()}</figcaption></figure>`
  );
}

/** Open or close a drawing in the grid. Returns the key to count, only when it opens. */
export function toggleArt(id: number): string | null {
  if (openArt.delete(id)) return null;
  openArt.add(id);
  return `work_open:${id}`;
}

/** The welcome card's "Newest on the island" line: its newest work (the list comes newest first), with a small picture
 * when it is a drawing. '' when there is no work yet. */
export function todayLine(works: WorkSummary[]): string {
  const w = works[0];
  if (!w) return '';
  const thumb = w.kind === 'art' ? `<img class="thumb" width="56" height="56" alt="" src="/api/artifacts/${w.id}/art.svg" />` : '';
  return `${thumb}<span><small>Newest on the island</small>${esc(workWord(w))}: <b>${esc(w.title)}</b></span>`;
}

function showToday(works: WorkSummary[]) {
  const el = document.getElementById('welcome-today');
  if (!el) return;
  el.innerHTML = todayLine(works);
  el.hidden = !works.length;
}

const WORK_WORDS: Record<string, string> = {
  poem: 'A poem',
  story: 'A story',
  letter: 'A letter',
  essay: 'An essay',
  lyrics: 'Lyrics',
  journal_zine: 'A zine',
};
/** "A poem", "A drawing", "Music": what a work is, to start a sentence. */
const workWord = (w: WorkSummary) =>
  w.kind === 'art' ? 'A drawing' : w.kind === 'music' ? 'Music' : w.kind === 'code' ? 'Code' : (WORK_WORDS[w.source ?? ''] ?? 'Writing');

/** A shared work, shown whole at the top of the Studio for whoever followed its link. */
function plate(w: WorkSummary): string {
  // Its maker's name, in its own class: Murmel's updates rewrite every .being-name on the page to Murmel's (#266).
  const name = esc(host.beingName());
  const body =
    w.kind === 'music'
      ? '<button class="play">Play</button>'
      : w.kind === 'writing'
        ? openWriting.has(w.id)
          ? `<blockquote>${esc(openWriting.get(w.id)!)}</blockquote>`
          : '<button class="read">Read</button>'
        : '';
  return (
    `<article class="plate" data-id="${w.id}" data-kind="${w.kind}" data-title="${esc(w.title)}">` +
    (w.kind === 'art' ? `<img alt="${esc(w.title)}" src="/api/artifacts/${w.id}/art.svg" />` : '') +
    `<h2>${esc(w.title)}</h2><p class="by">${workWord(w)} by <span class="maker-name">${name}</span>, ${workStatus(w)}.</p>` +
    (w.statement ? `<p class="statement">${esc(w.statement)}</p>` : '') +
    body +
    `<p class="plate-actions">${buyLink(w.id)}${shareButton()}</p></article>`
  );
}

/** Arrived through a work's share page (/work/<id>): that work is shown whole at the top of the Studio. */
const sharedMatch = location.pathname.match(/^\/work\/(\d{1,6})$/);
export const sharedWork: number | null = sharedMatch ? Number(sharedMatch[1]) : null;
/** The work shown whole, kept across studio refreshes. */
const highlighted: number | null = sharedWork;
const SHARE = ' <button class="share" title="Share a link to this work">share</button>';
/** Every being's works have a share page (/work/<id>), which opens on its maker's page (#266). */
const shareButton = () => SHARE;
/** Where a work stands, in plain words. */
function workStatus(w: WorkSummary): string {
  if (shownBeing() !== MURMEL && w.status === 'draft')
    return 'made on the island' + (w.exhibitSlot !== null ? ', on the gallery wall' : '');
  const s = listingFor(w.id)
    ? 'for sale'
    : ((
        { draft: 'not shared yet', proposed: 'waiting to be released', released: 'released', rejected: 'kept private' } as Record<
          string,
          string
        >
      )[w.status] ?? w.status);
  return esc(s) + (w.exhibitSlot !== null ? ', on the gallery wall' : '');
}

/** Writing the visitor has opened stays open when the studio list refreshes. */
const openWriting = new Map<number, string>();

$('studio').addEventListener('click', async (ev) => {
  const btn = (ev.target as HTMLElement).closest('button');
  const card = btn?.closest<HTMLElement>('[data-id]');
  if (!btn || !card) return;
  const id = card.dataset.id;
  if (btn.classList.contains('share')) return void shareWork(Number(id), card.dataset.title ?? '');
  if (btn.classList.contains('look')) {
    const key = toggleArt(Number(id));
    if (key) report(key);
    renderStudio(shownWorks);
    document.querySelector<HTMLElement>(`#studio [data-id="${id}"] .look`)?.focus(); // the redraw replaced the button
    return;
  }
  if (btn.classList.contains('play') || btn.classList.contains('read')) report(`work_open:${id}`);
  if (btn.classList.contains('play')) {
    await enableAudio();
    host.soundChanged();
    playScore(await (await fetch(`/api/artifacts/${id}/score`)).json());
  } else if (btn.classList.contains('read')) {
    const text = await openText(Number(id));
    const box = document.createElement('blockquote');
    box.textContent = text;
    btn.replaceWith(box);
  }
});

/** Fetch a piece of writing and keep it open across studio refreshes. */
async function openText(id: number): Promise<string> {
  const w = await (await fetch(`/api/artifacts/${id}/text`)).json();
  openWriting.set(id, w.text ?? '');
  return w.text ?? '';
}

async function shareWork(id: number, title: string) {
  const url = `${location.origin}/work/${id}?via=share`;
  try {
    if (navigator.share) return await navigator.share({ title, url });
    await navigator.clipboard.writeText(url);
    toast('Link copied. Anyone who opens it sees this work.');
  } catch (e) {
    if ((e as Error)?.name !== 'AbortError') toast(url); // no clipboard: show the link to copy by hand
  }
}

let studioTimer: ReturnType<typeof setTimeout> | undefined;
export function refreshStudio() {
  clearTimeout(studioTimer);
  studioTimer = setTimeout(loadStudio, 400);
}
