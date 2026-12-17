// The keeper's desk: login, fetching and wiring events. The HTML itself is built by the pure modules in desk/.
import { count, doneLine, momentsLine } from './desk-words';
import { status } from './desk/format';
import { $, api, hasToken, markKeeperDevice, setToken } from './desk/api';
import { abilitiesList, descriptionsList, historyList, listingList, reviewList } from './desk/cards';
import { momentsList } from './desk/moments';
import {
  buildNeeds,
  changedKeys,
  needsHeadline,
  needsHtml,
  needsTitle,
  pauseReason,
  REFRESH_MS,
  staleOnReturn,
  updatedText,
} from './desk/needs';
import { neighbourJournal, neighbourLine } from './desk/neighbour';
import { preview } from './desk/previews';
import { accountsLine, chatsList, mentionsList, mutedLine, pauseButton, postsList } from './desk/social';
import type { Ability, Chat, DescriptionChange, MentionRow, Moment, NeighbourInfo, Proposal, SocialInfo, WalletInfo } from './desk/types';
import { NEED_AMOUNT, validAmount } from './desk/amount';
import { deletePostHtml, questions } from './desk/confirm';
import { askInPlace, askWithForm, openSetup, say, sayError } from './desk/ui';
import { alertsLine, openTipJar, tipJarLine, topUpDue as walletTopUpDue, walletLine } from './desk/wallet';

/** Run an action; say what it did (or what went wrong). A button that started it is free again if it failed. */
async function attempt(run: () => Promise<string | void>, btn?: HTMLButtonElement) {
  try {
    const done = await run();
    if (done) say(done);
  } catch (err) {
    sayError(err);
    if (btn) btn.disabled = false;
  }
}

/** What each list on the page shows right now, by its element id. A list is redrawn only when its HTML changed. */
const drawn: Record<string, string> = {};

const CARDS = '[data-id], [data-ability-id], [data-description-id]';
const cardKey = (c: HTMLElement) => c.dataset.id ?? c.dataset.abilityId ?? c.dataset.descriptionId;

/** Words typed into the cards' boxes, by card and box, so a redraw can give them back to the cards that stay. */
function typedIn(el: HTMLElement): Map<string, string> {
  const typed = new Map<string, string>();
  el.querySelectorAll<HTMLElement>(CARDS).forEach((card) =>
    card.querySelectorAll('input').forEach((input) => {
      if (input.value) typed.set(`${cardKey(card)}|${input.className}`, input.value);
    }),
  );
  return typed;
}

/** Redraw the lists whose HTML changed; notes typed in cards that are still there are put back. */
function paintAll(next: Record<string, string>) {
  for (const id of changedKeys(drawn, next)) {
    const el = $(id);
    const typed = typedIn(el);
    el.innerHTML = next[id];
    el.querySelectorAll<HTMLElement>(CARDS).forEach((card) =>
      card.querySelectorAll('input').forEach((input) => {
        const value = typed.get(`${cardKey(card)}|${input.className}`);
        if (value) input.value = value;
      }),
    );
    drawn[id] = next[id];
  }
}
const paint = (id: string, html: string) => paintAll({ [id]: html });

let updatedAt = 0;
let loading = false;

async function render() {
  loading = true;
  try {
    await draw();
  } finally {
    loading = false;
  }
}

/** Look at the desk now: is a box in use, is a question open? Then a refresh by itself would get in the way. */
function deskState() {
  const active = document.activeElement as HTMLElement | null;
  const typing = active !== null && !!active.closest('#desk') && active.matches('input:not([type=checkbox]), textarea, select');
  const unsent = [...document.querySelectorAll<HTMLInputElement>('#desk input:not([type=checkbox]), #desk textarea')].some(
    (i) => i.value !== i.defaultValue,
  );
  return { hidden: document.hidden, typing, unsent, busy: loading || document.querySelector('#desk .sure') !== null };
}

/** The keeper's own Refresh and the timer's are the same load; the timer's waits its turn. */
async function refresh(by: 'keeper' | 'timer') {
  if (loading || (by === 'timer' && pauseReason(deskState()))) return;
  const btn = $<HTMLButtonElement>('refresh');
  btn.disabled = true;
  try {
    await render();
  } catch (err) {
    sayError(err);
  } finally {
    btn.disabled = false;
  }
}

setInterval(() => void refresh('timer'), REFRESH_MS);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && updatedAt && staleOnReturn(Date.now(), updatedAt)) void refresh('timer');
});
$('refresh').addEventListener('click', () => void refresh('keeper'));

/** Bring a card (or, failing that, its list) into view and light it up for a moment. */
function showCard(selector: string, fallbackId: string) {
  const el = (selector ? document.querySelector<HTMLElement>(selector) : null) ?? $(fallbackId);
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 2000);
}

document.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  const go = t.closest('a[data-needs-go]') as HTMLAnchorElement | null;
  if (go) {
    e.preventDefault();
    showCard(go.dataset.needsGo ?? '', go.getAttribute('href')!.slice(1));
  }
  if (t.closest('button[data-needs-topup]')) {
    const amount = $<HTMLInputElement>('amount');
    showCard('', 'credit');
    // With an amount typed this opens the same "Are you sure?" the form's own button opens; without one it asks for it.
    if (amount.value) $<HTMLFormElement>('credit').requestSubmit();
    else {
      amount.focus({ preventScroll: true });
      say('Type how much to add, then press Add to wallet.');
    }
  }
});

async function draw() {
  const all = await api<Proposal[]>('/api/admin/proposals');
  const descriptions = await api<DescriptionChange[]>('/api/admin/descriptions');
  $('descriptions-section').hidden = !descriptions.length;
  paint('descriptions', descriptionsList(descriptions));
  $('login').hidden = true;
  $('desk').hidden = false;
  const pending = all.filter((p) => p.status === 'pending');
  const listing = all.filter((p) => p.status === 'awaiting_listing');
  paint('pending', reviewList(pending, await Promise.all(pending.map(preview))));
  paint('listing', listingList(listing, await Promise.all(listing.map(preview))));
  const abilities = await api<Ability[]>('/api/admin/abilities');
  paint('abilities', abilitiesList(abilities));
  const due = await renderWallet(all);
  await renderSocial();
  await renderMentions();
  await renderChats();
  await renderAlerts();
  await renderNeighbour();
  await renderMoments();
  paint('history', historyList(all));
  updatedAt = Date.now();
  const needs = buildNeeds({ proposals: all, descriptions, abilities, topUpDue: due });
  $('waiting').textContent = needsHeadline(needs);
  paint('desk-needs', needsHtml(needs, updatedAt));
  $('needs-wrap').hidden = false;
  $('updated').textContent = updatedText(updatedAt);
  document.title = needsTitle(needs);
}

document.addEventListener('click', async (e) => {
  const describeBtn = (e.target as HTMLElement).closest('button[data-describe]') as HTMLButtonElement | null;
  if (describeBtn) {
    const el = describeBtn.closest('[data-description-id]') as HTMLElement;
    describeBtn.disabled = true;
    await attempt(async () => {
      await api(`/api/admin/descriptions/${el.dataset.descriptionId}/${describeBtn.dataset.describe}`, {
        note: (el.querySelector('.note') as HTMLInputElement)?.value ?? '',
      });
      say(doneLine('description', describeBtn.dataset.describe!));
      await render();
    }, describeBtn);
    return;
  }
  const abilityBtn = (e.target as HTMLElement).closest('button[data-ability]') as HTMLButtonElement | null;
  if (abilityBtn) {
    const el = abilityBtn.closest('[data-ability-id]') as HTMLElement;
    abilityBtn.disabled = true;
    await attempt(async () => {
      await api(`/api/admin/abilities/${el.dataset.abilityId}/${abilityBtn.dataset.ability}`, {
        note: (el.querySelector('.note') as HTMLInputElement)?.value ?? '',
      });
      say(doneLine('ability', abilityBtn.dataset.ability!));
      await render();
    }, abilityBtn);
    return;
  }
  const btn = (e.target as HTMLElement).closest('button[data-act]') as HTMLButtonElement | null;
  if (!btn) return;
  const cardEl = btn.closest('.card') as HTMLElement;
  const id = cardEl.dataset.id;
  const act = btn.dataset.act!;
  btn.disabled = true;
  await attempt(async () => {
    if (act === 'listed')
      await api(`/api/admin/proposals/${id}/listed`, {
        url: (cardEl.querySelector('.url') as HTMLInputElement).value,
        product_id: (cardEl.querySelector('.product') as HTMLInputElement).value,
      });
    else await api(`/api/admin/proposals/${id}/${act}`, { note: (cardEl.querySelector('.note') as HTMLInputElement)?.value ?? '' });
    say(doneLine('release', act));
    await render();
  }, btn);
});

$('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  setToken(($('token') as HTMLInputElement).value);
  try {
    await render();
    markKeeperDevice();
  } catch (err) {
    sayError(err);
  }
});

/** Ask for an amount before any "Are you sure?" about money: say so in the bar and put the cursor in the box. */
function needAmount(id: string) {
  say(NEED_AMOUNT, 'error');
  $<HTMLInputElement>(id).focus({ preventScroll: true });
}

$('credit').addEventListener('submit', async (e) => {
  e.preventDefault();
  const amount = validAmount(($('amount') as HTMLInputElement).value);
  if (amount === null) return needAmount('amount');
  const kind = ($('credit-kind') as HTMLSelectElement).value;
  const submit = (e.target as HTMLFormElement).querySelector('button.go') as HTMLButtonElement;
  askInPlace(submit, questions.topUp(amount, kind), () =>
    attempt(async () => {
      const r = await api<{ balance: number }>('/api/admin/credit', { amount, kind, note: ($('note') as HTMLInputElement).value });
      say(`Wallet balance is now $${r.balance.toFixed(2)}.`);
      ($('amount') as HTMLInputElement).value = '';
      ($('note') as HTMLInputElement).value = '';
      await render();
    }),
  );
});

async function renderWallet(all: Proposal[]): Promise<boolean> {
  const w = await api<WalletInfo>('/api/admin/wallet');
  const now = Date.now();
  paint('wallet-line', walletLine(w, now));
  const open = openTipJar(all);
  paint('tipjar-state', tipJarLine(open));
  $('tipjar').hidden = !!open;
  return walletTopUpDue(w, now);
}

$('tell').addEventListener('submit', async (e) => {
  e.preventDefault();
  await attempt(async () => {
    const r = await api<{ woke: boolean }>('/api/admin/tell', {
      text: ($('tell-text') as HTMLInputElement).value,
      wake: ($('tell-wake') as HTMLInputElement).checked,
    });
    ($('tell-text') as HTMLInputElement).value = '';
    return r.woke ? 'Sent. It is waking up to hear it.' : 'Sent.';
  });
});

async function renderNeighbour() {
  const n = await api<NeighbourInfo>('/api/admin/neighbour');
  $('neighbour-section').hidden = !n.enabled && !n.born;
  paint('neighbour-line', neighbourLine(n));
  paint('neighbour-journal', neighbourJournal(n));
  $('neighbour-credit').hidden = !n.enabled;
}

$('neighbour-credit').addEventListener('submit', async (e) => {
  e.preventDefault();
  const amount = validAmount(($('neighbour-amount') as HTMLInputElement).value);
  if (amount === null) return needAmount('neighbour-amount');
  await attempt(async () => {
    await api('/api/admin/credit?being=neighbour', { amount });
    ($('neighbour-amount') as HTMLInputElement).value = '';
    await renderNeighbour();
    return `Added $${amount.toFixed(2)} to its wallet.`;
  });
});

async function renderAlerts() {
  const r = await api<{ enabled: boolean }>('/api/admin/alerts');
  paint('alerts-state', alertsLine(r.enabled));
  $('alerts-test').hidden = !r.enabled;
}

$('alerts-test').addEventListener('click', async () => {
  await attempt(async () => {
    const r = await api<{ sent: boolean }>('/api/admin/alerts/test', {});
    if (!r.sent) throw new Error("the alert service didn't accept it. The server's log will say why");
    return 'Sent. Check your phone.';
  });
});

$('tipjar').addEventListener('submit', async (e) => {
  e.preventDefault();
  const submit = (e.target as HTMLFormElement).querySelector('button.go') as HTMLButtonElement;
  askInPlace(submit, questions.tipJar(), () =>
    attempt(async () => {
      const p = await api<Proposal>('/api/admin/support', {
        kind: 'tip_jar',
        title: ($('tj-title') as HTMLInputElement).value,
        description: ($('tj-desc') as HTMLInputElement).value,
        price_usd: Number(($('tj-min') as HTMLInputElement).value),
      });
      await render();
      if (p.status === 'failed') throw new Error(`the store refused it: ${p.note}`);
      return `Tip jar is ${status(p.status)}${p.url ? `: ${p.url}` : ''}`;
    }),
  );
});

let socialPaused = false;
async function renderSocial() {
  const s = await api<SocialInfo>('/api/admin/social');
  socialPaused = s.paused;
  paint('social-accounts', accountsLine(s));
  const pause = $<HTMLButtonElement>('social-pause');
  const b = pauseButton(s);
  pause.textContent = b.text;
  pause.className = b.className;
  pause.hidden = b.hidden;
  paint('social-posts', postsList(s.posts));
}

async function renderChats() {
  const r = await api<{ chats: Chat[] }>('/api/admin/chats');
  paint('chats', chatsList(r.chats));
}

document.addEventListener('click', async (e) => {
  const b = (e.target as HTMLElement).closest('button[data-chat]') as HTMLButtonElement | null;
  if (!b) return;
  const hidden = b.dataset.hidden === '1';
  await attempt(async () => {
    await api('/api/admin/chats/hide', { id: Number(b.dataset.chat), hidden });
    await renderChats();
    return hidden ? 'Hidden for every visitor.' : 'Showing again.';
  });
});

async function renderMentions() {
  const r = await api<{ muted: string[]; mentions: MentionRow[] }>('/api/admin/social/mentions');
  paint('social-muted', mutedLine(r.muted));
  paint('social-mentions', mentionsList(r.mentions, r.muted));
}

document.addEventListener('click', async (e) => {
  const b = (e.target as HTMLElement).closest('button[data-mute], button[data-unmute]') as HTMLButtonElement | null;
  if (!b) return;
  const muting = b.dataset.mute !== undefined;
  const handle = (muting ? b.dataset.mute : b.dataset.unmute)!;
  const run = () =>
    attempt(async () => {
      await api('/api/admin/social/mute', { handle, muted: muting });
      await renderMentions();
      return muting ? `Muted @${handle}.` : `Unmuted @${handle}.`;
    });
  if (muting) askInPlace(b, questions.mute(handle), run);
  else await run();
});

$('social-pause').addEventListener('click', async () => {
  await attempt(async () => {
    await api('/api/admin/social/pause', { paused: !socialPaused });
    await renderSocial();
    return socialPaused ? 'Posting is paused.' : 'Posting is on again.';
  });
});

document.addEventListener('click', async (e) => {
  const btn = (e.target as HTMLElement).closest('button[data-delete-post]') as HTMLButtonElement | null;
  if (!btn) return;
  const id = (btn.closest('[data-post]') as HTMLElement).dataset.post;
  askWithForm(btn, deletePostHtml(), (note) =>
    attempt(async () => {
      await api(`/api/admin/social/posts/${id}/delete`, { note });
      await renderSocial();
      return 'Post deleted.';
    }),
  );
});

async function renderMoments() {
  const failedOnly = $<HTMLInputElement>('moments-failed').checked;
  const r = await api<{ summary: Parameters<typeof momentsLine>[0]; moments: Moment[] }>(
    `/api/admin/moments?limit=60${failedOnly ? '&failedOnly=1' : ''}`,
  );
  $('moments-summary').textContent = momentsLine(r.summary);
  paint('moments', momentsList(r.moments, failedOnly));
}

$('moments-failed').addEventListener('change', () => {
  renderMoments().catch(sayError);
});

$('poll-sales').addEventListener('click', async () => {
  await attempt(async () => {
    const r = await api<{ handled: number; configured: boolean }>('/api/admin/sales/poll', {});
    if (!r.configured) throw new Error('Gumroad is not connected yet. See "Setting up" at the bottom of this page');
    return r.handled ? `${count(r.handled, 'new sale or refund', 'new sales or refunds')} recorded.` : 'No new sales or refunds.';
  });
});

document.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  if (t.closest('[data-bar-close]')) say('');
  if (t.closest('[data-open-setup]')) {
    e.preventDefault();
    openSetup();
  }
});

if (hasToken())
  render().then(markKeeperDevice, (err) => {
    $('login').hidden = false;
    sayError(err);
  });
