// The keeper's desk: review the being's release proposals and record income.
import { asSentence, count, listing, momentsLine, offerLine, platformName, smallUsd, usd, waitingLine } from './desk-words';
interface Proposal {
  id: number;
  at: number;
  artifactId: number;
  channel: 'github' | 'shop';
  title: string;
  description: string;
  priceUsd: number;
  status: string;
  note: string;
  url: string | null;
  kind: 'work' | 'bundle' | 'membership' | 'tip_jar';
  artifactIds: number[];
  payWhatYouWant: boolean;
  /** Which being proposed it (#266), and its name. */
  being?: string;
  beingName?: string;
}
/** New words for a live listing (#279), with the words it would replace. */
interface DescriptionChange {
  id: number;
  at: number;
  listingId: number;
  title: string;
  before: string;
  after: string;
  status: string;
  note: string;
  being?: string;
  beingName?: string;
}
/** "Ilo: " before another being's proposal; Murmel's read as before. */
const whoseProposal = (p: Proposal) => (p.being && p.being !== 'murmel' ? `${esc(p.beingName ?? p.being)}: ` : '');

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** A date the way a person writes it: 18 Nov, 6:51 pm. */
const when = (at: number) => new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

const STATUS_WORDS: Record<string, string> = {
  pending: 'waiting for you',
  accepted: 'accepted, to be built',
  awaiting_listing: 'approved, to be listed',
  applied: 'live in the store',
  rejected: 'declined',
  declined: 'declined',
};
const status = (s: string) => STATUS_WORDS[s] ?? s.replace(/_/g, ' ');

let token = '';
try {
  token = sessionStorage.getItem('adminToken') ?? '';
} catch {
  /* storage blocked */
}

/** Signed in: from now on the island doesn't count this browser's visits or clicks (see client/src/main.ts). */
function markKeeperDevice() {
  try {
    localStorage.setItem('keeper', '1');
  } catch {
    /* storage blocked */
  }
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data as T;
}

async function preview(p: Proposal): Promise<string> {
  if (p.kind === 'membership' || p.kind === 'tip_jar') {
    return `<p class="offer">${p.kind === 'membership' ? `A monthly gift of ${usd(p.priceUsd)}` : `A one-off gift, from ${usd(p.priceUsd)}`}. No files: supporters get only thanks, and the gateway adds a note that it is not an investment.</p>`;
  }
  if (p.kind === 'bundle') {
    const thumbs = await Promise.all(
      p.artifactIds.map(async (id) => {
        const t = await fetch(`/api/artifacts/${id}/text`);
        if (t.ok) return `<div class="text-thumb">${esc((await t.json()).title)}</div>`;
        return `<img src="/api/artifacts/${id}/art.svg" alt="" />`;
      }),
    );
    return `<div class="thumbs">${thumbs.join('')}</div>`;
  }
  return workPreview(p.artifactId);
}

async function workPreview(artifactId: number): Promise<string> {
  // Art previews the image; code shows the files; writing shows the text; music summarizes the score.
  const p = { artifactId };
  const files = await fetch(`/api/artifacts/${p.artifactId}/files`);
  if (files.ok) {
    const list: Array<{ path: string; content: string }> = await files.json();
    return `<div class="files">${list.map((f) => `<div class="file">${esc(f.path)}</div><pre>${esc(f.content.slice(0, 2000))}</pre>`).join('')}</div>`;
  }
  const text = await fetch(`/api/artifacts/${p.artifactId}/text`);
  if (text.ok) {
    const w: { form: string; text: string } = await text.json();
    return `<pre>${esc(w.form)}\n\n${esc(w.text.slice(0, 4000))}</pre>`;
  }
  const score = await fetch(`/api/artifacts/${p.artifactId}/score`);
  if (score.ok) {
    const sc: { instrument: string; tempo: number; notes: unknown[] } = await score.json();
    return `<p class="offer">Music for ${esc(sc.instrument)} at ${sc.tempo} beats a minute, ${sc.notes.length} notes.</p>`;
  }
  return `<img src="/api/artifacts/${p.artifactId}/art.svg" alt="" />`;
}

interface Ability {
  id: number;
  at: number;
  name: string;
  kind: 'ritual' | 'request';
  description: string;
  why: string;
  steps: Array<{ tool: string; input: Record<string, unknown> }>;
  status: string;
  note: string;
  uses: number;
  /** Which being asked (#266), and its name. */
  being?: string;
  beingName?: string;
}

function abilityCard(a: Ability): string {
  const buttons =
    a.status === 'pending'
      ? `<button class="go" data-ability="approve">${a.kind === 'ritual' ? 'Approve' : 'Accept (will build)'}</button><button data-ability="decline">Decline</button>`
      : a.status === 'accepted'
        ? `<button class="go" data-ability="built">Mark built</button><button data-ability="decline">Decline</button>`
        : a.status === 'active'
          ? `<button data-ability="retire">Retire</button>`
          : '';
  const steps =
    a.kind === 'ritual' ? `<pre>${a.steps.map((s, i) => `${i + 1}. ${esc(s.tool)} ${esc(JSON.stringify(s.input))}`).join('\n')}</pre>` : '';
  const uses = a.kind === 'ritual' ? `, used ${a.uses === 1 ? 'once' : `${a.uses} times`}` : '';
  return `<div class="item plain" data-ability-id="${a.id}">
    <div>
      <h3>${a.being && a.being !== 'murmel' ? `${esc(a.beingName ?? a.being)}: ` : ''}${esc(a.name)}</h3>
      <p class="meta">A ${a.kind}, ${esc(status(a.status))}${uses}. Asked ${when(a.at)}.</p>
      <div class="desc">${esc(a.description)}\n<span class="why">Why: ${esc(a.why)}</span>${a.note ? `\nYour note: ${esc(a.note)}` : ''}</div>
      ${steps}
      ${buttons ? `<div class="row"><input class="note" placeholder="Note to the being (optional)" />${buttons}</div>` : ''}
    </div>
  </div>`;
}

async function card(p: Proposal, actions: string): Promise<string> {
  return `<div class="item card" data-id="${p.id}">
    <div>${await preview(p)}</div>
    <div>
      <h3>${whoseProposal(p)}${esc(p.title)}</h3>
      <p class="meta">${offerLine(p)} Proposed ${when(p.at)}, proposal ${p.id}.</p>
      <div class="desc">${esc(p.description)}</div>
      ${actions}
    </div>
  </div>`;
}

/** One proposed description, old and new side by side; buttons only while it waits. */
function descriptionCard(c: DescriptionChange): string {
  const who = c.being && c.being !== 'murmel' ? `${esc(c.beingName ?? c.being)}: ` : '';
  const decided = c.status === 'pending' ? '' : ` ${esc(status(c.status))}.${c.note ? ` ${esc(asSentence(c.note))}` : ''}`;
  return `<div class="item plain" data-description-id="${c.id}">
    <div>
      <h3>${who}${esc(c.title)}</h3>
      <p class="meta">Listing ${c.listingId}. Proposed ${when(c.at)}, change ${c.id}.${decided}</p>
      <div class="before-after"><div><p class="meta">Now</p><div class="desc">${esc(c.before)}</div></div><div><p class="meta">Proposed</p><div class="desc">${esc(c.after)}</div></div></div>
      ${c.status === 'pending' ? `<div class="row"><input class="note" placeholder="Note to the being (optional)" /><button class="go" data-describe="approve">Approve and update the store</button><button data-describe="reject">Keep the old words</button></div>` : ''}
    </div>
  </div>`;
}

async function render() {
  const all = await api<Proposal[]>('/api/admin/proposals');
  const descriptions = await api<DescriptionChange[]>('/api/admin/descriptions');
  const words = descriptions.filter((c) => c.status === 'pending');
  const decidedWords = descriptions.filter((c) => c.status !== 'pending');
  $('descriptions-section').hidden = !descriptions.length;
  $('descriptions').innerHTML =
    (words.length ? words.map(descriptionCard).join('') : '<p class="meta">No new words to review.</p>') +
    (decidedWords.length
      ? `<details><summary>Show ${count(decidedWords.length, 'decided description', 'decided descriptions')}</summary>${decidedWords.map(descriptionCard).join('')}</details>`
      : '');
  $('login').hidden = true;
  $('desk').hidden = false;
  const pending = all.filter((p) => p.status === 'pending');
  const listing = all.filter((p) => p.status === 'awaiting_listing');
  $('pending').innerHTML = pending.length
    ? (
        await Promise.all(
          pending.map((p) =>
            card(
              p,
              `<div class="row"><input class="note" placeholder="Note to the being (optional)" /><button class="go" data-act="approve">Approve</button><button data-act="reject">Decline</button></div>`,
            ),
          ),
        )
      ).join('')
    : '<p class="meta">Nothing to review.</p>';
  $('listing').innerHTML = listing.length
    ? (
        await Promise.all(
          listing.map((p) =>
            card(
              p,
              `<p class="meta">${esc(asSentence(p.note))}</p><div class="row">${(p.kind === 'work' ? [p.artifactId] : p.kind === 'bundle' ? p.artifactIds : []).map((id) => `<a href="/api/artifacts/${id}/art.png" download="work-${id}.png">Picture of work ${id}</a> <a href="/api/artifacts/${id}/text" target="_blank" rel="noopener">Text of work ${id}</a>`).join(' ')}<input class="url" placeholder="https://… listing URL" /><input class="product" placeholder="Gumroad product id (to match sales)" /><button class="go" data-act="listed">Mark listed</button></div>`,
            ),
          ),
        )
      ).join('')
    : '<p class="meta">Nothing to list.</p>';
  const abilities = await api<Ability[]>('/api/admin/abilities');
  const open = abilities.filter((a) => ['pending', 'accepted'].includes(a.status));
  const rest = abilities.filter((a) => !['pending', 'accepted'].includes(a.status));
  $('abilities').innerHTML =
    (open.length ? open.map(abilityCard).join('') : '<p class="meta">No requests waiting.</p>') +
    (rest.length
      ? `<details><summary>Show ${count(rest.length, 'decided ability', 'decided abilities')}</summary>${rest.map(abilityCard).join('')}</details>`
      : '');
  const topUpDue = await renderWallet(all);
  $('waiting').textContent = waitingLine({
    review: pending.length,
    descriptions: words.length,
    listings: listing.length,
    abilities: open.filter((a) => a.status === 'pending').length,
    topUpDue,
  });
  await renderSocial();
  await renderMentions();
  await renderChats();
  await renderAlerts();
  await renderNeighbour();
  await renderMoments();
  $('history').innerHTML =
    all
      .filter((p) => !['pending', 'awaiting_listing'].includes(p.status))
      .map(
        (p) =>
          `<p>${whoseProposal(p)}${esc(p.title)}, proposal ${p.id}: ${esc(status(p.status))}.${p.note ? ` ${esc(asSentence(p.note))}` : ''}${p.url ? ` <a href="${esc(p.url)}" rel="noopener" target="_blank">See the listing</a>` : ''}</p>`,
      )
      .join('') || '<p class="meta">Nothing decided yet.</p>';
}

document.addEventListener('click', async (e) => {
  const describeBtn = (e.target as HTMLElement).closest('button[data-describe]') as HTMLButtonElement | null;
  if (describeBtn) {
    const el = describeBtn.closest('[data-description-id]') as HTMLElement;
    describeBtn.disabled = true;
    try {
      await api(`/api/admin/descriptions/${el.dataset.descriptionId}/${describeBtn.dataset.describe}`, {
        note: (el.querySelector('.note') as HTMLInputElement)?.value ?? '',
      });
      await render();
    } catch (err) {
      alert((err as Error).message);
      describeBtn.disabled = false;
    }
    return;
  }
  const abilityBtn = (e.target as HTMLElement).closest('button[data-ability]') as HTMLButtonElement | null;
  if (abilityBtn) {
    const el = abilityBtn.closest('[data-ability-id]') as HTMLElement;
    abilityBtn.disabled = true;
    try {
      await api(`/api/admin/abilities/${el.dataset.abilityId}/${abilityBtn.dataset.ability}`, {
        note: (el.querySelector('.note') as HTMLInputElement)?.value ?? '',
      });
      await render();
    } catch (err) {
      alert((err as Error).message);
      abilityBtn.disabled = false;
    }
    return;
  }
  const btn = (e.target as HTMLElement).closest('button[data-act]') as HTMLButtonElement | null;
  if (!btn) return;
  const cardEl = btn.closest('.card') as HTMLElement;
  const id = cardEl.dataset.id;
  const act = btn.dataset.act!;
  btn.disabled = true;
  try {
    if (act === 'listed')
      await api(`/api/admin/proposals/${id}/listed`, {
        url: (cardEl.querySelector('.url') as HTMLInputElement).value,
        product_id: (cardEl.querySelector('.product') as HTMLInputElement).value,
      });
    else await api(`/api/admin/proposals/${id}/${act}`, { note: (cardEl.querySelector('.note') as HTMLInputElement)?.value ?? '' });
    await render();
  } catch (err) {
    alert((err as Error).message);
    btn.disabled = false;
  }
});

$('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  token = ($('token') as HTMLInputElement).value;
  try {
    sessionStorage.setItem('adminToken', token);
  } catch {
    /* storage blocked */
  }
  try {
    await render();
    markKeeperDevice();
  } catch (err) {
    alert((err as Error).message);
  }
});

$('credit').addEventListener('submit', async (e) => {
  e.preventDefault();
  const amount = Number(($('amount') as HTMLInputElement).value);
  const kind = ($('credit-kind') as HTMLSelectElement).value;
  if (!confirm(`Add $${amount.toFixed(2)} to its wallet as ${kind === 'support' ? 'monthly support' : 'income'}?`)) return;
  try {
    const r = await api<{ balance: number }>('/api/admin/credit', { amount, kind, note: ($('note') as HTMLInputElement).value });
    alert(`Wallet balance is now $${r.balance.toFixed(2)}`);
    ($('amount') as HTMLInputElement).value = '';
    ($('note') as HTMLInputElement).value = '';
    await render();
  } catch (err) {
    alert((err as Error).message);
  }
});

interface WalletInfo {
  balance: number;
  lastSupport: { at: number; amount: number } | null;
  status: { spentToday: number; dailyCap: number; burnPerDay: number; incomeLast7d: number };
}

async function renderWallet(all: Proposal[]): Promise<boolean> {
  const w = await api<WalletInfo>('/api/admin/wallet');
  const days = w.lastSupport ? Math.floor((Date.now() - w.lastSupport.at) / 86400_000) : null;
  const due = days === null || days >= 30;
  $('wallet-line').innerHTML =
    `Its wallet holds ${usd(w.balance)}. It spends about ${usd(w.status.burnPerDay)} a day, with a limit of ${usd(w.status.dailyCap)}, and earned ${usd(w.status.incomeLast7d)} this week. ` +
    `${w.lastSupport ? `Your last top-up was ${usd(w.lastSupport.amount)}, ${days === 0 ? 'today' : `${days} day${days === 1 ? '' : 's'} ago`}.` : 'No top-up is recorded yet.'}` +
    `${due ? ' <span class="warn">A monthly top-up is due.</span>' : ''}`;
  const open = all.find((p) => p.kind === 'tip_jar' && ['pending', 'awaiting_listing', 'published', 'publishing'].includes(p.status));
  $('tipjar-state').innerHTML = open
    ? `Its tip jar, “${esc(open.title)}”, is ${esc(status(open.status))}.${open.url ? ` <a href="${esc(open.url)}" target="_blank" rel="noopener">Open it</a>.` : ''} Visitors see a Leave a tip button.`
    : 'No tip jar yet. Opening one creates a pay-what-you-want product on Gumroad, with a thank-you card from the island, and shows visitors a Leave a tip button.';
  $('tipjar').hidden = !!open;
  return due;
}

$('tell').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api<{ woke: boolean }>('/api/admin/tell', {
      text: ($('tell-text') as HTMLInputElement).value,
      wake: ($('tell-wake') as HTMLInputElement).checked,
    });
    alert(r.woke ? 'Sent. It is waking up to hear it.' : 'Sent.');
    ($('tell-text') as HTMLInputElement).value = '';
  } catch (err) {
    alert((err as Error).message);
  }
});

interface NeighbourInfo {
  born: boolean;
  enabled: boolean;
  public?: boolean;
  body?: { identity: { name: string; selfDescription: string }; mode: string; locationId: string };
  wallet?: { balance: number; spentToday: number; dailyCap: number } | null;
  journal?: Array<{ at: number; text: string }>;
  works?: Array<{ id: number; kind: string; title: string }>;
}

/** The neighbour (#187), whether or not visitors can see it. */
async function renderNeighbour() {
  const n = await api<NeighbourInfo>('/api/admin/neighbour');
  $('neighbour-section').hidden = !n.enabled && !n.born;
  const who = n.body?.identity.name || 'The neighbour';
  const where = n.public ? 'visible on the island' : 'shown only to you';
  $('neighbour-line').innerHTML = !n.born
    ? `${n.enabled ? 'Not born yet: it chooses its name and body in its first moment.' : 'Switched off and never born.'}`
    : `${esc(who)} is ${esc(n.body?.mode ?? '')} at ${esc(n.body?.locationId ?? '')}, ${where}${n.enabled ? '' : ' (switched off)'}. ` +
      (n.wallet
        ? `Its wallet holds ${usd(n.wallet.balance)}; today ${usd(n.wallet.spentToday)} of its ${usd(n.wallet.dailyCap)} limit. `
        : '') +
      `${n.works?.length ?? 0} works in its studio${n.works?.length ? `, latest “${esc(n.works[0].title)}”` : ''}.`;
  $('neighbour-journal').innerHTML = (n.journal ?? [])
    .slice(0, 5)
    .map((j) => `<p>${esc(new Date(j.at).toLocaleString())}: ${esc(j.text)}</p>`)
    .join('');
  $('neighbour-credit').hidden = !n.enabled;
}

$('neighbour-credit').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const amount = Number(($('neighbour-amount') as HTMLInputElement).value);
    await api('/api/admin/credit?being=neighbour', { amount });
    ($('neighbour-amount') as HTMLInputElement).value = '';
    await renderNeighbour();
  } catch (err) {
    alert((err as Error).message);
  }
});

async function renderAlerts() {
  const r = await api<{ enabled: boolean }>('/api/admin/alerts');
  $('alerts-state').textContent = r.enabled ? 'Phone alerts: on (ntfy).' : 'Phone alerts: off. Set NTFY_TOPIC in the server .env.';
  $('alerts-test').hidden = !r.enabled;
}

$('alerts-test').addEventListener('click', async () => {
  try {
    const r = await api<{ sent: boolean }>('/api/admin/alerts/test', {});
    alert(r.sent ? 'Sent. Check your phone.' : 'ntfy did not accept it; see the server log.');
  } catch (err) {
    alert((err as Error).message);
  }
});

$('tipjar').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!confirm('Create the tip jar on Gumroad now?')) return;
  try {
    const p = await api<Proposal>('/api/admin/support', {
      kind: 'tip_jar',
      title: ($('tj-title') as HTMLInputElement).value,
      description: ($('tj-desc') as HTMLInputElement).value,
      price_usd: Number(($('tj-min') as HTMLInputElement).value),
    });
    alert(p.status === 'failed' ? `The store refused: ${p.note}` : `Tip jar is ${p.status.replace('_', ' ')}${p.url ? `: ${p.url}` : ''}`);
    await render();
  } catch (err) {
    alert((err as Error).message);
  }
});

interface SocialPost {
  id: number;
  at: number;
  platform: string;
  kind: 'post' | 'reply';
  text: string;
  status: string;
  url: string | null;
  note: string;
}
type Account = { platform: string; handle: string; followers: number | null };
interface SocialInfo {
  paused: boolean;
  accounts: Account[];
  /** Every other being with accounts (#266). */
  others?: Array<{ being: string; name: string; paused: boolean; accounts: Account[] }>;
  /** Every being's posts; another being's carry its id and name. */
  posts: Array<SocialPost & { being?: string; beingName?: string }>;
}
/** "Ilo: " before another being's post or mention (#266); Murmel's read as before. */
const whoseLine = (r: { being?: string; beingName?: string }) =>
  r.being && r.being !== 'murmel' ? `<strong>${esc(r.beingName ?? r.being)}:</strong> ` : '';
const accountsText = (accounts: Account[]) =>
  listing(
    accounts.map(
      (a) =>
        `@${esc(a.handle || '…')} on ${esc(platformName(a.platform))}${a.followers === null ? '' : `, with ${a.followers} follower${a.followers === 1 ? '' : 's'}`}`,
    ),
  );

let socialPaused = false;
async function renderSocial() {
  const s = await api<SocialInfo>('/api/admin/social');
  socialPaused = s.paused;
  const others = s.others ?? [];
  $('social-accounts').innerHTML =
    (s.accounts.length
      ? `Posting as ${accountsText(s.accounts)}.`
      : 'No accounts configured. Add BLUESKY_HANDLE + BLUESKY_APP_PASSWORD and/or MASTODON_URL + MASTODON_TOKEN to the server .env, then restart.') +
    others.map((o) => ` ${esc(o.name)} posts as ${accountsText(o.accounts)}${o.paused ? ' (paused)' : ''}.`).join('');
  const pause = $<HTMLButtonElement>('social-pause');
  // Murmel's switch pauses every being's posting (#266).
  pause.textContent = s.paused ? 'Let them post again' : 'Pause all posting';
  pause.className = s.paused ? 'go' : '';
  pause.hidden = !s.accounts.length && !others.length;
  $('social-posts').innerHTML = s.posts.length
    ? s.posts
        .map(
          (p) =>
            `<div class="post" data-post="${p.id}"><p class="meta">${whoseLine(p)}A ${p.kind} on ${esc(platformName(p.platform))}, ${esc(status(p.status))}, ${when(p.at)}.</p><p class="text">${esc(p.text)}</p>${p.note ? `<p class="meta">${esc(asSentence(p.note))}</p>` : ''}` +
            `${p.url || p.status === 'posted' ? `<div class="row">${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">View it</a>` : ''}${p.status === 'posted' ? '<button data-delete-post>Delete</button>' : ''}</div>` : ''}</div>`,
        )
        .join('')
    : '<p class="meta">Nothing posted yet.</p>';
}

interface Mention {
  id: number;
  platform: string;
  author: string;
  text: string;
  at: number;
  kind: string;
  replied: boolean;
  url: string | null;
  held: '' | 'muted' | 'blocked';
}

interface Chat {
  id: number;
  at: number;
  visitor: string;
  text: string;
  being?: string;
  hidden: boolean;
}

async function renderChats() {
  const r = await api<{ chats: Chat[] }>('/api/admin/chats');
  $('chats').innerHTML = r.chats.length
    ? r.chats
        .map(
          (c) =>
            `<div class="post${c.hidden ? ' held' : ''}"><p class="meta">${esc(c.visitor)}, ${when(c.at)}${c.being ? ` (to ${esc(c.being)})` : ''}${c.hidden ? '. Hidden.' : ''}</p>` +
            `<p class="text">${esc(c.text)}</p><div class="row">` +
            `<button data-chat="${c.id}" data-hidden="${c.hidden ? '0' : '1'}">${c.hidden ? 'Show again' : 'Hide'}</button></div></div>`,
        )
        .join('')
    : '<p class="meta">No visitor has said anything yet.</p>';
}

document.addEventListener('click', async (e) => {
  const b = (e.target as HTMLElement).closest('button[data-chat]') as HTMLButtonElement | null;
  if (!b) return;
  const hidden = b.dataset.hidden === '1';
  try {
    await api('/api/admin/chats/hide', { id: Number(b.dataset.chat), hidden });
    await renderChats();
  } catch (err) {
    alert((err as Error).message);
  }
});

async function renderMentions() {
  const r = await api<{ muted: string[]; mentions: Array<Mention & { being?: string; beingName?: string }> }>('/api/admin/social/mentions');
  $('social-muted').innerHTML = r.muted.length
    ? `Muted: ${r.muted.map((h) => `@${esc(h)} <button data-unmute="${esc(h)}">Unmute</button>`).join(', ')}`
    : '';
  const safe = (u: string | null) => (u && /^https:\/\//.test(u) ? u : null);
  $('social-mentions').innerHTML = r.mentions.length
    ? r.mentions
        .map(
          (m) =>
            `<div class="post"><p class="meta">${whoseLine(m)}@${esc(m.author)} on ${esc(platformName(m.platform))}, a ${esc(m.kind)}, ${when(m.at)}. ${m.held ? `Held: ${esc(m.held)}.` : m.replied ? 'It replied.' : 'It has heard it.'}</p>` +
            `<p class="text">${esc(m.text)}</p><div class="row">` +
            `${safe(m.url) ? `<a href="${esc(safe(m.url)!)}" target="_blank" rel="noopener">View it</a>` : ''}` +
            `${r.muted.includes(m.author.toLowerCase()) ? '' : `<button data-mute="${esc(m.author)}">Mute</button>`}</div></div>`,
        )
        .join('')
    : '<p class="meta">No mentions yet.</p>';
}

document.addEventListener('click', async (e) => {
  const b = (e.target as HTMLElement).closest('button[data-mute], button[data-unmute]') as HTMLButtonElement | null;
  if (!b) return;
  const muting = b.dataset.mute !== undefined;
  const handle = (muting ? b.dataset.mute : b.dataset.unmute)!;
  if (muting && !confirm(`Mute @${handle}? Their mentions won't reach it and it can't reply to them.`)) return;
  try {
    await api('/api/admin/social/mute', { handle, muted: muting });
    await renderMentions();
  } catch (err) {
    alert((err as Error).message);
  }
});

$('social-pause').addEventListener('click', async () => {
  try {
    await api('/api/admin/social/pause', { paused: !socialPaused });
    await renderSocial();
  } catch (err) {
    alert((err as Error).message);
  }
});

document.addEventListener('click', async (e) => {
  const btn = (e.target as HTMLElement).closest('button[data-delete-post]') as HTMLButtonElement | null;
  if (!btn) return;
  const id = (btn.closest('[data-post]') as HTMLElement).dataset.post;
  const note = prompt('Delete this post from the platform? Optional note to the being:', '');
  if (note === null) return;
  btn.disabled = true;
  try {
    await api(`/api/admin/social/posts/${id}/delete`, { note });
    await renderSocial();
  } catch (err) {
    alert((err as Error).message);
    btn.disabled = false;
  }
});

interface MomentCall {
  name: string;
  args: string;
  ok: boolean;
  result: string;
}
interface Moment {
  id: number;
  at: number;
  kind: 'moment' | 'reflection' | 'tidy';
  mode: string;
  model: string;
  costUsd: number;
  thought: string;
  calls: MomentCall[];
}
type MomentSummary = Parameters<typeof momentsLine>[0];
const MOMENT_LABEL: Record<Moment['kind'], string> = {
  moment: 'A moment',
  reflection: 'A reflection',
  tidy: 'Its nightly tidy of its memory',
};

/** Each moment: its thought, a chip per tool call (red when it failed), and what the failures said. */
async function renderMoments() {
  const failedOnly = $<HTMLInputElement>('moments-failed').checked;
  const r = await api<{ summary: MomentSummary; moments: Moment[] }>(`/api/admin/moments?limit=60${failedOnly ? '&failedOnly=1' : ''}`);
  $('moments-summary').textContent = momentsLine(r.summary);
  $('moments').innerHTML = r.moments.length
    ? r.moments
        .map((m) => {
          const chips = m.calls
            .map(
              (c) => `<span class="chip${c.ok ? '' : ' fail'}" title="${esc(c.result || (c.ok ? 'ok' : 'failed'))}">${esc(c.name)}</span>`,
            )
            .join(' ');
          const failures = m.calls
            .filter((c) => !c.ok)
            .map((c) => `<p class="fail-line">${esc(c.name)} failed: ${esc(c.result)}</p>`)
            .join('');
          const detail = m.calls.length
            ? `<details><summary>Arguments and results</summary><pre>${m.calls.map((c) => `${esc(c.name)} ${esc(c.args)}\n  → ${c.ok ? '' : 'failed: '}${esc(c.result)}`).join('\n')}</pre></details>`
            : '';
          return (
            `<div class="post"><p class="meta">${MOMENT_LABEL[m.kind] ?? 'A moment'}, ${when(m.at)}, ${esc(m.mode)} on ${esc(m.model)}, ${smallUsd(m.costUsd)}.</p>` +
            (m.thought ? `<p class="text">${esc(m.thought)}</p>` : '') +
            (chips ? `<div class="row">${chips}</div>` : '<p class="meta">No tool calls.</p>') +
            failures +
            detail +
            '</div>'
          );
        })
        .join('')
    : `<p class="meta">${failedOnly ? 'No failed calls in the last 14 days.' : 'No moments recorded yet.'}</p>`;
}

$('moments-failed').addEventListener('change', () => {
  renderMoments().catch((err) => alert((err as Error).message));
});

$('poll-sales').addEventListener('click', async () => {
  try {
    const r = await api<{ handled: number; configured: boolean }>('/api/admin/sales/poll', {});
    $('poll-result').textContent = r.configured
      ? `${r.handled} new sale or refund event(s) recorded.`
      : 'Gumroad is not configured (set GUMROAD_TOKEN).';
  } catch (err) {
    $('poll-result').textContent = (err as Error).message;
  }
});

if (token) render().then(markKeeperDevice, () => ($('login').hidden = false));
