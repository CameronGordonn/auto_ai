// The panel's pages other than the Studio: the wallet, the journal with its day digest and projects, posts and follow
// links, abilities and the charter, and beliefs. Each fetches a public route and renders it.
import type { PublicRunway } from '../../../shared/runway';
import { walletHtml, type WalletView } from '../runway-words';
import { $, esc, fmtTime, safeUrl } from '../ui/dom';
import { host } from './host';
import { forShown, forThisBeing, hasTab, setHasAccounts, shownBeing } from './whose';
import { MURMEL, type BeingId } from '../../../shared/beings';

export async function loadWallet() {
  try {
    const got = await forThisBeing(
      async (id) => (await (await fetch(forShown('/api/wallet', id))).json()) as { status: WalletView; runway?: PublicRunway },
    );
    if (!got) return;
    const { status, runway } = got.value;
    // The server's runway, so the page and the being's own numbers can't disagree. Links are checked again here.
    const r = runway ? { ...runway, supportUrl: safeUrl(runway.supportUrl ?? '') ?? null } : undefined;
    $('wallet').innerHTML = walletHtml(status, r, host.beingName());
  } catch {
    /* server restarting */
  }
}

interface DigestView {
  day: string;
  sentences: string[];
  quote: string | null;
  today: boolean;
  prev: string;
  next: string | null;
}
let digestDay: string | null = null; // null = today

/** "Today on the island": a short summary of a being's day (#266: each its own), built from its records. */
async function digestCard(id: BeingId): Promise<string> {
  try {
    const r = await fetch(forShown(`/api/digest${digestDay ? `?day=${encodeURIComponent(digestDay)}` : ''}`, id));
    if (!r.ok) return '';
    const d: DigestView = await r.json();
    const label = d.today
      ? 'Today on the island'
      : new Date(`${d.day}T12:00:00`).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
    return `<div class="digest"><div class="digest-head"><button type="button" data-day="${esc(d.prev)}" title="Day before">‹</button><b>${esc(label)}</b>${d.next ? `<button type="button" data-day="${esc(d.next)}" title="Next day">›</button>` : '<span></span>'}</div>${d.sentences.map((s) => `<p>${esc(s)}</p>`).join('')}${d.quote ? `<blockquote>${esc(d.quote)}</blockquote>` : ''}</div>`;
  } catch {
    return '';
  }
}

interface ProjectView {
  id: number;
  title: string;
  steps: Array<{ text: string; done: boolean }>;
  status: 'open' | 'finished' | 'set_aside';
}

/** Its projects (#192): what it has open, then the last few it finished or set aside, with their progress. */
async function projectsCard(id = shownBeing()): Promise<string> {
  try {
    const r = await fetch(forShown('/api/projects', id));
    if (!r.ok) return '';
    const all: ProjectView[] = await r.json();
    const shown = [...all.filter((p) => p.status === 'open'), ...all.filter((p) => p.status !== 'open').slice(0, 3)];
    if (!shown.length) return '';
    const one = (p: ProjectView) => {
      const done = p.steps.filter((s) => s.done).length;
      const state =
        p.status === 'finished'
          ? 'finished'
          : p.status === 'set_aside'
            ? `set aside after ${done} of ${p.steps.length} steps`
            : `${done} of ${p.steps.length} steps done`;
      const steps = p.steps.map((s) => `<li class="${s.done ? 'done' : ''}">${esc(s.text)}</li>`).join('');
      return `<details class="project"><summary><b>${esc(p.title)}</b> <span class="ev">${esc(state)}</span></summary><ol>${steps}</ol></details>`;
    };
    return `<div class="projects"><div class="projects-head">Projects</div>${shown.map(one).join('')}</div>`;
  } catch {
    return '';
  }
}

export async function loadJournal() {
  const got = await forThisBeing((id) =>
    Promise.all([
      fetch(forShown('/api/journal', id)).then((r) => r.json() as Promise<Array<{ at: number; text: string }>>),
      // The day's summary and the journal's own page are Murmel's (#264).
      digestCard(id),
      projectsCard(id),
    ]),
  );
  if (!got) return;
  const [entries, card, projects] = got.value;
  // Every being's journal has its own page and feed (#266).
  const onePage = `<p class="journal-page"><a href="${esc(forShown('/journal'))}" target="_blank" rel="noopener">Read the whole journal on one page</a> · <a href="${esc(forShown('/feed.xml'))}" target="_blank" rel="noopener" title="Its journal as an RSS feed">RSS</a></p>`;
  $('journal').innerHTML =
    card +
    projects +
    onePage +
    (entries.length
      ? entries
          .reverse()
          .map((e) => `<div class="entry"><time>${new Date(e.at).toLocaleString()}</time>${esc(e.text)}</div>`)
          .join('')
      : '<p class="ev">Nothing written yet. It writes in its journal when it stops to look back on its day.</p>');
}
$('journal').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('.digest-head button[data-day]') as HTMLButtonElement | null;
  if (!b) return;
  const today = new Date();
  const t = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  digestDay = b.dataset.day === t ? null : b.dataset.day!;
  void loadJournal();
});

interface SocialPost {
  at: number;
  text: string;
  artifactId: number | null;
  links: Array<{ platform: string; url: string }>;
}

/** The shown being's own social accounts and posts (#266): follow links (Support popover, welcome card) and Posts. */
export async function loadFollowLinks() {
  let accounts: Array<{ platform: string; handle: string; url: string }>;
  let posts: SocialPost[];
  const id = shownBeing();
  try {
    const got = await forThisBeing(async (who) => (await fetch(forShown('/api/social', who))).json());
    if (!got) return;
    accounts = got.value.accounts ?? [];
    posts = got.value.posts ?? [];
  } catch {
    return;
  }
  // Another being's page gets its Posts tab once it has accounts.
  setHasAccounts(id, accounts.length > 0);
  const postsTab = document.querySelector<HTMLButtonElement>('#tabs button[data-tab="posts"]');
  if (postsTab) postsTab.hidden = !hasTab('posts');
  const rss = esc(forShown('/feed.xml', id));
  const links = accounts.filter((a) => safeUrl(a.url));
  const anchors = (cls = '') =>
    links
      .map(
        (a) =>
          `<a${cls ? ` class="${cls}"` : ''} href="${esc(safeUrl(a.url)!)}" target="_blank" rel="noopener me" title="@${esc(a.handle)}">${esc(a.platform)}</a>`,
      )
      .join(cls ? ' ' : ', ');
  const name = host.beingName();
  $('follow-links').hidden = false;
  $('follow-links').innerHTML =
    `Follow it ${links.length ? `on ${anchors()}, or ` : ''}by <a href="${rss}" target="_blank" rel="noopener">RSS</a>.`;
  // The Follow button in the panel header: its accounts and the feed. With no accounts it stays away (the feed is
  // still in the Support popover and the Posts tab).
  $('follow').hidden = !links.length;
  $('follow-list').innerHTML =
    links
      .map(
        (a) =>
          `<li><a href="${esc(safeUrl(a.url)!)}" target="_blank" rel="noopener me">${esc(a.platform)}<small>@${esc(a.handle)}</small></a></li>`,
      )
      .join('') + `<li><a href="${rss}" target="_blank" rel="noopener">RSS<small>journal, works and posts</small></a></li>`;
  // The welcome card is the island's, and speaks of Murmel.
  if (id === MURMEL) {
    $('welcome-follow').hidden = false;
    $('welcome-follow').innerHTML =
      `Follow ${esc(name)}: ${links.length ? `${anchors()}, or ` : ''}<a href="${rss}" target="_blank" rel="noopener">RSS</a>`;
  }
  const when = (at: number) => `${new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' })} ${fmtTime(at)}`;
  $('posts').innerHTML =
    `<div class="follow-row">${links.length ? `Follow ${esc(name)} ${anchors('follow-btn')}` : ''}<a class="follow-btn" href="${rss}" target="_blank" rel="noopener" title="Journal, works and posts as an RSS feed">RSS</a></div>` +
    (posts.length
      ? posts
          .map(
            (p) =>
              `<div class="ev social-post"><time>${when(p.at)}</time>${esc(p.text)}` +
              (p.artifactId !== null ? `<img class="post-art" loading="lazy" alt="" src="/api/artifacts/${p.artifactId}/art.svg" />` : '') +
              `<div class="post-links">${p.links
                .filter((l) => safeUrl(l.url))
                .map((l) => `<a href="${esc(safeUrl(l.url)!)}" target="_blank" rel="noopener">on ${esc(l.platform)}</a>`)
                .join(', ')}</div></div>`,
          )
          .join('')
      : `<p class="ev">${links.length ? 'Nothing posted yet.' : 'It has no social accounts yet.'}</p>`);
  // A work that isn't art has no picture: drop the empty image.
  $('posts')
    .querySelectorAll<HTMLImageElement>('img.post-art')
    .forEach((img) => img.addEventListener('error', () => img.remove(), { once: true }));
}

export async function loadAbilities() {
  try {
    // Its own abilities (#266); the charter is every being's.
    const got = await forThisBeing((id) =>
      Promise.all([fetch('/api/charter').then((r) => r.json()), fetch(forShown('/api/abilities', id)).then((r) => r.json())]),
    );
    if (!got) return;
    const [{ charter }, list] = got.value;
    const rows = (
      list as Array<{ name: string; kind: string; description: string; why: string; status: string; note: string; uses: number }>
    )
      .map(
        (a) =>
          `<div class="ability ev"><b>${esc(a.name)}</b> <span class="status">${esc(a.kind)}, ${esc(a.status)}${a.kind === 'ritual' ? `, used ${a.uses} time${a.uses === 1 ? '' : 's'}` : ''}</span><br>${esc(a.description)}<br><em>Why: ${esc(a.why)}</em>${a.note ? `<br>Keeper: ${esc(a.note)}` : ''}</div>`,
      )
      .join('');
    $('abilities').innerHTML =
      `<p class="hint">Abilities it chose for itself. Rituals combine things it can already do; requests ask for something new to be built.</p>${rows || '<p class="ev">It has not asked for anything yet.</p>'}<details><summary>Its charter</summary><pre class="charter">${esc(charter)}</pre></details>`;
  } catch {
    /* server restarting */
  }
}

export async function loadBeliefs() {
  const got = await forThisBeing(async (id) => ((await (await fetch(forShown('/api/mind', id))).json()) as { beliefs: string[] }).beliefs);
  if (!got) return;
  const beliefs = got.value;
  $('beliefs').innerHTML = beliefs.length
    ? `<ul>${beliefs.map((b: string) => `<li>${esc(b)}</li>`).join('')}</ul>`
    : '<p class="ev">It has not reflected yet. Beliefs appear once it has looked back on a few days.</p>';
}
