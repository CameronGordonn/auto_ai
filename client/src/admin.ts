// The keeper's desk: login, fetching and wiring events. The HTML itself is built by the pure modules in desk/.
import { momentsLine } from './desk-words';
import { $, api, hasToken, markKeeperDevice, setToken } from './desk/api';
import { abilitiesList, descriptionsList, historyList, listingList, reviewList, waitingSentence } from './desk/cards';
import { momentsList } from './desk/moments';
import { neighbourJournal, neighbourLine } from './desk/neighbour';
import { preview } from './desk/previews';
import { accountsLine, chatsList, mentionsList, mutedLine, pauseButton, postsList } from './desk/social';
import type { Ability, Chat, DescriptionChange, MentionRow, Moment, NeighbourInfo, Proposal, SocialInfo, WalletInfo } from './desk/types';
import { alertsLine, openTipJar, tipJarLine, topUpDue as walletTopUpDue, walletLine } from './desk/wallet';

async function render() {
  const all = await api<Proposal[]>('/api/admin/proposals');
  const descriptions = await api<DescriptionChange[]>('/api/admin/descriptions');
  $('descriptions-section').hidden = !descriptions.length;
  $('descriptions').innerHTML = descriptionsList(descriptions);
  $('login').hidden = true;
  $('desk').hidden = false;
  const pending = all.filter((p) => p.status === 'pending');
  const listing = all.filter((p) => p.status === 'awaiting_listing');
  $('pending').innerHTML = reviewList(pending, await Promise.all(pending.map(preview)));
  $('listing').innerHTML = listingList(listing, await Promise.all(listing.map(preview)));
  const abilities = await api<Ability[]>('/api/admin/abilities');
  $('abilities').innerHTML = abilitiesList(abilities);
  const due = await renderWallet(all);
  $('waiting').textContent = waitingSentence(all, descriptions, abilities, due);
  await renderSocial();
  await renderMentions();
  await renderChats();
  await renderAlerts();
  await renderNeighbour();
  await renderMoments();
  $('history').innerHTML = historyList(all);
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
  setToken(($('token') as HTMLInputElement).value);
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

async function renderWallet(all: Proposal[]): Promise<boolean> {
  const w = await api<WalletInfo>('/api/admin/wallet');
  const now = Date.now();
  $('wallet-line').innerHTML = walletLine(w, now);
  const open = openTipJar(all);
  $('tipjar-state').innerHTML = tipJarLine(open);
  $('tipjar').hidden = !!open;
  return walletTopUpDue(w, now);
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

async function renderNeighbour() {
  const n = await api<NeighbourInfo>('/api/admin/neighbour');
  $('neighbour-section').hidden = !n.enabled && !n.born;
  $('neighbour-line').innerHTML = neighbourLine(n);
  $('neighbour-journal').innerHTML = neighbourJournal(n);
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
  $('alerts-state').textContent = alertsLine(r.enabled);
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

let socialPaused = false;
async function renderSocial() {
  const s = await api<SocialInfo>('/api/admin/social');
  socialPaused = s.paused;
  $('social-accounts').innerHTML = accountsLine(s);
  const pause = $<HTMLButtonElement>('social-pause');
  const b = pauseButton(s);
  pause.textContent = b.text;
  pause.className = b.className;
  pause.hidden = b.hidden;
  $('social-posts').innerHTML = postsList(s.posts);
}

async function renderChats() {
  const r = await api<{ chats: Chat[] }>('/api/admin/chats');
  $('chats').innerHTML = chatsList(r.chats);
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
  const r = await api<{ muted: string[]; mentions: MentionRow[] }>('/api/admin/social/mentions');
  $('social-muted').innerHTML = mutedLine(r.muted);
  $('social-mentions').innerHTML = mentionsList(r.mentions, r.muted);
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

async function renderMoments() {
  const failedOnly = $<HTMLInputElement>('moments-failed').checked;
  const r = await api<{ summary: Parameters<typeof momentsLine>[0]; moments: Moment[] }>(
    `/api/admin/moments?limit=60${failedOnly ? '&failedOnly=1' : ''}`,
  );
  $('moments-summary').textContent = momentsLine(r.summary);
  $('moments').innerHTML = momentsList(r.moments, failedOnly);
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

if (hasToken()) render().then(markKeeperDevice, () => ($('login').hidden = false));
