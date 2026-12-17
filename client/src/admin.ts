// The keeper's desk: login, fetching and wiring events. The HTML itself is built by the pure modules in desk/.
import { count, doneLine, momentsLine } from './desk-words';
import { status } from './desk/format';
import { $, api, hasToken, markKeeperDevice, setToken } from './desk/api';
import { abilitiesList, descriptionsList, historyList, listingList, reviewList, waitingSentence } from './desk/cards';
import { momentsList } from './desk/moments';
import { neighbourJournal, neighbourLine } from './desk/neighbour';
import { preview } from './desk/previews';
import { accountsLine, chatsList, mentionsList, mutedLine, pauseButton, postsList } from './desk/social';
import type { Ability, Chat, DescriptionChange, MentionRow, Moment, NeighbourInfo, Proposal, SocialInfo, WalletInfo } from './desk/types';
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

$('credit').addEventListener('submit', async (e) => {
  e.preventDefault();
  const amount = Number(($('amount') as HTMLInputElement).value);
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
  $('wallet-line').innerHTML = walletLine(w, now);
  const open = openTipJar(all);
  $('tipjar-state').innerHTML = tipJarLine(open);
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
  $('neighbour-line').innerHTML = neighbourLine(n);
  $('neighbour-journal').innerHTML = neighbourJournal(n);
  $('neighbour-credit').hidden = !n.enabled;
}

$('neighbour-credit').addEventListener('submit', async (e) => {
  e.preventDefault();
  await attempt(async () => {
    const amount = Number(($('neighbour-amount') as HTMLInputElement).value);
    await api('/api/admin/credit?being=neighbour', { amount });
    ($('neighbour-amount') as HTMLInputElement).value = '';
    await renderNeighbour();
    return `Added $${amount.toFixed(2)} to its wallet.`;
  });
});

async function renderAlerts() {
  const r = await api<{ enabled: boolean }>('/api/admin/alerts');
  $('alerts-state').innerHTML = alertsLine(r.enabled);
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
  await attempt(async () => {
    await api('/api/admin/chats/hide', { id: Number(b.dataset.chat), hidden });
    await renderChats();
    return hidden ? 'Hidden for every visitor.' : 'Showing again.';
  });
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
  $('moments').innerHTML = momentsList(r.moments, failedOnly);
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
